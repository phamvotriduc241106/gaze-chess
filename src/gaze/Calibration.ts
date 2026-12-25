import {
  getSquareCenter,
  getValidationSquares,
  mapScreenToSquare,
} from '../chess/BoardMapping';
import type { BoardOrientation, BoardRect, SquareName } from '../chess/GameState';
import type { GazeFeatureVector } from '../vision/FeatureExtractor';
import { GAZE_FEATURE_DIMENSION, isValidFeatureVector } from '../vision/FeatureExtractor';
import type { HeadRangeBaseline } from '../vision/HeadPose';
import { buildHeadRangeBaseline, type HeadPoseEstimate } from '../vision/HeadPose';
import {
  GazeEstimator,
  type GazeTrainingSample,
  type WorkspaceRect,
} from './GazeEstimator';

export const CALIBRATION_GRID_COORDS = [0.1, 0.37, 0.63, 0.9] as const;

export const CALIBRATION_TIMING = {
  stabilizationMs: 400,
  collectionMs: 1000,
  minValidSamples: 15,
  passes: 2,
} as const;

export const CALIBRATION_ACCEPTANCE_TARGETS = {
  minClassificationRate: 0.8,
  maxMedianErrorSquareWidths: 0.35,
  maxP90ErrorSquareWidths: 0.75,
} as const;

export interface CalibrationPoint {
  id: string;
  pass: 1 | 2;
  gridRow: number;
  gridCol: number;
  normX: number;
  normY: number;
}

export interface ValidationTarget {
  square: SquareName;
  targetX: number;
  targetY: number;
  normX: number;
  normY: number;
}

export interface ValidationTargetResult {
  square: SquareName;
  targetX: number;
  targetY: number;
  predictedX: number | null;
  predictedY: number | null;
  predictedSquare: SquareName | null;
  errorPx: number | null;
  errorSquareWidths: number | null;
  correctSquare: boolean;
}

export interface ValidationMetrics {
  totalTargets: number;
  validPredictions: number;
  meanAbsoluteErrorPx: number;
  rmsePx: number;
  medianErrorPx: number;
  p90ErrorPx: number;
  medianErrorSquareWidths: number;
  p90ErrorSquareWidths: number;
  classificationRate: number;
  passed: boolean;
  failureReasons: string[];
  perTarget: ValidationTargetResult[];
}

export interface CalibrationMetadata {
  calibratedAtIso: string;
  cameraDeviceId: string | null;
  workspaceRect: WorkspaceRect;
  boardRect: BoardRect;
  headBaseline: HeadRangeBaseline | null;
  validation: ValidationMetrics;
}

/**
 * Generates the 16-point 4×4 grid calibration sequence for pass 1 (row-major)
 * and pass 2 (Fisher-Yates randomized).
 */
export function generateCalibrationSchedule(
  rng: () => number = Math.random,
): CalibrationPoint[] {
  const basePoints: Omit<CalibrationPoint, 'pass' | 'id'>[] = [];
  for (let row = 0; row < CALIBRATION_GRID_COORDS.length; row++) {
    for (let col = 0; col < CALIBRATION_GRID_COORDS.length; col++) {
      basePoints.push({
        gridRow: row,
        gridCol: col,
        normX: CALIBRATION_GRID_COORDS[col]!,
        normY: CALIBRATION_GRID_COORDS[row]!,
      });
    }
  }

  const pass1: CalibrationPoint[] = basePoints.map((pt, idx) => ({
    ...pt,
    pass: 1,
    id: `p1-${idx}`,
  }));

  const pass2Raw = basePoints.map((pt, idx) => ({
    ...pt,
    pass: 2 as const,
    id: `p2-${idx}`,
  }));

  for (let i = pass2Raw.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pass2Raw[i]!;
    pass2Raw[i] = pass2Raw[j]!;
    pass2Raw[j] = tmp;
  }

  return [...pass1, ...pass2Raw];
}

/**
 * Computes the element-wise median feature vector across valid collected frames.
 */
export function computeMedianFeatureVector(
  samples: readonly GazeFeatureVector[],
): GazeFeatureVector | null {
  if (samples.length === 0) return null;

  const median = new Array<number>(GAZE_FEATURE_DIMENSION).fill(0);
  for (let dim = 0; dim < GAZE_FEATURE_DIMENSION; dim++) {
    const values = samples.map((s) => s[dim]!).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    median[dim] =
      values.length % 2 === 1
        ? values[mid]!
        : (values[mid - 1]! + values[mid]!) * 0.5;
  }

  return isValidFeatureVector(median) ? median : null;
}

export function computePercentile(sortedAscending: readonly number[], p: number): number {
  if (sortedAscending.length === 0) return Infinity;
  if (sortedAscending.length === 1) return sortedAscending[0]!;
  const rank = p * (sortedAscending.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sortedAscending[lower]!;
  const weight = rank - lower;
  return sortedAscending[lower]! * (1 - weight) + sortedAscending[upper]! * weight;
}

export function generateValidationTargets(
  boardRect: BoardRect,
  workspaceRect: WorkspaceRect,
  orientation: BoardOrientation,
): ValidationTarget[] {
  const squares = getValidationSquares();
  return squares.map((square) => {
    const center = getSquareCenter(square, boardRect, orientation);
    return {
      square,
      targetX: center.x,
      targetY: center.y,
      normX: (center.x - workspaceRect.left) / workspaceRect.width,
      normY: (center.y - workspaceRect.top) / workspaceRect.height,
    };
  });
}

export interface ValidationObservation {
  target: ValidationTarget;
  samples: GazeFeatureVector[];
}

export function evaluateCalibrationValidation(
  estimator: GazeEstimator,
  observations: readonly ValidationObservation[],
  boardRect: BoardRect,
  workspaceRect: WorkspaceRect,
  orientation: BoardOrientation,
): ValidationMetrics {
  const squareWidth = boardRect.width / 8;
  const perTarget: ValidationTargetResult[] = [];
  const errorsPx: number[] = [];
  let correctCount = 0;

  for (const obs of observations) {
    const medianVec = computeMedianFeatureVector(obs.samples);
    const pred = medianVec ? estimator.predictWorkspace(medianVec, workspaceRect) : null;

    if (!pred) {
      perTarget.push({
        square: obs.target.square,
        targetX: obs.target.targetX,
        targetY: obs.target.targetY,
        predictedX: null,
        predictedY: null,
        predictedSquare: null,
        errorPx: null,
        errorSquareWidths: null,
        correctSquare: false,
      });
      continue;
    }

    const errPx = Math.hypot(pred.pixelX - obs.target.targetX, pred.pixelY - obs.target.targetY);
    const errSq = errPx / squareWidth;
    const predictedSquare = mapScreenToSquare(
      pred.pixelX,
      pred.pixelY,
      boardRect,
      orientation,
      // Evaluate classification directly against square bounds without margin deadzone
      0,
    );
    const correctSquare = predictedSquare === obs.target.square;

    if (correctSquare) correctCount++;
    errorsPx.push(errPx);

    perTarget.push({
      square: obs.target.square,
      targetX: obs.target.targetX,
      targetY: obs.target.targetY,
      predictedX: pred.pixelX,
      predictedY: pred.pixelY,
      predictedSquare,
      errorPx: errPx,
      errorSquareWidths: errSq,
      correctSquare,
    });
  }

  const totalTargets = observations.length;
  const validPredictions = errorsPx.length;
  const sortedErrors = [...errorsPx].sort((a, b) => a - b);

  const meanAbsoluteErrorPx =
    validPredictions > 0
      ? errorsPx.reduce((acc, v) => acc + v, 0) / validPredictions
      : Infinity;

  const rmsePx =
    validPredictions > 0
      ? Math.sqrt(errorsPx.reduce((acc, v) => acc + v * v, 0) / validPredictions)
      : Infinity;

  const medianErrorPx = computePercentile(sortedErrors, 0.5);
  const p90ErrorPx = computePercentile(sortedErrors, 0.9);
  const medianErrorSquareWidths = Number.isFinite(medianErrorPx)
    ? medianErrorPx / squareWidth
    : Infinity;
  const p90ErrorSquareWidths = Number.isFinite(p90ErrorPx)
    ? p90ErrorPx / squareWidth
    : Infinity;

  const classificationRate = totalTargets > 0 ? correctCount / totalTargets : 0;

  const failureReasons: string[] = [];
  if (validPredictions < totalTargets) {
    failureReasons.push(
      `Only ${validPredictions}/${totalTargets} validation targets had valid gaze predictions.`,
    );
  }
  if (classificationRate < CALIBRATION_ACCEPTANCE_TARGETS.minClassificationRate) {
    failureReasons.push(
      `Square classification ${(classificationRate * 100).toFixed(1)}% is below ${CALIBRATION_ACCEPTANCE_TARGETS.minClassificationRate * 100}% target.`,
    );
  }
  if (medianErrorSquareWidths > CALIBRATION_ACCEPTANCE_TARGETS.maxMedianErrorSquareWidths) {
    failureReasons.push(
      `Median error ${medianErrorSquareWidths.toFixed(2)} sq widths exceeds ${CALIBRATION_ACCEPTANCE_TARGETS.maxMedianErrorSquareWidths} target.`,
    );
  }
  if (p90ErrorSquareWidths > CALIBRATION_ACCEPTANCE_TARGETS.maxP90ErrorSquareWidths) {
    failureReasons.push(
      `P90 error ${p90ErrorSquareWidths.toFixed(2)} sq widths exceeds ${CALIBRATION_ACCEPTANCE_TARGETS.maxP90ErrorSquareWidths} target.`,
    );
  }

  return {
    totalTargets,
    validPredictions,
    meanAbsoluteErrorPx,
    rmsePx,
    medianErrorPx,
    p90ErrorPx,
    medianErrorSquareWidths,
    p90ErrorSquareWidths,
    classificationRate,
    passed: failureReasons.length === 0,
    failureReasons,
    perTarget,
  };
}

/**
 * Checks whether an existing calibration must be invalidated due to geometry
 * shifts or camera device changes.
 */
export function shouldInvalidateCalibration(
  meta: CalibrationMetadata | null,
  currentCameraDeviceId: string | null,
  currentWorkspaceRect: WorkspaceRect,
): { invalidate: boolean; reason?: string } {
  if (!meta) return { invalidate: false };

  if (
    meta.cameraDeviceId &&
    currentCameraDeviceId &&
    meta.cameraDeviceId !== currentCameraDeviceId
  ) {
    return { invalidate: true, reason: 'Camera device changed since calibration.' };
  }

  const widthDiff = Math.abs(meta.workspaceRect.width - currentWorkspaceRect.width);
  const heightDiff = Math.abs(meta.workspaceRect.height - currentWorkspaceRect.height);
  const leftDiff = Math.abs(meta.workspaceRect.left - currentWorkspaceRect.left);
  const topDiff = Math.abs(meta.workspaceRect.top - currentWorkspaceRect.top);

  const widthRatio =
    meta.workspaceRect.width > 0 ? widthDiff / meta.workspaceRect.width : 1;
  const heightRatio =
    meta.workspaceRect.height > 0 ? heightDiff / meta.workspaceRect.height : 1;

  if (widthRatio > 0.12 || heightRatio > 0.12 || leftDiff > 48 || topDiff > 48) {
    return {
      invalidate: true,
      reason: 'Workspace geometry changed substantially since calibration.',
    };
  }

  return { invalidate: false };
}

/**
 * Aggregates collected calibration point feature arrays into 32 training samples
 * and a calibrated HeadRangeBaseline.
 */
export function buildCalibrationTrainingSet(
  collected: readonly {
    point: CalibrationPoint;
    samples: GazeFeatureVector[];
    poses: HeadPoseEstimate[];
  }[],
): {
  trainingSamples: GazeTrainingSample[];
  headBaseline: HeadRangeBaseline | null;
} {
  const trainingSamples: GazeTrainingSample[] = [];
  const allPoses: HeadPoseEstimate[] = [];

  for (const entry of collected) {
    if (entry.samples.length < CALIBRATION_TIMING.minValidSamples) {
      throw new Error(
        `Calibration point ${entry.point.id} collected only ${entry.samples.length}/${CALIBRATION_TIMING.minValidSamples} valid samples.`,
      );
    }
    const median = computeMedianFeatureVector(entry.samples);
    if (!median) {
      throw new Error(`Failed to compute median feature vector for ${entry.point.id}.`);
    }
    trainingSamples.push({
      features: median,
      targetNormX: entry.point.normX,
      targetNormY: entry.point.normY,
    });
    allPoses.push(...entry.poses);
  }

  return {
    trainingSamples,
    headBaseline: buildHeadRangeBaseline(allPoses),
  };
}

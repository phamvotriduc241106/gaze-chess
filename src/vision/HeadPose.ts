import type { ExtractedEyes } from './IrisTracker';

export interface HeadPoseEstimate {
  rollRad: number;
  rollDeg: number;
  yawRad: number;
  pitchRad: number;
  centerXNorm: number;
  centerYNorm: number;
  interocularNorm: number;
}

export interface HeadRangeBaseline {
  minCenterX: number;
  maxCenterX: number;
  minCenterY: number;
  maxCenterY: number;
  minInterocularNorm: number;
  maxInterocularNorm: number;
  medianRollRad: number;
}

export interface HeadDeviationStatus {
  withinRange: boolean;
  reason?: string;
  centerOffsetNorm: number;
  scaleRatio: number;
  rollDeltaDeg: number;
}

export const DEFAULT_HEAD_DEVIATION_THRESHOLDS = {
  maxCenterMarginNorm: 0.14,
  minScaleRatio: 0.72,
  maxScaleRatio: 1.38,
  maxRollDeltaDeg: 18,
} as const;

/**
 * Computes head roll angle from the inter-eye axis and optionally extracts
 * yaw/pitch/roll from a 4x4 MediaPipe facial transformation matrix (row-major).
 */
export function estimateHeadPose(
  eyes: ExtractedEyes,
  frameWidth: number,
  frameHeight: number,
  transformMatrix?: readonly number[] | null,
): HeadPoseEstimate {
  const rollRad = Math.atan2(
    eyes.left.midpoint.y - eyes.right.midpoint.y,
    eyes.left.midpoint.x - eyes.right.midpoint.x,
  );

  let yawRad = 0;
  let pitchRad = 0;

  if (transformMatrix && transformMatrix.length >= 16) {
    // 4x4 column-major or row-major rotation matrix upper-left 3x3
    const r02 = transformMatrix[2] ?? 0;
    const r12 = transformMatrix[6] ?? 0;
    const r22 = transformMatrix[10] ?? 1;
    if (
      Number.isFinite(r02) &&
      Number.isFinite(r12) &&
      Number.isFinite(r22)
    ) {
      yawRad = Math.atan2(r02, r22);
      pitchRad = Math.atan2(-r12, Math.hypot(r02, r22));
    }
  } else {
    // Fallback geometric approximation from nose displacement relative to eye midpoint
    yawRad = (eyes.noseTip.x - eyes.eyeMidpoint.x) / eyes.interocularDistancePx;
    pitchRad = (eyes.noseTip.y - eyes.eyeMidpoint.y) / eyes.interocularDistancePx;
  }

  return {
    rollRad,
    rollDeg: (rollRad * 180) / Math.PI,
    yawRad,
    pitchRad,
    centerXNorm: eyes.eyeMidpoint.x / frameWidth,
    centerYNorm: eyes.eyeMidpoint.y / frameHeight,
    interocularNorm: eyes.interocularDistancePx / frameWidth,
  };
}

export function buildHeadRangeBaseline(poses: readonly HeadPoseEstimate[]): HeadRangeBaseline | null {
  if (poses.length === 0) return null;

  let minCenterX = Infinity;
  let maxCenterX = -Infinity;
  let minCenterY = Infinity;
  let maxCenterY = -Infinity;
  let minInterocularNorm = Infinity;
  let maxInterocularNorm = -Infinity;
  const rolls: number[] = [];

  for (const p of poses) {
    minCenterX = Math.min(minCenterX, p.centerXNorm);
    maxCenterX = Math.max(maxCenterX, p.centerXNorm);
    minCenterY = Math.min(minCenterY, p.centerYNorm);
    maxCenterY = Math.max(maxCenterY, p.centerYNorm);
    minInterocularNorm = Math.min(minInterocularNorm, p.interocularNorm);
    maxInterocularNorm = Math.max(maxInterocularNorm, p.interocularNorm);
    rolls.push(p.rollRad);
  }

  rolls.sort((a, b) => a - b);
  const mid = Math.floor(rolls.length / 2);
  const medianRollRad =
    rolls.length % 2 === 1
      ? rolls[mid]!
      : (rolls[mid - 1]! + rolls[mid]!) * 0.5;

  return {
    minCenterX,
    maxCenterX,
    minCenterY,
    maxCenterY,
    minInterocularNorm,
    maxInterocularNorm,
    medianRollRad,
  };
}

export function checkHeadDeviation(
  pose: HeadPoseEstimate,
  baseline: HeadRangeBaseline | null,
): HeadDeviationStatus {
  if (!baseline) {
    return {
      withinRange: true,
      centerOffsetNorm: 0,
      scaleRatio: 1,
      rollDeltaDeg: 0,
    };
  }

  const dx =
    pose.centerXNorm < baseline.minCenterX
      ? baseline.minCenterX - pose.centerXNorm
      : pose.centerXNorm > baseline.maxCenterX
        ? pose.centerXNorm - baseline.maxCenterX
        : 0;

  const dy =
    pose.centerYNorm < baseline.minCenterY
      ? baseline.minCenterY - pose.centerYNorm
      : pose.centerYNorm > baseline.maxCenterY
        ? pose.centerYNorm - baseline.maxCenterY
        : 0;

  const centerOffsetNorm = Math.hypot(dx, dy);
  const baselineMidScale = (baseline.minInterocularNorm + baseline.maxInterocularNorm) * 0.5;
  const scaleRatio = baselineMidScale > 0 ? pose.interocularNorm / baselineMidScale : 1;
  const rollDeltaDeg = Math.abs(((pose.rollRad - baseline.medianRollRad) * 180) / Math.PI);

  if (centerOffsetNorm > DEFAULT_HEAD_DEVIATION_THRESHOLDS.maxCenterMarginNorm) {
    return {
      withinRange: false,
      reason: 'Head moved outside calibrated position range',
      centerOffsetNorm,
      scaleRatio,
      rollDeltaDeg,
    };
  }

  if (
    scaleRatio < DEFAULT_HEAD_DEVIATION_THRESHOLDS.minScaleRatio ||
    scaleRatio > DEFAULT_HEAD_DEVIATION_THRESHOLDS.maxScaleRatio
  ) {
    return {
      withinRange: false,
      reason: 'Camera distance changed significantly from calibration',
      centerOffsetNorm,
      scaleRatio,
      rollDeltaDeg,
    };
  }

  if (rollDeltaDeg > DEFAULT_HEAD_DEVIATION_THRESHOLDS.maxRollDeltaDeg) {
    return {
      withinRange: false,
      reason: 'Head tilt exceeds calibrated range',
      centerOffsetNorm,
      scaleRatio,
      rollDeltaDeg,
    };
  }

  return {
    withinRange: true,
    centerOffsetNorm,
    scaleRatio,
    rollDeltaDeg,
  };
}

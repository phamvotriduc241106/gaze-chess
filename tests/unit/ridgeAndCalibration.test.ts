import { describe, expect, it } from 'vitest';
import { getSquareCenter } from '../../src/chess/BoardMapping';
import type { BoardRect } from '../../src/chess/GameState';
import {
  buildCalibrationTrainingSet,
  CALIBRATION_GRID_COORDS,
  computeMedianFeatureVector,
  evaluateCalibrationValidation,
  generateCalibrationSchedule,
  generateValidationTargets,
  shouldInvalidateCalibration,
  type CalibrationMetadata,
} from '../../src/gaze/Calibration';
import { GazeEstimator, type WorkspaceRect } from '../../src/gaze/GazeEstimator';
import { RidgeRegression } from '../../src/gaze/RidgeRegression';
import type { GazeFeatureVector } from '../../src/vision/FeatureExtractor';
import {
  buildHeadRangeBaseline,
  checkHeadDeviation,
  type HeadPoseEstimate,
} from '../../src/vision/HeadPose';

function makeSyntheticFeature(normX: number, normY: number, noise = 0): GazeFeatureVector {
  return [
    (normX - 0.5) * 0.4 + noise,
    (normY - 0.5) * 0.35 - noise,
    (normX - 0.5) * 0.38 + noise,
    (normY - 0.5) * 0.36,
    0.5 + (normX - 0.5) * 0.03,
    0.42 + (normY - 0.5) * 0.02,
    -1.85,
    0.01 * (normX - 0.5),
    0.35,
    0.02,
  ];
}

function makePose(overrides: Partial<HeadPoseEstimate> = {}): HeadPoseEstimate {
  return {
    rollRad: 0,
    rollDeg: 0,
    yawRad: 0,
    pitchRad: 0,
    centerXNorm: 0.5,
    centerYNorm: 0.45,
    interocularNorm: 0.14,
    ...overrides,
  };
}

describe('RidgeRegression & Calibration', () => {
  it('fits linear function accurately with unregularized intercept', () => {
    const model = new RidgeRegression(0.001);
    const X = [
      [1, 2],
      [2, 1],
      [3, 4],
      [4, 2],
      [5, 3],
      [6, 1],
    ];
    // y = 2*x1 - 3*x2 + 10
    const y = X.map(([x1, x2]) => 2 * x1! - 3 * x2! + 10);
    model.fit(X, y);

    const pred = model.predict([3, 2]);
    expect(pred).toBeCloseTo(2 * 3 - 3 * 2 + 10, 1);
  });

  it('handles collinear / singular feature matrices safely without explicit inversion', () => {
    const model = new RidgeRegression(0.05);
    // Column 2 is exact duplicate of Column 1, Column 3 is constant
    const X = [
      [0, 0, 5],
      [1, 1, 5],
      [2, 2, 5],
      [3, 3, 5],
    ];
    const y = [1, 3, 5, 7];
    model.fit(X, y);

    const pred = model.predict([2, 2, 5]);
    expect(Number.isFinite(pred)).toBe(true);
    expect(pred).toBeCloseTo(5, 0);
  });

  it('rejects nonfinite training values, untrained predictions, and nonfinite inputs', () => {
    const model = new RidgeRegression(0.05);
    expect(() => model.predict([1, 2])).toThrow();
    expect(() => model.fit([[Number.NaN, 1]], [1])).toThrow();
    expect(() => model.fit([[1, 2]], [Number.POSITIVE_INFINITY])).toThrow();

    model.fit(
      [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ],
      [0, 1, 1, 2],
    );
    expect(() => model.predict([Number.NaN, 0])).toThrow();
  });

  it('serializes and deserializes RidgeRegression weights cleanly', () => {
    const model = new RidgeRegression(0.05);
    model.fit(
      [
        [0, 1],
        [1, 2],
        [2, 1],
        [3, 4],
      ],
      [2, 4, 3, 8],
    );
    const json = model.toJSON();
    const restored = RidgeRegression.fromJSON(json);
    expect(restored.predict([2, 1])).toBeCloseTo(model.predict([2, 1]), 10);
  });

  it('preserves out-of-board gaze predictions without clamping into board squares', () => {
    const estimator = new GazeEstimator(0.001);
    const schedule = generateCalibrationSchedule(() => 0.42);
    const samples = schedule.map((pt) => ({
      features: makeSyntheticFeature(pt.normX, pt.normY),
      targetNormX: pt.normX,
      targetNormY: pt.normY,
    }));
    estimator.train(samples);

    const workspaceRect: WorkspaceRect = { left: 0, top: 0, width: 1000, height: 800 };
    const farLeftFeatures = makeSyntheticFeature(-0.35, 1.25);
    const pred = estimator.predictWorkspace(farLeftFeatures, workspaceRect);

    expect(pred).not.toBeNull();
    expect(pred!.normX).toBeLessThan(0);
    expect(pred!.normY).toBeGreaterThan(1);
    expect(pred!.pixelX).toBeLessThan(0);
    expect(pred!.pixelY).toBeGreaterThan(800);
  });

  it('generates 32 calibration points across 2 passes with exact 4x4 coordinates and randomized pass 2', () => {
    const schedule = generateCalibrationSchedule(() => 0.25);
    expect(schedule).toHaveLength(32);

    const pass1 = schedule.slice(0, 16);
    const pass2 = schedule.slice(16);
    expect(pass1.every((p) => p.pass === 1)).toBe(true);
    expect(pass2.every((p) => p.pass === 2)).toBe(true);

    const expectedCoords = new Set<string>();
    for (const y of CALIBRATION_GRID_COORDS) {
      for (const x of CALIBRATION_GRID_COORDS) {
        expectedCoords.add(`${x},${y}`);
      }
    }
    expect(new Set(pass1.map((p) => `${p.normX},${p.normY}`))).toEqual(expectedCoords);
    expect(new Set(pass2.map((p) => `${p.normX},${p.normY}`))).toEqual(expectedCoords);

    // Ensure pass 2 order differs from pass 1 order
    const p1Order = pass1.map((p) => `${p.normX},${p.normY}`).join('|');
    const p2Order = pass2.map((p) => `${p.normX},${p.normY}`).join('|');
    expect(p2Order).not.toBe(p1Order);
  });

  it('computes element-wise median feature vector resistant to outliers', () => {
    const normal = makeSyntheticFeature(0.5, 0.5);
    const outlier = makeSyntheticFeature(5.0, -5.0);
    const median = computeMedianFeatureVector([normal, outlier, normal]);
    expect(median).not.toBeNull();
    expect(median![0]).toBeCloseTo(normal[0], 8);
    expect(median![1]).toBeCloseTo(normal[1], 8);
  });

  it('requires at least 15 valid samples per calibration target', () => {
    const pt = generateCalibrationSchedule()[0]!;
    expect(() =>
      buildCalibrationTrainingSet([
        {
          point: pt,
          samples: Array.from({ length: 14 }, () => makeSyntheticFeature(0.1, 0.1)),
          poses: [makePose()],
        },
      ]),
    ).toThrow(/14\/15/);
  });

  it('passes 16-square validation targets (>=80% accuracy, <=0.35sq median, <=0.75sq p90) on well-calibrated model', () => {
    const workspaceRect: WorkspaceRect = { left: 0, top: 0, width: 1200, height: 800 };
    const boardRect: BoardRect = { left: 280, top: 80, width: 640, height: 640 };

    const schedule = generateCalibrationSchedule(() => 0.37);
    const collected = schedule.map((point) => ({
      point,
      samples: Array.from({ length: 16 }, () =>
        makeSyntheticFeature(point.normX, point.normY),
      ),
      poses: [makePose()],
    }));

    const { trainingSamples } = buildCalibrationTrainingSet(collected);
    const estimator = new GazeEstimator(0.001);
    estimator.train(trainingSamples);

    const targets = generateValidationTargets(boardRect, workspaceRect, 'white');
    expect(targets).toHaveLength(16);

    const observations = targets.map((target) => ({
      target,
      samples: Array.from({ length: 16 }, () =>
        makeSyntheticFeature(target.normX, target.normY),
      ),
    }));

    const metrics = evaluateCalibrationValidation(
      estimator,
      observations,
      boardRect,
      workspaceRect,
      'white',
    );

    expect(metrics.passed).toBe(true);
    expect(metrics.classificationRate).toBe(1);
    expect(metrics.medianErrorSquareWidths).toBeLessThanOrEqual(0.35);
    expect(metrics.p90ErrorSquareWidths).toBeLessThanOrEqual(0.75);
  });

  it('fails validation cleanly when model accuracy falls below targets', () => {
    const workspaceRect: WorkspaceRect = { left: 0, top: 0, width: 1200, height: 800 };
    const boardRect: BoardRect = { left: 280, top: 80, width: 640, height: 640 };

    const schedule = generateCalibrationSchedule(() => 0.37);
    const estimator = new GazeEstimator(0.05);
    estimator.train(
      schedule.map((pt) => ({
        features: makeSyntheticFeature(pt.normX, pt.normY),
        targetNormX: pt.normX,
        targetNormY: pt.normY,
      })),
    );

    const targets = generateValidationTargets(boardRect, workspaceRect, 'white');
    // Inject shifted/corrupted features so predictions miss every square
    const observations = targets.map((target) => ({
      target,
      samples: Array.from({ length: 16 }, () => makeSyntheticFeature(0.1, 0.1)),
    }));

    const metrics = evaluateCalibrationValidation(
      estimator,
      observations,
      boardRect,
      workspaceRect,
      'white',
    );

    expect(metrics.passed).toBe(false);
    expect(metrics.classificationRate).toBeLessThan(0.8);
    expect(metrics.failureReasons.length).toBeGreaterThan(0);
  });

  it('invalidates calibration when camera changes or workspace geometry shifts substantially', () => {
    const meta: CalibrationMetadata = {
      calibratedAtIso: '2026-12-22T00:00:00Z',
      cameraDeviceId: 'cam-1',
      workspaceRect: { left: 0, top: 0, width: 1200, height: 800 },
      boardRect: { left: 280, top: 80, width: 640, height: 640 },
      headBaseline: null,
      validation: {
        totalTargets: 16,
        validPredictions: 16,
        meanAbsoluteErrorPx: 10,
        rmsePx: 12,
        medianErrorPx: 10,
        p90ErrorPx: 18,
        medianErrorSquareWidths: 0.125,
        p90ErrorSquareWidths: 0.225,
        classificationRate: 1,
        passed: true,
        failureReasons: [],
        perTarget: [],
      },
    };

    expect(
      shouldInvalidateCalibration(meta, 'cam-2', meta.workspaceRect).invalidate,
    ).toBe(true);
    expect(
      shouldInvalidateCalibration(meta, 'cam-1', {
        left: 0,
        top: 0,
        width: 800,
        height: 800,
      }).invalidate,
    ).toBe(true);
    expect(
      shouldInvalidateCalibration(meta, 'cam-1', meta.workspaceRect).invalidate,
    ).toBe(false);
    // Vertical scroll shifts top/left without changing workspace size -> must NOT invalidate
    expect(
      shouldInvalidateCalibration(meta, 'cam-1', {
        left: 0,
        top: -120,
        width: 1200,
        height: 800,
      }).invalidate,
    ).toBe(false);
  });

  it('detects excessive head movement outside calibrated baseline range', () => {
    const baseline = buildHeadRangeBaseline([
      makePose({ centerXNorm: 0.48, centerYNorm: 0.45, interocularNorm: 0.14 }),
      makePose({ centerXNorm: 0.52, centerYNorm: 0.47, interocularNorm: 0.14 }),
    ]);

    expect(checkHeadDeviation(makePose(), baseline).withinRange).toBe(true);
    expect(
      checkHeadDeviation(makePose({ centerXNorm: 0.8 }), baseline).withinRange,
    ).toBe(false);
    expect(
      checkHeadDeviation(makePose({ interocularNorm: 0.25 }), baseline).withinRange,
    ).toBe(false);

    // Confirm getSquareCenter works as expected for validation targets
    const c = getSquareCenter('a1', { left: 0, top: 0, width: 640, height: 640 }, 'white');
    expect(c).toEqual({ x: 40, y: 600 });
  });
});

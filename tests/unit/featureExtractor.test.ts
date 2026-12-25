import { describe, expect, it } from 'vitest';
import {
  BlinkDetector,
  extractBlinkScores,
} from '../../src/vision/BlinkDetector';
import {
  extractGazeFeatures,
  GAZE_FEATURE_DIMENSION,
} from '../../src/vision/FeatureExtractor';
import {
  LANDMARK_INDICES,
  MIN_REQUIRED_LANDMARKS,
  type NormalizedLandmarkLike,
} from '../../src/vision/IrisTracker';

function makeNeutralLandmarks(): NormalizedLandmarkLike[] {
  const lms: NormalizedLandmarkLike[] = Array.from(
    { length: MIN_REQUIRED_LANDMARKS },
    () => ({ x: 0.5, y: 0.5, z: 0 }),
  );

  // Subject's right eye (left in unmirrored camera image)
  lms[LANDMARK_INDICES.RIGHT_EYE_OUTER] = { x: 0.35, y: 0.4 };
  lms[LANDMARK_INDICES.RIGHT_EYE_INNER] = { x: 0.45, y: 0.4 };
  lms[LANDMARK_INDICES.RIGHT_EYE_UPPER] = { x: 0.4, y: 0.385 };
  lms[LANDMARK_INDICES.RIGHT_EYE_LOWER] = { x: 0.4, y: 0.415 };
  lms[LANDMARK_INDICES.RIGHT_IRIS_CENTER] = { x: 0.4, y: 0.4 };

  // Subject's left eye (right in unmirrored camera image)
  lms[LANDMARK_INDICES.LEFT_EYE_INNER] = { x: 0.55, y: 0.4 };
  lms[LANDMARK_INDICES.LEFT_EYE_OUTER] = { x: 0.65, y: 0.4 };
  lms[LANDMARK_INDICES.LEFT_EYE_UPPER] = { x: 0.6, y: 0.385 };
  lms[LANDMARK_INDICES.LEFT_EYE_LOWER] = { x: 0.6, y: 0.415 };
  lms[LANDMARK_INDICES.LEFT_IRIS_CENTER] = { x: 0.6, y: 0.4 };

  // Nose tip
  lms[LANDMARK_INDICES.NOSE_TIP] = { x: 0.5, y: 0.52 };

  return lms;
}

describe('FeatureExtractor & IrisTracker', () => {
  it('verifies MediaPipe 478-landmark iris and eye corner indices', () => {
    expect(LANDMARK_INDICES.RIGHT_IRIS_CENTER).toBe(468);
    expect(LANDMARK_INDICES.LEFT_IRIS_CENTER).toBe(473);
    expect(LANDMARK_INDICES.RIGHT_EYE_OUTER).toBe(33);
    expect(LANDMARK_INDICES.RIGHT_EYE_INNER).toBe(133);
    expect(LANDMARK_INDICES.LEFT_EYE_INNER).toBe(362);
    expect(LANDMARK_INDICES.LEFT_EYE_OUTER).toBe(263);
  });

  it('extracts 10 finite features with zero iris displacement when centered', () => {
    const lms = makeNeutralLandmarks();
    const out = extractGazeFeatures(lms, 1280, 720);
    expect(out).not.toBeNull();
    expect(out!.features).toHaveLength(GAZE_FEATURE_DIMENSION);
    expect(out!.features[0]).toBeCloseTo(0, 6);
    expect(out!.features[1]).toBeCloseTo(0, 6);
    expect(out!.features[2]).toBeCloseTo(0, 6);
    expect(out!.features[3]).toBeCloseTo(0, 6);
    expect(out!.features[4]).toBeCloseTo(0.5, 6); // eye midpoint X norm
    expect(out!.features[5]).toBeCloseTo(0.4, 6); // eye midpoint Y norm
    expect(out!.features[9]).toBeCloseTo(0, 6); // head roll rad
  });

  it('computes positive horizontal gazeX when irises shift right in image coords', () => {
    const lms = makeNeutralLandmarks();
    lms[LANDMARK_INDICES.RIGHT_IRIS_CENTER] = { x: 0.42, y: 0.4 };
    lms[LANDMARK_INDICES.LEFT_IRIS_CENTER] = { x: 0.62, y: 0.4 };

    const out = extractGazeFeatures(lms, 1280, 720)!;
    // Eye width = 0.10, iris shift = +0.02 -> gazeX = +0.20
    expect(out.features[0]).toBeCloseTo(0.2, 5);
    expect(out.features[2]).toBeCloseTo(0.2, 5);
  });

  it('computes positive vertical gazeY when irises shift downward in image coords', () => {
    const lms = makeNeutralLandmarks();
    lms[LANDMARK_INDICES.RIGHT_IRIS_CENTER] = { x: 0.4, y: 0.415 };
    lms[LANDMARK_INDICES.LEFT_IRIS_CENTER] = { x: 0.6, y: 0.415 };

    const out = extractGazeFeatures(lms, 1280, 720)!;
    // Aspect ratio: eye width = 0.10 * 1280 = 128 px; dy = 0.015 * 720 = 10.8 px
    expect(out.features[1]).toBeCloseTo(10.8 / 128, 5);
    expect(out.features[3]).toBeCloseTo(10.8 / 128, 5);
  });

  it('computes head roll angle and nose relative displacements accurately', () => {
    const lms = makeNeutralLandmarks();
    // Tilt left eye down by 0.05 in Y (in pixel coords)
    lms[LANDMARK_INDICES.LEFT_EYE_INNER] = { x: 0.55, y: 0.45 };
    lms[LANDMARK_INDICES.LEFT_EYE_OUTER] = { x: 0.65, y: 0.45 };
    lms[LANDMARK_INDICES.LEFT_IRIS_CENTER] = { x: 0.6, y: 0.45 };

    const out = extractGazeFeatures(lms, 1000, 1000)!;
    const expectedRoll = Math.atan2(50, 200);
    expect(out.features[9]).toBeCloseTo(expectedRoll, 5);
    expect(out.features[7]).toBeCloseTo(0, 5); // nose X centered
    expect(out.features[8]).toBeGreaterThan(0); // nose below eye midpoint
  });

  it('rejects missing or incomplete landmark arrays', () => {
    const tooShort = makeNeutralLandmarks().slice(0, 400);
    expect(extractGazeFeatures(tooShort, 1280, 720)).toBeNull();
  });

  it('rejects nonfinite landmark coordinates', () => {
    const lms = makeNeutralLandmarks();
    lms[LANDMARK_INDICES.RIGHT_IRIS_CENTER] = { x: Number.NaN, y: 0.4 };
    expect(extractGazeFeatures(lms, 1280, 720)).toBeNull();

    const lmsInf = makeNeutralLandmarks();
    lmsInf[LANDMARK_INDICES.NOSE_TIP] = { x: 0.5, y: Number.POSITIVE_INFINITY };
    expect(extractGazeFeatures(lmsInf, 1280, 720)).toBeNull();
  });

  it('rejects degenerate eye geometry and invalid frame dimensions', () => {
    const lms = makeNeutralLandmarks();
    // Collapse right eye corners to a single point
    lms[LANDMARK_INDICES.RIGHT_EYE_INNER] = { x: 0.35, y: 0.4 };
    expect(extractGazeFeatures(lms, 1280, 720)).toBeNull();

    const valid = makeNeutralLandmarks();
    expect(extractGazeFeatures(valid, 0, 720)).toBeNull();
    expect(extractGazeFeatures(valid, 1280, -100)).toBeNull();
  });

  it('classifies ordinary blinks (80-350ms) and deliberate long blinks (400-800ms)', () => {
    const detector = new BlinkDetector();
    const { leftBlinkScore, rightBlinkScore } = extractBlinkScores([
      { categoryName: 'eyeBlinkLeft', score: 0.8 },
      { categoryName: 'eyeBlinkRight', score: 0.78 },
    ]);
    expect(leftBlinkScore).toBe(0.8);
    expect(rightBlinkScore).toBe(0.78);

    // Reliable open before closure
    detector.update({
      timestampMs: 100,
      leftBlinkScore: 0.1,
      rightBlinkScore: 0.1,
      trackingReliable: true,
    });
    // Closure
    detector.update({
      timestampMs: 200,
      leftBlinkScore: 0.8,
      rightBlinkScore: 0.8,
      trackingReliable: true,
    });
    // Reopen after 180 ms -> ordinary blink
    const ord = detector.update({
      timestampMs: 380,
      leftBlinkScore: 0.1,
      rightBlinkScore: 0.1,
      trackingReliable: true,
    });
    expect(ord.event).toBe('ordinary_blink');

    // Now test long blink (550 ms) with reliable tracking
    detector.update({
      timestampMs: 1000,
      leftBlinkScore: 0.75,
      rightBlinkScore: 0.75,
      trackingReliable: true,
    });
    const longRes = detector.update({
      timestampMs: 1550,
      leftBlinkScore: 0.2,
      rightBlinkScore: 0.2,
      trackingReliable: true,
    });
    expect(longRes.event).toBe('long_blink');
  });

  it('suppresses long-blink gesture if tracking was unreliable upon reopening', () => {
    const detector = new BlinkDetector({ closureScoreThreshold: 0.6 });
    detector.update({
      timestampMs: 0,
      leftBlinkScore: 0.1,
      rightBlinkScore: 0.1,
      trackingReliable: true,
    });
    detector.update({
      timestampMs: 100,
      leftBlinkScore: 0.7,
      rightBlinkScore: 0.7,
      trackingReliable: true,
    });
    const res = detector.update({
      timestampMs: 650,
      leftBlinkScore: 0.2,
      rightBlinkScore: 0.2,
      trackingReliable: false,
    });
    expect(res.event).toBe('none');
  });
});

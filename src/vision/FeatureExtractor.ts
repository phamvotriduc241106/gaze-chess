import { extractEyeLandmarks, type ExtractedEyes, type NormalizedLandmarkLike } from './IrisTracker';
import { estimateHeadPose, type HeadPoseEstimate } from './HeadPose';

export const GAZE_FEATURE_DIMENSION = 10;

export type GazeFeatureVector = [
  number, // 1. Right iris horizontal displacement
  number, // 2. Right iris vertical displacement
  number, // 3. Left iris horizontal displacement
  number, // 4. Left iris vertical displacement
  number, // 5. Normalized horizontal position of eye midpoint
  number, // 6. Normalized vertical position of eye midpoint
  number, // 7. Log-normalized interocular distance
  number, // 8. Horizontal nose displacement relative to eye midpoint
  number, // 9. Vertical nose displacement relative to eye midpoint
  number, // 10. Head roll angle (rad)
];

export interface FeatureExtractionOutput {
  features: GazeFeatureVector;
  eyes: ExtractedEyes;
  headPose: HeadPoseEstimate;
}

export function isValidFeatureVector(vec: readonly number[]): vec is GazeFeatureVector {
  if (vec.length !== GAZE_FEATURE_DIMENSION) return false;
  for (let i = 0; i < GAZE_FEATURE_DIMENSION; i++) {
    if (!Number.isFinite(vec[i])) return false;
  }
  return true;
}

/**
 * Extracts the 10-dimensional gaze feature vector specified in Section 6 from
 * normalized MediaPipe landmarks and frame dimensions.
 * Returns null if landmarks are missing, geometry is degenerate, or any feature
 * value is nonfinite.
 */
export function extractGazeFeatures(
  landmarks: readonly NormalizedLandmarkLike[],
  frameWidth: number,
  frameHeight: number,
  transformMatrix?: readonly number[] | null,
): FeatureExtractionOutput | null {
  const eyes = extractEyeLandmarks(landmarks, frameWidth, frameHeight);
  if (!eyes) return null;

  const headPose = estimateHeadPose(eyes, frameWidth, frameHeight, transformMatrix);

  const f1 = eyes.right.gazeX;
  const f2 = eyes.right.gazeY;
  const f3 = eyes.left.gazeX;
  const f4 = eyes.left.gazeY;
  const f5 = eyes.eyeMidpoint.x / frameWidth;
  const f6 = eyes.eyeMidpoint.y / frameHeight;
  const f7 = Math.log(eyes.interocularDistancePx / frameWidth);
  const f8 = (eyes.noseTip.x - eyes.eyeMidpoint.x) / eyes.interocularDistancePx;
  const f9 = (eyes.noseTip.y - eyes.eyeMidpoint.y) / eyes.interocularDistancePx;
  const f10 = headPose.rollRad;

  const features: GazeFeatureVector = [f1, f2, f3, f4, f5, f6, f7, f8, f9, f10];

  if (!isValidFeatureVector(features)) {
    return null;
  }

  return {
    features,
    eyes,
    headPose,
  };
}

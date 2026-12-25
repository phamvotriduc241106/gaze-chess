/**
 * Verified against `@mediapipe/tasks-vision@1.5.0` FaceLandmarker topology
 * (478 landmarks including 10 iris landmarks 468..477).
 */
export const LANDMARK_INDICES = {
  // Subject's right eye (image left in unmirrored camera coordinates)
  RIGHT_EYE_OUTER: 33,
  RIGHT_EYE_INNER: 133,
  RIGHT_EYE_UPPER: 159,
  RIGHT_EYE_LOWER: 145,
  RIGHT_IRIS_CENTER: 468,
  RIGHT_IRIS_CONTOUR: [469, 470, 471, 472] as const,

  // Subject's left eye (image right in unmirrored camera coordinates)
  LEFT_EYE_INNER: 362,
  LEFT_EYE_OUTER: 263,
  LEFT_EYE_UPPER: 386,
  LEFT_EYE_LOWER: 374,
  LEFT_IRIS_CENTER: 473,
  LEFT_IRIS_CONTOUR: [474, 475, 476, 477] as const,

  // Nose & facial reference
  NOSE_TIP: 1,
} as const;

export const MIN_REQUIRED_LANDMARKS = 478;
export const MIN_EYE_CORNER_DISTANCE_PX = 4;

export interface Point2D {
  x: number;
  y: number;
}

export interface NormalizedLandmarkLike {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface EyeGeometry {
  outerCorner: Point2D;
  innerCorner: Point2D;
  upperLid: Point2D;
  lowerLid: Point2D;
  irisCenter: Point2D;
  midpoint: Point2D;
  cornerDistancePx: number;
  lidOpenRatio: number;
  /** Unit vector along eye-corner axis (oriented left-to-right in image coords) */
  u: Point2D;
  /** Perpendicular unit vector pointing downward in image coords */
  v: Point2D;
  gazeX: number;
  gazeY: number;
}

export interface ExtractedEyes {
  right: EyeGeometry;
  left: EyeGeometry;
  eyeMidpoint: Point2D;
  interocularDistancePx: number;
  noseTip: Point2D;
}

export function isFinitePoint(p: Point2D): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function toPixelPoint(
  landmark: NormalizedLandmarkLike | undefined,
  frameWidth: number,
  frameHeight: number,
): Point2D | null {
  if (!landmark) return null;
  if (!Number.isFinite(landmark.x) || !Number.isFinite(landmark.y)) {
    return null;
  }
  return {
    x: landmark.x * frameWidth,
    y: landmark.y * frameHeight,
  };
}

function computeIrisCenter(
  landmarks: readonly NormalizedLandmarkLike[],
  centerIndex: number,
  contourIndices: readonly number[],
  frameWidth: number,
  frameHeight: number,
): Point2D | null {
  const centerLm = landmarks[centerIndex];
  if (centerLm !== undefined) {
    return toPixelPoint(centerLm, frameWidth, frameHeight);
  }

  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const idx of contourIndices) {
    const lm = landmarks[idx];
    if (lm === undefined) continue;
    const pt = toPixelPoint(lm, frameWidth, frameHeight);
    if (!pt) return null;
    sx += pt.x;
    sy += pt.y;
    count++;
  }
  if (count === 0) return null;
  return { x: sx / count, y: sy / count };
}

export function buildEyeGeometry(
  outerCorner: Point2D,
  innerCorner: Point2D,
  upperLid: Point2D,
  lowerLid: Point2D,
  irisCenter: Point2D,
): EyeGeometry | null {
  if (
    !isFinitePoint(outerCorner) ||
    !isFinitePoint(innerCorner) ||
    !isFinitePoint(upperLid) ||
    !isFinitePoint(lowerLid) ||
    !isFinitePoint(irisCenter)
  ) {
    return null;
  }

  // Orient corner axis consistently left-to-right in image space so v points downward (+y).
  const leftMost = outerCorner.x <= innerCorner.x ? outerCorner : innerCorner;
  const rightMost = outerCorner.x <= innerCorner.x ? innerCorner : outerCorner;

  const dx = rightMost.x - leftMost.x;
  const dy = rightMost.y - leftMost.y;
  const d = Math.hypot(dx, dy);

  if (!Number.isFinite(d) || d < MIN_EYE_CORNER_DISTANCE_PX) {
    return null;
  }

  const u: Point2D = { x: dx / d, y: dy / d };
  // Rotate u by +90 deg in image coords (+x right, +y down) -> (-u.y, u.x) points downward.
  const v: Point2D = { x: -u.y, y: u.x };

  const midpoint: Point2D = {
    x: (outerCorner.x + innerCorner.x) * 0.5,
    y: (outerCorner.y + innerCorner.y) * 0.5,
  };

  const relX = irisCenter.x - midpoint.x;
  const relY = irisCenter.y - midpoint.y;

  const gazeX = (relX * u.x + relY * u.y) / d;
  const gazeY = (relX * v.x + relY * v.y) / d;

  if (!Number.isFinite(gazeX) || !Number.isFinite(gazeY)) {
    return null;
  }

  const lidGap = Math.hypot(lowerLid.x - upperLid.x, lowerLid.y - upperLid.y);
  const lidOpenRatio = lidGap / d;

  return {
    outerCorner,
    innerCorner,
    upperLid,
    lowerLid,
    irisCenter,
    midpoint,
    cornerDistancePx: d,
    lidOpenRatio,
    u,
    v,
    gazeX,
    gazeY,
  };
}

/**
 * Extracts validated right & left eye geometries, midpoint, interocular distance,
 * and nose position in camera pixel coordinates from normalized MediaPipe landmarks.
 */
export function extractEyeLandmarks(
  landmarks: readonly NormalizedLandmarkLike[],
  frameWidth: number,
  frameHeight: number,
): ExtractedEyes | null {
  if (
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    frameWidth <= 0 ||
    frameHeight <= 0
  ) {
    return null;
  }

  if (landmarks.length < MIN_REQUIRED_LANDMARKS) {
    return null;
  }

  const rOuter = toPixelPoint(landmarks[LANDMARK_INDICES.RIGHT_EYE_OUTER], frameWidth, frameHeight);
  const rInner = toPixelPoint(landmarks[LANDMARK_INDICES.RIGHT_EYE_INNER], frameWidth, frameHeight);
  const rUpper = toPixelPoint(landmarks[LANDMARK_INDICES.RIGHT_EYE_UPPER], frameWidth, frameHeight);
  const rLower = toPixelPoint(landmarks[LANDMARK_INDICES.RIGHT_EYE_LOWER], frameWidth, frameHeight);
  const rIris = computeIrisCenter(
    landmarks,
    LANDMARK_INDICES.RIGHT_IRIS_CENTER,
    LANDMARK_INDICES.RIGHT_IRIS_CONTOUR,
    frameWidth,
    frameHeight,
  );

  const lInner = toPixelPoint(landmarks[LANDMARK_INDICES.LEFT_EYE_INNER], frameWidth, frameHeight);
  const lOuter = toPixelPoint(landmarks[LANDMARK_INDICES.LEFT_EYE_OUTER], frameWidth, frameHeight);
  const lUpper = toPixelPoint(landmarks[LANDMARK_INDICES.LEFT_EYE_UPPER], frameWidth, frameHeight);
  const lLower = toPixelPoint(landmarks[LANDMARK_INDICES.LEFT_EYE_LOWER], frameWidth, frameHeight);
  const lIris = computeIrisCenter(
    landmarks,
    LANDMARK_INDICES.LEFT_IRIS_CENTER,
    LANDMARK_INDICES.LEFT_IRIS_CONTOUR,
    frameWidth,
    frameHeight,
  );

  const noseTip = toPixelPoint(landmarks[LANDMARK_INDICES.NOSE_TIP], frameWidth, frameHeight);

  if (
    !rOuter || !rInner || !rUpper || !rLower || !rIris ||
    !lInner || !lOuter || !lUpper || !lLower || !lIris ||
    !noseTip
  ) {
    return null;
  }

  const right = buildEyeGeometry(rOuter, rInner, rUpper, rLower, rIris);
  const left = buildEyeGeometry(lOuter, lInner, lUpper, lLower, lIris);

  if (!right || !left) {
    return null;
  }

  const interocularDistancePx = Math.hypot(
    left.midpoint.x - right.midpoint.x,
    left.midpoint.y - right.midpoint.y,
  );

  if (!Number.isFinite(interocularDistancePx) || interocularDistancePx < 10) {
    return null;
  }

  const eyeMidpoint: Point2D = {
    x: (right.midpoint.x + left.midpoint.x) * 0.5,
    y: (right.midpoint.y + left.midpoint.y) * 0.5,
  };

  return {
    right,
    left,
    eyeMidpoint,
    interocularDistancePx,
    noseTip,
  };
}

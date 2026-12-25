export interface BlendshapeCategoryLike {
  categoryName: string;
  score: number;
}

export interface BlinkThresholds {
  closureScoreThreshold: number;
  reopenScoreThreshold: number;
  ordinaryMinMs: number;
  ordinaryMaxMs: number;
  longMinMs: number;
  longMaxMs: number;
  minLidClosedRatio: number;
}

export const DEFAULT_BLINK_THRESHOLDS: BlinkThresholds = {
  closureScoreThreshold: 0.65,
  reopenScoreThreshold: 0.35,
  ordinaryMinMs: 80,
  ordinaryMaxMs: 350,
  longMinMs: 400,
  longMaxMs: 800,
  minLidClosedRatio: 0.14,
};

export type BlinkEventKind = 'none' | 'ordinary_blink' | 'long_blink';

export interface BlinkFrameInput {
  timestampMs: number;
  leftBlinkScore: number | null;
  rightBlinkScore: number | null;
  leftLidRatio?: number | null;
  rightLidRatio?: number | null;
  trackingReliable: boolean;
}

export interface BlinkDetectionResult {
  isEyeClosed: boolean;
  event: BlinkEventKind;
  closureDurationMs: number;
  leftScore: number | null;
  rightScore: number | null;
}

export function extractBlinkScores(
  categories: readonly BlendshapeCategoryLike[] | undefined,
): { leftBlinkScore: number | null; rightBlinkScore: number | null } {
  if (!categories || categories.length === 0) {
    return { leftBlinkScore: null, rightBlinkScore: null };
  }

  let leftBlinkScore: number | null = null;
  let rightBlinkScore: number | null = null;

  for (const cat of categories) {
    if (cat.categoryName === 'eyeBlinkLeft' && Number.isFinite(cat.score)) {
      leftBlinkScore = cat.score;
    } else if (cat.categoryName === 'eyeBlinkRight' && Number.isFinite(cat.score)) {
      rightBlinkScore = cat.score;
    }
  }

  return { leftBlinkScore, rightBlinkScore };
}

/**
 * Classifies ordinary blinks (80–350 ms) vs deliberate long-blink gestures
 * (400–800 ms) using MediaPipe eye-blink blendshape scores and eyelid geometry.
 * Long-blink emission requires reliable tracking immediately before closure and
 * upon reopening.
 */
export class BlinkDetector {
  private thresholds: BlinkThresholds;
  private closedSinceMs: number | null = null;
  private wasReliableBeforeClosure = false;
  private lastReliableBeforeTimestampMs: number | null = null;

  constructor(thresholds: Partial<BlinkThresholds> = {}) {
    this.thresholds = { ...DEFAULT_BLINK_THRESHOLDS, ...thresholds };
  }

  public getThresholds(): BlinkThresholds {
    return { ...this.thresholds };
  }

  public updateThresholds(next: Partial<BlinkThresholds>): void {
    this.thresholds = { ...this.thresholds, ...next };
  }

  public reset(): void {
    this.closedSinceMs = null;
    this.wasReliableBeforeClosure = false;
    this.lastReliableBeforeTimestampMs = null;
  }

  public update(input: BlinkFrameInput): BlinkDetectionResult {
    const {
      timestampMs,
      leftBlinkScore,
      rightBlinkScore,
      leftLidRatio,
      rightLidRatio,
      trackingReliable,
    } = input;

    const hasBlendshapes =
      leftBlinkScore !== null &&
      rightBlinkScore !== null &&
      Number.isFinite(leftBlinkScore) &&
      Number.isFinite(rightBlinkScore);

    const closedByBlendshape =
      hasBlendshapes &&
      leftBlinkScore >= this.thresholds.closureScoreThreshold &&
      rightBlinkScore >= this.thresholds.closureScoreThreshold;

    const openByBlendshape =
      hasBlendshapes &&
      leftBlinkScore <= this.thresholds.reopenScoreThreshold &&
      rightBlinkScore <= this.thresholds.reopenScoreThreshold;

    // Fallback to eyelid geometry if blendshapes are absent
    const hasLidRatios =
      typeof leftLidRatio === 'number' &&
      typeof rightLidRatio === 'number' &&
      Number.isFinite(leftLidRatio) &&
      Number.isFinite(rightLidRatio);

    const closedByLid =
      !hasBlendshapes &&
      hasLidRatios &&
      leftLidRatio <= this.thresholds.minLidClosedRatio &&
      rightLidRatio <= this.thresholds.minLidClosedRatio;

    const openByLid =
      !hasBlendshapes &&
      hasLidRatios &&
      leftLidRatio > this.thresholds.minLidClosedRatio * 1.4 &&
      rightLidRatio > this.thresholds.minLidClosedRatio * 1.4;

    const isClosedSignal = closedByBlendshape || closedByLid;
    const isOpenSignal = openByBlendshape || openByLid;

    if (this.closedSinceMs === null) {
      if (trackingReliable && !isClosedSignal) {
        this.lastReliableBeforeTimestampMs = timestampMs;
      }

      if (isClosedSignal) {
        this.closedSinceMs = timestampMs;
        this.wasReliableBeforeClosure =
          trackingReliable ||
          (this.lastReliableBeforeTimestampMs !== null &&
            timestampMs - this.lastReliableBeforeTimestampMs <= 200);
        return {
          isEyeClosed: true,
          event: 'none',
          closureDurationMs: 0,
          leftScore: leftBlinkScore,
          rightScore: rightBlinkScore,
        };
      }

      return {
        isEyeClosed: false,
        event: 'none',
        closureDurationMs: 0,
        leftScore: leftBlinkScore,
        rightScore: rightBlinkScore,
      };
    }

    // Currently closed
    const durationMs = Math.max(0, timestampMs - this.closedSinceMs);

    if (isOpenSignal) {
      let event: BlinkEventKind = 'none';
      if (
        durationMs >= this.thresholds.ordinaryMinMs &&
        durationMs <= this.thresholds.ordinaryMaxMs
      ) {
        event = 'ordinary_blink';
      } else if (
        durationMs >= this.thresholds.longMinMs &&
        durationMs <= this.thresholds.longMaxMs &&
        this.wasReliableBeforeClosure &&
        trackingReliable
      ) {
        event = 'long_blink';
      }

      this.closedSinceMs = null;
      this.wasReliableBeforeClosure = false;
      if (trackingReliable) {
        this.lastReliableBeforeTimestampMs = timestampMs;
      }

      return {
        isEyeClosed: false,
        event,
        closureDurationMs: durationMs,
        leftScore: leftBlinkScore,
        rightScore: rightBlinkScore,
      };
    }

    return {
      isEyeClosed: true,
      event: 'none',
      closureDurationMs: durationMs,
      leftScore: leftBlinkScore,
      rightScore: rightBlinkScore,
    };
  }
}

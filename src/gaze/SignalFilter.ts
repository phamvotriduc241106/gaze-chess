export const DEFAULT_EMA_TIME_CONSTANT_MS = 80;
export const TRACKING_INTERRUPTION_RESET_MS = 150;

export interface FilteredGazePoint {
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  timestampMs: number;
  alpha: number;
  wasResetByInterruption: boolean;
}

export interface SignalFilterInput {
  x: number;
  y: number;
  timestampMs: number;
  isTrackingValid: boolean;
  isBlink: boolean;
  headWithinRange: boolean;
}

function medianOfThree(values: readonly number[]): number {
  if (values.length === 1) return values[0]!;
  if (values.length === 2) return (values[0]! + values[1]!) * 0.5;
  const sorted = [values[0]!, values[1]!, values[2]!].sort((a, b) => a - b);
  return sorted[1]!;
}

/**
 * Combines a 3-sample median filter with a time-aware exponential moving average
 * (timeConstant = 80 ms), blink rejection, head-deviation gating, and
 * tracking-interruption detection (> 150 ms resets dwell & filter state).
 */
export class SignalFilter {
  private readonly timeConstantMs: number;
  private readonly interruptionResetMs: number;

  private medianWindowX: number[] = [];
  private medianWindowY: number[] = [];
  private emaX: number | null = null;
  private emaY: number | null = null;
  private lastValidTimestampMs: number | null = null;

  constructor(
    timeConstantMs = DEFAULT_EMA_TIME_CONSTANT_MS,
    interruptionResetMs = TRACKING_INTERRUPTION_RESET_MS,
  ) {
    this.timeConstantMs = timeConstantMs;
    this.interruptionResetMs = interruptionResetMs;
  }

  public reset(): void {
    this.medianWindowX = [];
    this.medianWindowY = [];
    this.emaX = null;
    this.emaY = null;
    this.lastValidTimestampMs = null;
  }

  public getLastValidTimestampMs(): number | null {
    return this.lastValidTimestampMs;
  }

  public getLastFilteredPoint(): { x: number; y: number } | null {
    if (this.emaX === null || this.emaY === null) return null;
    return { x: this.emaX, y: this.emaY };
  }

  public update(input: SignalFilterInput): {
    point: FilteredGazePoint | null;
    interruptionExceeded: boolean;
    rejectedReason: 'none' | 'tracking_lost' | 'blink' | 'head_out_of_range' | 'nonfinite';
  } {
    const { x, y, timestampMs, isTrackingValid, isBlink, headWithinRange } = input;

    const gapFromLastValid =
      this.lastValidTimestampMs !== null ? timestampMs - this.lastValidTimestampMs : 0;
    const interruptionExceeded =
      this.lastValidTimestampMs !== null && gapFromLastValid > this.interruptionResetMs;

    if (!isTrackingValid) {
      if (interruptionExceeded) {
        this.reset();
      }
      return {
        point: null,
        interruptionExceeded,
        rejectedReason: 'tracking_lost',
      };
    }

    if (isBlink) {
      return {
        point: null,
        interruptionExceeded,
        rejectedReason: 'blink',
      };
    }

    if (!headWithinRange) {
      return {
        point: null,
        interruptionExceeded,
        rejectedReason: 'head_out_of_range',
      };
    }

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(timestampMs)) {
      return {
        point: null,
        interruptionExceeded,
        rejectedReason: 'nonfinite',
      };
    }

    let wasResetByInterruption = false;
    if (interruptionExceeded) {
      this.reset();
      wasResetByInterruption = true;
    }

    // 1. 3-sample median filter
    this.medianWindowX.push(x);
    this.medianWindowY.push(y);
    if (this.medianWindowX.length > 3) this.medianWindowX.shift();
    if (this.medianWindowY.length > 3) this.medianWindowY.shift();

    const medX = medianOfThree(this.medianWindowX);
    const medY = medianOfThree(this.medianWindowY);

    // 2. Time-aware exponential moving average
    let alpha = 1;
    if (this.emaX !== null && this.emaY !== null && this.lastValidTimestampMs !== null) {
      const deltaTime = Math.max(0, timestampMs - this.lastValidTimestampMs);
      alpha = 1 - Math.exp(-deltaTime / this.timeConstantMs);
      this.emaX = alpha * medX + (1 - alpha) * this.emaX;
      this.emaY = alpha * medY + (1 - alpha) * this.emaY;
    } else {
      this.emaX = medX;
      this.emaY = medY;
    }

    this.lastValidTimestampMs = timestampMs;

    return {
      point: {
        x: this.emaX,
        y: this.emaY,
        rawX: x,
        rawY: y,
        timestampMs,
        alpha,
        wasResetByInterruption,
      },
      interruptionExceeded: wasResetByInterruption,
      rejectedReason: 'none',
    };
  }
}

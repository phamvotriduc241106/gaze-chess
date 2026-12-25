export interface DwellSample {
  targetId: string | null;
  thresholdMs: number;
  timestampMs: number;
  trackingReliable: boolean;
  interruptionReset?: boolean;
}

export interface DwellState {
  targetId: string | null;
  elapsedMs: number;
  thresholdMs: number;
  progress: number;
  completed: boolean;
  justCompleted: boolean;
}

/**
 * Accumulates gaze dwell time on semantic targets while resetting immediately on
 * target changes, unreliable tracking, or interruptions > 150 ms.
 * Guarantees at most one `justCompleted` trigger per dwell cycle.
 */
export class DwellDetector {
  private currentTargetId: string | null = null;
  private startTimestampMs: number | null = null;
  private lastTimestampMs: number | null = null;
  private firedForCurrentLock = false;

  public reset(): void {
    this.currentTargetId = null;
    this.startTimestampMs = null;
    this.lastTimestampMs = null;
    this.firedForCurrentLock = false;
  }

  public getCurrentTargetId(): string | null {
    return this.currentTargetId;
  }

  public update(sample: DwellSample): DwellState {
    const {
      targetId,
      thresholdMs,
      timestampMs,
      trackingReliable,
      interruptionReset = false,
    } = sample;

    if (
      !trackingReliable ||
      interruptionReset ||
      !targetId ||
      !Number.isFinite(timestampMs) ||
      !Number.isFinite(thresholdMs) ||
      thresholdMs <= 0
    ) {
      this.reset();
      return {
        targetId: null,
        elapsedMs: 0,
        thresholdMs: Math.max(1, thresholdMs),
        progress: 0,
        completed: false,
        justCompleted: false,
      };
    }

    if (this.currentTargetId !== targetId) {
      this.currentTargetId = targetId;
      this.startTimestampMs = timestampMs;
      this.lastTimestampMs = timestampMs;
      this.firedForCurrentLock = false;
      return {
        targetId,
        elapsedMs: 0,
        thresholdMs,
        progress: 0,
        completed: false,
        justCompleted: false,
      };
    }

    if (this.startTimestampMs === null) {
      this.startTimestampMs = timestampMs;
    }

    // Monotonic clock guard
    if (this.lastTimestampMs !== null && timestampMs < this.lastTimestampMs) {
      return {
        targetId,
        elapsedMs: Math.max(0, this.lastTimestampMs - this.startTimestampMs),
        thresholdMs,
        progress: Math.min(
          1,
          Math.max(0, (this.lastTimestampMs - this.startTimestampMs) / thresholdMs),
        ),
        completed: this.firedForCurrentLock,
        justCompleted: false,
      };
    }

    this.lastTimestampMs = timestampMs;
    const elapsedMs = Math.max(0, timestampMs - this.startTimestampMs);
    const progress = Math.min(1, elapsedMs / thresholdMs);

    if (elapsedMs >= thresholdMs && !this.firedForCurrentLock) {
      this.firedForCurrentLock = true;
      return {
        targetId,
        elapsedMs,
        thresholdMs,
        progress: 1,
        completed: true,
        justCompleted: true,
      };
    }

    return {
      targetId,
      elapsedMs,
      thresholdMs,
      progress,
      completed: this.firedForCurrentLock,
      justCompleted: false,
    };
  }
}

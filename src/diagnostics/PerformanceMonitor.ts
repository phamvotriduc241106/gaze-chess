export interface PerformanceSnapshot {
  uiFps: number;
  visionFps: number;
  visionLastMs: number;
  visionP95Ms: number;
  droppedFrames: number;
  processedFrames: number;
  memoryUsedMb: number | null;
}

export class UiFpsTracker {
  private timestamps: number[] = [];

  public recordFrame(nowMs: number): number {
    this.timestamps.push(nowMs);
    while (this.timestamps.length > 0 && nowMs - this.timestamps[0]! > 1000) {
      this.timestamps.shift();
    }
    if (this.timestamps.length < 2) return 0;
    const spanSec = (this.timestamps[this.timestamps.length - 1]! - this.timestamps[0]!) / 1000;
    return spanSec > 0 ? (this.timestamps.length - 1) / spanSec : 0;
  }

  public reset(): void {
    this.timestamps = [];
  }
}

export function getBrowserMemoryUsedMb(): number | null {
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize?: number };
  };
  const used = perf.memory?.usedJSHeapSize;
  if (typeof used === 'number' && Number.isFinite(used)) {
    return Math.round((used / (1024 * 1024)) * 10) / 10;
  }
  return null;
}

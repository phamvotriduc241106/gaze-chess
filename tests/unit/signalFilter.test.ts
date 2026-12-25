import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EMA_TIME_CONSTANT_MS,
  SignalFilter,
  TRACKING_INTERRUPTION_RESET_MS,
} from '../../src/gaze/SignalFilter';
import {
  assessTrackingQuality,
  HEURISTIC_QUALITY_LABEL,
} from '../../src/gaze/TrackingQuality';

describe('SignalFilter & TrackingQuality', () => {
  it('suppresses single-frame outlier spikes via 3-sample median filter', () => {
    const filter = new SignalFilter(80, 150);

    filter.update({
      x: 100,
      y: 100,
      timestampMs: 0,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });
    // Single huge outlier spike
    const spiked = filter.update({
      x: 900,
      y: 900,
      timestampMs: 50,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });
    // Third normal sample -> median of [100, 900, 102] is 102!
    const recovered = filter.update({
      x: 102,
      y: 102,
      timestampMs: 100,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });

    expect(spiked.point).not.toBeNull();
    expect(recovered.point!.x).toBeLessThan(350);
    expect(recovered.point!.y).toBeLessThan(350);
  });

  it('applies exact time-aware EMA formula with timeConstant = 80 ms', () => {
    const filter = new SignalFilter(DEFAULT_EMA_TIME_CONSTANT_MS, 150);
    filter.update({
      x: 100,
      y: 200,
      timestampMs: 0,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });
    // Fill median window with 200 so median is 200 on 3rd sample
    filter.update({
      x: 200,
      y: 200,
      timestampMs: 40,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });
    const prev = filter.getLastFilteredPoint()!;
    const out = filter.update({
      x: 200,
      y: 200,
      timestampMs: 120, // deltaTime = 80 ms -> alpha = 1 - exp(-1)
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });

    const expectedAlpha = 1 - Math.exp(-80 / 80);
    expect(out.point!.alpha).toBeCloseTo(expectedAlpha, 6);
    expect(out.point!.x).toBeCloseTo(
      expectedAlpha * 200 + (1 - expectedAlpha) * prev.x,
      6,
    );
  });

  it('resets filter and flags interruption when tracking gap exceeds 150 ms', () => {
    const filter = new SignalFilter(80, TRACKING_INTERRUPTION_RESET_MS);
    filter.update({
      x: 100,
      y: 100,
      timestampMs: 0,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });

    const lost = filter.update({
      x: Number.NaN,
      y: Number.NaN,
      timestampMs: 200, // 200 ms > 150 ms
      isTrackingValid: false,
      isBlink: false,
      headWithinRange: true,
    });
    expect(lost.point).toBeNull();
    expect(lost.interruptionExceeded).toBe(true);
    expect(filter.getLastFilteredPoint()).toBeNull();
  });

  it('does not trigger interruption reset for brief loss <= 150 ms', () => {
    const filter = new SignalFilter(80, 150);
    filter.update({
      x: 300,
      y: 300,
      timestampMs: 100,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });

    const briefLoss = filter.update({
      x: 0,
      y: 0,
      timestampMs: 200, // 100 ms <= 150 ms
      isTrackingValid: false,
      isBlink: false,
      headWithinRange: true,
    });
    expect(briefLoss.interruptionExceeded).toBe(false);
    expect(filter.getLastFilteredPoint()).not.toBeNull();
  });

  it('rejects blink frames and head-out-of-range frames without advancing EMA', () => {
    const filter = new SignalFilter();
    filter.update({
      x: 400,
      y: 400,
      timestampMs: 0,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: true,
    });

    const blinkOut = filter.update({
      x: 50,
      y: 50,
      timestampMs: 50,
      isTrackingValid: true,
      isBlink: true,
      headWithinRange: true,
    });
    expect(blinkOut.point).toBeNull();
    expect(blinkOut.rejectedReason).toBe('blink');

    const headOut = filter.update({
      x: 50,
      y: 50,
      timestampMs: 80,
      isTrackingValid: true,
      isBlink: false,
      headWithinRange: false,
    });
    expect(headOut.point).toBeNull();
    expect(headOut.rejectedReason).toBe('head_out_of_range');
    expect(filter.getLastFilteredPoint()).toEqual({ x: 400, y: 400 });
  });

  it('classifies Good, Unstable, and Lost tracking quality with explicit heuristic label', () => {
    const good = assessTrackingQuality({
      faceDetected: true,
      landmarksValid: true,
      isBlink: false,
      headDeviation: {
        withinRange: true,
        centerOffsetNorm: 0,
        scaleRatio: 1,
        rollDeltaDeg: 0,
      },
      timeSinceLastValidMs: 0,
      recentValidRatio: 1,
      jitterPx: 4,
    });
    expect(good.level).toBe('Good');
    expect(good.heuristicLabel).toBe(HEURISTIC_QUALITY_LABEL);

    const unstable = assessTrackingQuality({
      faceDetected: true,
      landmarksValid: true,
      isBlink: false,
      headDeviation: {
        withinRange: false,
        reason: 'Head moved',
        centerOffsetNorm: 0.2,
        scaleRatio: 1,
        rollDeltaDeg: 0,
      },
      timeSinceLastValidMs: 0,
      recentValidRatio: 0.9,
      jitterPx: 8,
    });
    expect(unstable.level).toBe('Unstable');

    const lost = assessTrackingQuality({
      faceDetected: false,
      landmarksValid: false,
      isBlink: false,
      headDeviation: {
        withinRange: false,
        centerOffsetNorm: 0,
        scaleRatio: 1,
        rollDeltaDeg: 0,
      },
      timeSinceLastValidMs: 250,
      recentValidRatio: 0,
      jitterPx: 0,
    });
    expect(lost.level).toBe('Lost');
    expect(lost.heuristicScore).toBe(0);
  });
});

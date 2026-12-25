import type { HeadDeviationStatus } from '../vision/HeadPose';

export type TrackingQualityLevel = 'Good' | 'Unstable' | 'Lost';

export interface TrackingQualityInput {
  faceDetected: boolean;
  landmarksValid: boolean;
  isBlink: boolean;
  headDeviation: HeadDeviationStatus;
  timeSinceLastValidMs: number;
  recentValidRatio: number;
  jitterPx: number;
}

export interface TrackingQualityReport {
  level: TrackingQualityLevel;
  /**
   * Explicitly labeled heuristic indicator (0..100), NOT a statistically
   * calibrated probability.
   */
  heuristicScore: number;
  heuristicLabel: string;
  reasons: string[];
}

export const HEURISTIC_QUALITY_LABEL =
  'Heuristic signal indicator (not a calibrated probability)';

/**
 * Classifies live tracking state into Good, Unstable, or Lost and computes an
 * explicitly labeled heuristic quality indicator.
 */
export function assessTrackingQuality(
  input: TrackingQualityInput,
): TrackingQualityReport {
  const reasons: string[] = [];

  if (!input.faceDetected || !input.landmarksValid || input.timeSinceLastValidMs > 150) {
    if (!input.faceDetected) reasons.push('No face detected');
    else if (!input.landmarksValid) reasons.push('Invalid eye landmarks');
    if (input.timeSinceLastValidMs > 150) {
      reasons.push(`Tracking interrupted (${Math.round(input.timeSinceLastValidMs)} ms)`);
    }
    return {
      level: 'Lost',
      heuristicScore: 0,
      heuristicLabel: HEURISTIC_QUALITY_LABEL,
      reasons,
    };
  }

  let score = 100;

  if (!input.headDeviation.withinRange) {
    score -= 40;
    if (input.headDeviation.reason) reasons.push(input.headDeviation.reason);
  }

  if (input.isBlink) {
    score -= 20;
    reasons.push('Eye closure / blink');
  }

  if (input.recentValidRatio < 0.85) {
    const penalty = Math.round((0.85 - input.recentValidRatio) * 60);
    score -= penalty;
    reasons.push(`Drop rate ${Math.round((1 - input.recentValidRatio) * 100)}%`);
  }

  if (input.jitterPx > 28) {
    const jitterPenalty = Math.min(35, Math.round((input.jitterPx - 28) * 0.8));
    score -= jitterPenalty;
    reasons.push(`Elevated gaze jitter (${Math.round(input.jitterPx)} px)`);
  }

  const clamped = Math.max(5, Math.min(100, score));
  const level: TrackingQualityLevel =
    !input.headDeviation.withinRange || clamped < 65 ? 'Unstable' : 'Good';

  return {
    level,
    heuristicScore: clamped,
    heuristicLabel: HEURISTIC_QUALITY_LABEL,
    reasons,
  };
}

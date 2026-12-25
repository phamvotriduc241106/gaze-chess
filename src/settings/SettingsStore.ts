import {
  CALIBRATION_ACCEPTANCE_TARGETS,
  type CalibrationMetadata,
} from '../gaze/Calibration';
import { type SerializedGazeEstimator } from '../gaze/GazeEstimator';
import {
  DEFAULT_INTERACTION_TIMINGS,
  type InteractionTimings,
} from '../interaction/SelectionStateMachine';
import {
  DEFAULT_BLINK_THRESHOLDS,
  type BlinkThresholds,
} from '../vision/BlinkDetector';
import type { VisionDelegate } from '../workers/vision.worker';

export type ThemeMode = 'dark' | 'light';

export interface AppSettings {
  theme: ThemeMode;
  mirroredPreview: boolean;
  showCameraPreview: boolean;
  showLandmarksOverlay: boolean;
  visionDelegate: VisionDelegate;
  visionTargetFps: number;
  timings: InteractionTimings;
  blinkThresholds: BlinkThresholds;
  fastTwoStageMode: boolean;
  longBlinkConfirmEnabled: boolean;
  precisionAssistanceMode: boolean;
  /** Default false per Section 16: calibration stays in memory unless explicitly permitted. */
  persistCalibrationConsent: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'dark',
  mirroredPreview: true,
  showCameraPreview: true,
  showLandmarksOverlay: true,
  visionDelegate: 'CPU',
  visionTargetFps: 20,
  timings: { ...DEFAULT_INTERACTION_TIMINGS },
  blinkThresholds: { ...DEFAULT_BLINK_THRESHOLDS },
  fastTwoStageMode: false,
  longBlinkConfirmEnabled: false,
  precisionAssistanceMode: false,
  persistCalibrationConsent: false,
};

export interface PersistedCalibrationBundle {
  version: 1;
  estimator: SerializedGazeEstimator;
  metadata: CalibrationMetadata;
}

const CALIBRATION_STORAGE_KEY = 'gazechess.calibration.v1';

export function saveCalibrationBundle(
  bundle: PersistedCalibrationBundle,
  explicitConsent: boolean,
): boolean {
  if (!explicitConsent) return false;
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(bundle));
    return true;
  } catch {
    return false;
  }
}

export function loadCalibrationBundle(): PersistedCalibrationBundle | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedCalibrationBundle;
    if (
      parsed?.version !== 1 ||
      !parsed.estimator ||
      !parsed.metadata ||
      typeof parsed.metadata.validation?.classificationRate !== 'number'
    ) {
      return null;
    }
    // Sanity check thresholds
    if (
      parsed.metadata.validation.classificationRate <
      CALIBRATION_ACCEPTANCE_TARGETS.minClassificationRate
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function eraseCalibrationBundle(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(CALIBRATION_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

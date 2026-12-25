import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { BoardOrientation, BoardRect } from '../chess/GameState';
import type {
  ActiveTargetVisual,
  CalibrationUiPhase,
} from '../components/CalibrationOverlay';
import {
  buildCalibrationTrainingSet,
  CALIBRATION_TIMING,
  evaluateCalibrationValidation,
  generateCalibrationSchedule,
  generateValidationTargets,
  shouldInvalidateCalibration,
  type CalibrationMetadata,
  type CalibrationPoint,
  type ValidationMetrics,
  type ValidationObservation,
  type ValidationTarget,
} from '../gaze/Calibration';
import { GazeEstimator, type WorkspaceRect } from '../gaze/GazeEstimator';
import {
  eraseCalibrationBundle,
  loadCalibrationBundle,
  saveCalibrationBundle,
} from '../settings/SettingsStore';
import type { GazeFeatureVector } from '../vision/FeatureExtractor';
import {
  checkHeadDeviation,
  type HeadPoseEstimate,
  type HeadRangeBaseline,
} from '../vision/HeadPose';

interface CalibrationSession {
  mode: 'train' | 'validation';
  workspaceRect: WorkspaceRect;
  boardRect: BoardRect;
  cameraDeviceIdAtStart: string | null;
  orientationAtStart: BoardOrientation;
  trainSchedule: CalibrationPoint[];
  trainCollected: {
    point: CalibrationPoint;
    samples: GazeFeatureVector[];
    poses: HeadPoseEstimate[];
  }[];
  validationTargets: ValidationTarget[];
  validationCollected: ValidationObservation[];
  pendingEstimator: GazeEstimator | null;
  pendingHeadBaseline: HeadRangeBaseline | null;
  currentIndex: number;
  targetStartedAtMs: number;
  targetRetries: number;
  currentSamples: GazeFeatureVector[];
  currentPoses: HeadPoseEstimate[];
}

function rectFromElement(el: HTMLElement | null): BoardRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function hasSessionGeometryChanged(
  expected: WorkspaceRect,
  actual: WorkspaceRect | null,
): boolean {
  if (!actual) return true;
  const widthRatio = expected.width > 0 ? Math.abs(expected.width - actual.width) / expected.width : 1;
  const heightRatio = expected.height > 0 ? Math.abs(expected.height - actual.height) / expected.height : 1;
  return (
    widthRatio > 0.05 ||
    heightRatio > 0.05 ||
    Math.abs(expected.left - actual.left) > 24 ||
    Math.abs(expected.top - actual.top) > 24
  );
}

interface UseCalibrationControllerOptions {
  /** Visible board-and-controls area used for both calibration targets and live prediction */
  calibrationAreaRef: RefObject<HTMLDivElement | null>;
  boardRef: RefObject<HTMLDivElement | null>;
  orientation: BoardOrientation;
  cameraActive: boolean;
  cameraDeviceId: string | null;
  cameraDeviceIdRef: RefObject<string | null>;
  persistCalibrationConsent: boolean;
  onDisableGaze: () => void;
}

/**
 * Manages the 16-point 2-pass gaze calibration workflow, 16-square validation
 * pass, isolated pending estimator training, mid-session abort guards, and
 * previous-calibration retention on cancel.
 */
export function useCalibrationController({
  calibrationAreaRef,
  boardRef,
  orientation,
  cameraActive,
  cameraDeviceId,
  cameraDeviceIdRef,
  persistCalibrationConsent,
  onDisableGaze,
}: UseCalibrationControllerOptions) {
  const estimatorRef = useRef(new GazeEstimator());
  const calibrationMetaRef = useRef<CalibrationMetadata | null>(null);
  const calibrationSessionRef = useRef<CalibrationSession | null>(null);

  const [initialSavedCal] = useState(() => loadCalibrationBundle());
  const [calibrated, setCalibrated] = useState(() => Boolean(initialSavedCal));
  const [directGazeAllowed, setDirectGazeAllowed] = useState(
    () => Boolean(initialSavedCal?.metadata.validation.passed),
  );
  const [hasSavedCalibration, setHasSavedCalibration] = useState(
    () => Boolean(initialSavedCal),
  );
  const [validationMetrics, setValidationMetrics] = useState<ValidationMetrics | null>(
    () => initialSavedCal?.metadata.validation ?? null,
  );
  const [calibrationUiPhase, setCalibrationUiPhase] =
    useState<CalibrationUiPhase>('idle');
  const [activeCalTarget, setActiveCalTarget] = useState<ActiveTargetVisual | null>(
    null,
  );
  const [calibrationError, setCalibrationError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialSavedCal) return;
    try {
      estimatorRef.current = GazeEstimator.fromJSON(initialSavedCal.estimator);
      calibrationMetaRef.current = initialSavedCal.metadata;
    } catch {
      eraseCalibrationBundle();
    }
  }, [initialSavedCal]);

  const validatePreviousCalibrationAgainstCurrent = useCallback(() => {
    if (!estimatorRef.current.isCalibrated() || !calibrationMetaRef.current) {
      return false;
    }
    const wsRect = rectFromElement(calibrationAreaRef.current);
    if (!wsRect) return false;
    const inv = shouldInvalidateCalibration(
      calibrationMetaRef.current,
      cameraDeviceIdRef.current,
      wsRect,
    );
    return !inv.invalidate;
  }, [calibrationAreaRef, cameraDeviceIdRef]);

  const clearCommittedCalibration = useCallback(
    (reason?: string) => {
      estimatorRef.current.reset();
      calibrationMetaRef.current = null;
      setCalibrated(false);
      setDirectGazeAllowed(false);
      setValidationMetrics(null);
      onDisableGaze();
      if (reason) setCalibrationError(reason);
    },
    [onDisableGaze],
  );

  const abortActiveSession = useCallback(
    (reason: string, toPhase: CalibrationUiPhase = 'instructions') => {
      calibrationSessionRef.current = null;
      setActiveCalTarget(null);
      setCalibrationError(reason);
      setCalibrationUiPhase(toPhase);

      if (!validatePreviousCalibrationAgainstCurrent()) {
        clearCommittedCalibration();
      }
    },
    [clearCommittedCalibration, validatePreviousCalibrationAgainstCurrent],
  );

  // Abort mid-session cleanly if camera stops/switches, board flips, or geometry changes
  useEffect(() => {
    const checkMidSession = () => {
      const session = calibrationSessionRef.current;
      if (!session) return;

      if (!cameraActive) {
        abortActiveSession('Camera stopped or disconnected during calibration.');
        return;
      }
      if (cameraDeviceId !== session.cameraDeviceIdAtStart) {
        abortActiveSession('Camera device changed during calibration.');
        return;
      }
      if (orientation !== session.orientationAtStart) {
        abortActiveSession('Board orientation changed during calibration.');
        return;
      }
      const currentArea = rectFromElement(calibrationAreaRef.current);
      if (hasSessionGeometryChanged(session.workspaceRect, currentArea)) {
        abortActiveSession('Workspace geometry changed during calibration.');
      }
    };

    checkMidSession();
    window.addEventListener('resize', checkMidSession);
    return () => window.removeEventListener('resize', checkMidSession);
  }, [
    abortActiveSession,
    calibrationAreaRef,
    cameraActive,
    cameraDeviceId,
    orientation,
  ]);

  const openInstructions = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
    setCalibrationError(null);
    setCalibrationUiPhase('instructions');
  }, []);

  const cancelCalibration = useCallback(() => {
    calibrationSessionRef.current = null;
    setActiveCalTarget(null);
    setCalibrationUiPhase('idle');

    // Retain previous calibration ONLY if it still matches current camera & layout
    if (!validatePreviousCalibrationAgainstCurrent()) {
      clearCommittedCalibration();
    }
  }, [clearCommittedCalibration, validatePreviousCalibrationAgainstCurrent]);

  const startCollection = useCallback(() => {
    if (!cameraActive) {
      setCalibrationError('Start the webcam before calibrating.');
      return;
    }
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
    const workspaceRect = rectFromElement(calibrationAreaRef.current);
    const boardRect = rectFromElement(boardRef.current);
    if (!workspaceRect || !boardRect) {
      setCalibrationError('Board workspace geometry unavailable.');
      return;
    }

    setCalibrationError(null);
    const trainSchedule = generateCalibrationSchedule();
    const first = trainSchedule[0]!;
    calibrationSessionRef.current = {
      mode: 'train',
      workspaceRect,
      boardRect,
      cameraDeviceIdAtStart: cameraDeviceIdRef.current,
      orientationAtStart: orientation,
      trainSchedule,
      trainCollected: [],
      validationTargets: [],
      validationCollected: [],
      pendingEstimator: null,
      pendingHeadBaseline: null,
      currentIndex: 0,
      targetStartedAtMs: performance.now(),
      targetRetries: 0,
      currentSamples: [],
      currentPoses: [],
    };
    setCalibrationUiPhase('collecting_train');
    setActiveCalTarget({
      label: `(${first.normX.toFixed(2)}, ${first.normY.toFixed(2)})`,
      xPx: workspaceRect.left + first.normX * workspaceRect.width,
      yPx: workspaceRect.top + first.normY * workspaceRect.height,
      stage: 'stabilizing',
      progress: 0,
      validSamplesCount: 0,
      requiredSamples: CALIBRATION_TIMING.minValidSamples,
      stepIndex: 0,
      totalSteps: trainSchedule.length,
      passNumber: first.pass,
    });
  }, [boardRef, calibrationAreaRef, cameraActive, cameraDeviceIdRef, orientation]);

  const isSessionActive = useCallback(
    () => calibrationSessionRef.current !== null,
    [],
  );

  const advanceStep = useCallback(
    (
      nowMs: number,
      features: GazeFeatureVector | null,
      headPose: HeadPoseEstimate | null,
      isBlink: boolean,
      trackingValid: boolean,
    ) => {
      const session = calibrationSessionRef.current;
      if (!session) return;

      // Guard against geometry or camera drift on every incoming vision frame
      const currentArea = rectFromElement(calibrationAreaRef.current);
      if (
        !cameraActive ||
        cameraDeviceIdRef.current !== session.cameraDeviceIdAtStart ||
        orientation !== session.orientationAtStart ||
        hasSessionGeometryChanged(session.workspaceRect, currentArea)
      ) {
        abortActiveSession('Camera or workspace geometry changed during calibration.');
        return;
      }

      const elapsed = nowMs - session.targetStartedAtMs;
      const stabMs = CALIBRATION_TIMING.stabilizationMs;
      const collMs = CALIBRATION_TIMING.collectionMs;

      if (elapsed >= stabMs && elapsed < stabMs + collMs) {
        if (trackingValid && !isBlink && features && headPose) {
          session.currentSamples.push(features);
          session.currentPoses.push(headPose);
        }
      }

      if (session.mode === 'train') {
        const pt = session.trainSchedule[session.currentIndex]!;
        if (elapsed < stabMs + collMs) {
          setActiveCalTarget({
            label: `(${pt.normX.toFixed(2)}, ${pt.normY.toFixed(2)})`,
            xPx: session.workspaceRect.left + pt.normX * session.workspaceRect.width,
            yPx: session.workspaceRect.top + pt.normY * session.workspaceRect.height,
            stage: elapsed < stabMs ? 'stabilizing' : 'collecting',
            progress:
              elapsed < stabMs
                ? elapsed / stabMs
                : Math.min(1, (elapsed - stabMs) / collMs),
            validSamplesCount: session.currentSamples.length,
            requiredSamples: CALIBRATION_TIMING.minValidSamples,
            stepIndex: session.currentIndex,
            totalSteps: session.trainSchedule.length,
            passNumber: pt.pass,
          });
          return;
        }

        if (session.currentSamples.length < CALIBRATION_TIMING.minValidSamples) {
          if (session.targetRetries < 2) {
            session.targetRetries += 1;
            session.currentSamples = [];
            session.currentPoses = [];
            session.targetStartedAtMs = nowMs;
            setActiveCalTarget({
              label: `(${pt.normX.toFixed(2)}, ${pt.normY.toFixed(2)}) retry ${session.targetRetries}`,
              xPx: session.workspaceRect.left + pt.normX * session.workspaceRect.width,
              yPx: session.workspaceRect.top + pt.normY * session.workspaceRect.height,
              stage: 'stabilizing',
              progress: 0,
              validSamplesCount: 0,
              requiredSamples: CALIBRATION_TIMING.minValidSamples,
              stepIndex: session.currentIndex,
              totalSteps: session.trainSchedule.length,
              passNumber: pt.pass,
            });
            return;
          }

          abortActiveSession(
            `Target ${session.currentIndex + 1} collected ${session.currentSamples.length}/${CALIBRATION_TIMING.minValidSamples} valid samples after retries. Check lighting and retry.`,
          );
          return;
        }

        session.trainCollected.push({
          point: pt,
          samples: [...session.currentSamples],
          poses: [...session.currentPoses],
        });
        session.currentIndex++;
        session.targetRetries = 0;
        session.currentSamples = [];
        session.currentPoses = [];
        session.targetStartedAtMs = nowMs;

        if (session.currentIndex < session.trainSchedule.length) {
          const nextPt = session.trainSchedule[session.currentIndex]!;
          setActiveCalTarget({
            label: `(${nextPt.normX.toFixed(2)}, ${nextPt.normY.toFixed(2)})`,
            xPx: session.workspaceRect.left + nextPt.normX * session.workspaceRect.width,
            yPx: session.workspaceRect.top + nextPt.normY * session.workspaceRect.height,
            stage: 'stabilizing',
            progress: 0,
            validSamplesCount: 0,
            requiredSamples: CALIBRATION_TIMING.minValidSamples,
            stepIndex: session.currentIndex,
            totalSteps: session.trainSchedule.length,
            passNumber: nextPt.pass,
          });
          return;
        }

        try {
          // Keep the new estimator strictly inside the calibration session until validation completes
          const { trainingSamples, headBaseline } = buildCalibrationTrainingSet(
            session.trainCollected,
          );
          const pendingEstimator = new GazeEstimator();
          pendingEstimator.train(trainingSamples);
          session.pendingEstimator = pendingEstimator;
          session.pendingHeadBaseline = headBaseline;

          const valTargets = generateValidationTargets(
            session.boardRect,
            session.workspaceRect,
            orientation,
          );
          session.mode = 'validation';
          session.validationTargets = valTargets;
          session.validationCollected = [];
          session.currentIndex = 0;
          session.targetRetries = 0;
          session.targetStartedAtMs = nowMs;
          session.currentSamples = [];
          session.currentPoses = [];

          setCalibrationUiPhase('collecting_validation');
          const firstVal = valTargets[0]!;
          setActiveCalTarget({
            label: firstVal.square,
            xPx: firstVal.targetX,
            yPx: firstVal.targetY,
            stage: 'stabilizing',
            progress: 0,
            validSamplesCount: 0,
            requiredSamples: CALIBRATION_TIMING.minValidSamples,
            stepIndex: 0,
            totalSteps: valTargets.length,
          });
        } catch (err) {
          abortActiveSession(
            err instanceof Error ? err.message : 'Calibration training failed.',
          );
        }
        return;
      }

      // Validation mode
      const valTarget = session.validationTargets[session.currentIndex]!;
      if (elapsed < stabMs + collMs) {
        setActiveCalTarget({
          label: valTarget.square,
          xPx: valTarget.targetX,
          yPx: valTarget.targetY,
          stage: elapsed < stabMs ? 'stabilizing' : 'collecting',
          progress:
            elapsed < stabMs
              ? elapsed / stabMs
              : Math.min(1, (elapsed - stabMs) / collMs),
          validSamplesCount: session.currentSamples.length,
          requiredSamples: CALIBRATION_TIMING.minValidSamples,
          stepIndex: session.currentIndex,
          totalSteps: session.validationTargets.length,
        });
        return;
      }

      if (session.currentSamples.length < 5 && session.targetRetries < 2) {
        session.targetRetries += 1;
        session.currentSamples = [];
        session.currentPoses = [];
        session.targetStartedAtMs = nowMs;
        setActiveCalTarget({
          label: `${valTarget.square} retry ${session.targetRetries}`,
          xPx: valTarget.targetX,
          yPx: valTarget.targetY,
          stage: 'stabilizing',
          progress: 0,
          validSamplesCount: 0,
          requiredSamples: CALIBRATION_TIMING.minValidSamples,
          stepIndex: session.currentIndex,
          totalSteps: session.validationTargets.length,
        });
        return;
      }

      session.validationCollected.push({
        target: valTarget,
        samples: [...session.currentSamples],
      });
      session.currentIndex++;
      session.targetRetries = 0;
      session.currentSamples = [];
      session.currentPoses = [];
      session.targetStartedAtMs = nowMs;

      if (session.currentIndex < session.validationTargets.length) {
        const nextVal = session.validationTargets[session.currentIndex]!;
        setActiveCalTarget({
          label: nextVal.square,
          xPx: nextVal.targetX,
          yPx: nextVal.targetY,
          stage: 'stabilizing',
          progress: 0,
          validSamplesCount: 0,
          requiredSamples: CALIBRATION_TIMING.minValidSamples,
          stepIndex: session.currentIndex,
          totalSteps: session.validationTargets.length,
        });
        return;
      }

      const pendingEstimator = session.pendingEstimator;
      if (!pendingEstimator) {
        abortActiveSession('Calibration session lost pending estimator.');
        return;
      }

      const metrics = evaluateCalibrationValidation(
        pendingEstimator,
        session.validationCollected,
        session.boardRect,
        session.workspaceRect,
        orientation,
      );

      // Commit the estimator only after validation completes
      estimatorRef.current = pendingEstimator;
      const meta: CalibrationMetadata = {
        calibratedAtIso: new Date().toISOString(),
        cameraDeviceId: session.cameraDeviceIdAtStart,
        workspaceRect: session.workspaceRect,
        boardRect: session.boardRect,
        headBaseline: session.pendingHeadBaseline,
        validation: metrics,
      };
      calibrationMetaRef.current = meta;

      calibrationSessionRef.current = null;
      setActiveCalTarget(null);
      setCalibrated(true);
      setValidationMetrics(metrics);
      setDirectGazeAllowed(metrics.passed);

      if (metrics.passed) {
        if (persistCalibrationConsent) {
          const saved = saveCalibrationBundle(
            {
              version: 1,
              estimator: pendingEstimator.toJSON(),
              metadata: meta,
            },
            true,
          );
          setHasSavedCalibration(saved);
        }
        setCalibrationUiPhase('result_passed');
      } else {
        // Failed validation must never enable direct gaze
        onDisableGaze();
        setCalibrationUiPhase('result_failed');
      }
    },
    [
      abortActiveSession,
      calibrationAreaRef,
      cameraActive,
      cameraDeviceIdRef,
      onDisableGaze,
      orientation,
      persistCalibrationConsent,
    ],
  );

  const checkInvalidationAndPredict = useCallback(
    (features: GazeFeatureVector | null, headPose: HeadPoseEstimate | null) => {
      const wsRect = rectFromElement(calibrationAreaRef.current);
      if (calibrated && calibrationMetaRef.current && wsRect) {
        const inv = shouldInvalidateCalibration(
          calibrationMetaRef.current,
          cameraDeviceIdRef.current,
          wsRect,
        );
        if (inv.invalidate) {
          clearCommittedCalibration(inv.reason ?? 'Calibration invalidated.');
        }
      }

      const headCheck = headPose
        ? checkHeadDeviation(
            headPose,
            calibrationMetaRef.current?.headBaseline ?? null,
          )
        : {
            withinRange: false,
            reason: 'Head landmarks unavailable',
            centerOffsetNorm: 0,
            scaleRatio: 1,
            rollDeltaDeg: 0,
          };

      let rawX = Number.NaN;
      let rawY = Number.NaN;
      if (estimatorRef.current.isCalibrated() && features && wsRect) {
        const pred = estimatorRef.current.predictWorkspace(features, wsRect);
        if (pred) {
          rawX = pred.pixelX;
          rawY = pred.pixelY;
        }
      }

      return { rawX, rawY, headCheck };
    },
    [calibrated, calibrationAreaRef, cameraDeviceIdRef, clearCommittedCalibration],
  );

  const syncPersistenceConsent = useCallback((consent: boolean) => {
    if (!consent) {
      eraseCalibrationBundle();
      setHasSavedCalibration(false);
    } else if (
      calibrationMetaRef.current &&
      calibrationMetaRef.current.validation.passed &&
      estimatorRef.current.isCalibrated()
    ) {
      const saved = saveCalibrationBundle(
        {
          version: 1,
          estimator: estimatorRef.current.toJSON(),
          metadata: calibrationMetaRef.current,
        },
        true,
      );
      setHasSavedCalibration(saved);
    }
  }, []);

  const eraseCalibration = useCallback(() => {
    eraseCalibrationBundle();
    setHasSavedCalibration(false);
    clearCommittedCalibration();
  }, [clearCommittedCalibration]);

  const markSyntheticCalibrated = useCallback((directAllowed: boolean) => {
    setCalibrated(true);
    setDirectGazeAllowed(directAllowed);
  }, []);

  return {
    calibrated,
    directGazeAllowed,
    hasSavedCalibration,
    validationMetrics,
    calibrationUiPhase,
    activeCalTarget,
    calibrationError,
    setCalibrationUiPhase,
    openInstructions,
    startCollection,
    cancelCalibration,
    isSessionActive,
    advanceStep,
    checkInvalidationAndPredict,
    syncPersistenceConsent,
    eraseCalibration,
    markSyntheticCalibrated,
  };
}

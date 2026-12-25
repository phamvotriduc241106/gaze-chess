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
import { checkHeadDeviation, type HeadPoseEstimate } from '../vision/HeadPose';

interface CalibrationSession {
  mode: 'train' | 'validation';
  workspaceRect: WorkspaceRect;
  boardRect: BoardRect;
  trainSchedule: CalibrationPoint[];
  trainCollected: {
    point: CalibrationPoint;
    samples: GazeFeatureVector[];
    poses: HeadPoseEstimate[];
  }[];
  validationTargets: ValidationTarget[];
  validationCollected: ValidationObservation[];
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

interface UseCalibrationControllerOptions {
  workspaceRef: RefObject<HTMLDivElement | null>;
  boardRef: RefObject<HTMLDivElement | null>;
  orientation: BoardOrientation;
  cameraDeviceIdRef: RefObject<string | null>;
  persistCalibrationConsent: boolean;
  onDisableGaze: () => void;
}

/**
 * Manages the 16-point 2-pass gaze calibration workflow, 16-square validation
 * pass, Ridge Regression model training, head-baseline checks, and opt-in
 * local persistence.
 */
export function useCalibrationController({
  workspaceRef,
  boardRef,
  orientation,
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

  const openInstructions = useCallback(() => {
    setCalibrationError(null);
    setCalibrationUiPhase('instructions');
  }, []);

  const cancelCalibration = useCallback(() => {
    calibrationSessionRef.current = null;
    setActiveCalTarget(null);
    setCalibrationUiPhase('idle');
  }, []);

  const startCollection = useCallback(() => {
    const workspaceRect = rectFromElement(workspaceRef.current);
    const boardRect = rectFromElement(boardRef.current);
    if (!workspaceRect || !boardRect) {
      setCalibrationError('Workspace geometry unavailable.');
      return;
    }

    setCalibrationError(null);
    const trainSchedule = generateCalibrationSchedule();
    const first = trainSchedule[0]!;
    calibrationSessionRef.current = {
      mode: 'train',
      workspaceRect,
      boardRect,
      trainSchedule,
      trainCollected: [],
      validationTargets: [],
      validationCollected: [],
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
  }, [boardRef, workspaceRef]);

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

          setCalibrationError(
            `Target ${session.currentIndex + 1} collected ${session.currentSamples.length}/${CALIBRATION_TIMING.minValidSamples} valid samples after retries. Check lighting and retry.`,
          );
          calibrationSessionRef.current = null;
          setCalibrationUiPhase('instructions');
          setActiveCalTarget(null);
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
          const { trainingSamples, headBaseline } = buildCalibrationTrainingSet(
            session.trainCollected,
          );
          const nextEstimator = new GazeEstimator();
          nextEstimator.train(trainingSamples);
          estimatorRef.current = nextEstimator;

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

          calibrationMetaRef.current = {
            calibratedAtIso: new Date().toISOString(),
            cameraDeviceId: cameraDeviceIdRef.current,
            workspaceRect: session.workspaceRect,
            boardRect: session.boardRect,
            headBaseline,
            validation: {
              totalTargets: 16,
              validPredictions: 0,
              meanAbsoluteErrorPx: Infinity,
              rmsePx: Infinity,
              medianErrorPx: Infinity,
              p90ErrorPx: Infinity,
              medianErrorSquareWidths: Infinity,
              p90ErrorSquareWidths: Infinity,
              classificationRate: 0,
              passed: false,
              failureReasons: ['Validation pending'],
              perTarget: [],
            },
          };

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
          setCalibrationError(
            err instanceof Error ? err.message : 'Calibration training failed.',
          );
          calibrationSessionRef.current = null;
          setCalibrationUiPhase('instructions');
          setActiveCalTarget(null);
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

      const metrics = evaluateCalibrationValidation(
        estimatorRef.current,
        session.validationCollected,
        session.boardRect,
        session.workspaceRect,
        orientation,
      );

      if (calibrationMetaRef.current) {
        calibrationMetaRef.current = {
          ...calibrationMetaRef.current,
          validation: metrics,
        };
      }

      calibrationSessionRef.current = null;
      setActiveCalTarget(null);
      setCalibrated(true);
      setValidationMetrics(metrics);
      setDirectGazeAllowed(metrics.passed);

      if (metrics.passed) {
        if (persistCalibrationConsent && calibrationMetaRef.current) {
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
        setCalibrationUiPhase('result_passed');
      } else {
        onDisableGaze();
        setCalibrationUiPhase('result_failed');
      }
    },
    [cameraDeviceIdRef, onDisableGaze, orientation, persistCalibrationConsent],
  );

  const checkInvalidationAndPredict = useCallback(
    (features: GazeFeatureVector | null, headPose: HeadPoseEstimate | null) => {
      const wsRect = rectFromElement(workspaceRef.current);
      if (calibrated && calibrationMetaRef.current && wsRect) {
        const inv = shouldInvalidateCalibration(
          calibrationMetaRef.current,
          cameraDeviceIdRef.current,
          wsRect,
        );
        if (inv.invalidate) {
          estimatorRef.current.reset();
          calibrationMetaRef.current = null;
          setCalibrated(false);
          setDirectGazeAllowed(false);
          onDisableGaze();
          setCalibrationError(inv.reason ?? 'Calibration invalidated.');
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
    [calibrated, cameraDeviceIdRef, onDisableGaze, workspaceRef],
  );

  const syncPersistenceConsent = useCallback((consent: boolean) => {
    if (!consent) {
      eraseCalibrationBundle();
      setHasSavedCalibration(false);
    } else if (
      calibrationMetaRef.current &&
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
    estimatorRef.current.reset();
    calibrationMetaRef.current = null;
    setHasSavedCalibration(false);
    setCalibrated(false);
    setDirectGazeAllowed(false);
    setValidationMetrics(null);
    onDisableGaze();
  }, [onDisableGaze]);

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

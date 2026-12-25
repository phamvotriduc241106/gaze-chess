import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CameraManager,
  classifyCameraError,
  type CameraDeviceInfo,
  type CameraErrorState,
  type CameraStreamInfo,
} from './camera/CameraManager';
import {
  getQuadrantSquares,
  mapScreenToEnlargedSquare,
  mapScreenToQuadrant,
  mapScreenToSquare,
} from './chess/BoardMapping';
import { ChessController } from './chess/ChessController';
import type {
  BoardOrientation,
  BoardRect,
  GameMode,
  GameSnapshot,
  PieceColor,
  PromotionPiece,
  QuadrantId,
  SquareName,
} from './chess/GameState';
import type { EngineSearchResult } from './chess/OpponentEngine';
import {
  CalibrationOverlay,
  type ActiveTargetVisual,
  type CalibrationUiPhase,
} from './components/CalibrationOverlay';
import { CameraPreview } from './components/CameraPreview';
import { Chessboard } from './components/Chessboard';
import { GazeCursor } from './components/GazeCursor';
import { MoveHistoryPanel } from './components/MoveHistoryPanel';
import { PromotionModal } from './components/PromotionModal';
import {
  getBrowserMemoryUsedMb,
  UiFpsTracker,
  type PerformanceSnapshot,
} from './diagnostics/PerformanceMonitor';
import { DiagnosticsPanel } from './diagnostics/DiagnosticsPanel';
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
} from './gaze/Calibration';
import { GazeEstimator, type WorkspaceRect } from './gaze/GazeEstimator';
import { SignalFilter } from './gaze/SignalFilter';
import {
  assessTrackingQuality,
  HEURISTIC_QUALITY_LABEL,
  type TrackingQualityReport,
} from './gaze/TrackingQuality';
import { hitTestGazeControls } from './interaction/GazeControls';
import {
  SelectionStateMachine,
  type SelectionSnapshot,
} from './interaction/SelectionStateMachine';
import { SettingsPanel } from './settings/SettingsPanel';
import {
  DEFAULT_APP_SETTINGS,
  eraseCalibrationBundle,
  loadCalibrationBundle,
  saveCalibrationBundle,
  type AppSettings,
} from './settings/SettingsStore';
import { BlinkDetector, extractBlinkScores } from './vision/BlinkDetector';
import { FaceTracker, type VisionFramePayload } from './vision/FaceTracker';
import { extractGazeFeatures, type GazeFeatureVector } from './vision/FeatureExtractor';
import {
  checkHeadDeviation,
  type HeadPoseEstimate,
} from './vision/HeadPose';
import type { NormalizedLandmarkLike } from './vision/IrisTracker';
import type { ChessWorkerRequest, ChessWorkerResponse } from './workers/chess.worker';
import type { VisionDelegate } from './workers/vision.worker';

interface PendingPromotionState {
  from: SquareName;
  to: SquareName;
  color: PieceColor;
}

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

export function App() {
  // Core mutable engines/controllers
  const chessRef = useRef(new ChessController());
  const cameraManagerRef = useRef(new CameraManager());
  const faceTrackerRef = useRef(new FaceTracker(DEFAULT_APP_SETTINGS.visionDelegate));
  const estimatorRef = useRef(new GazeEstimator());
  const signalFilterRef = useRef(new SignalFilter());
  const blinkDetectorRef = useRef(new BlinkDetector(DEFAULT_APP_SETTINGS.blinkThresholds));
  const fsmRef = useRef(new SelectionStateMachine());
  const uiFpsRef = useRef(new UiFpsTracker());
  const chessWorkerRef = useRef<Worker | null>(null);
  const chessRequestIdRef = useRef(1);

  // DOM refs
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  // Calibration & tracking mutable state
  const calibrationMetaRef = useRef<CalibrationMetadata | null>(null);
  const calibrationSessionRef = useRef<CalibrationSession | null>(null);
  const recentValidWindowRef = useRef<boolean[]>([]);
  const recentRawGazeRef = useRef<{ x: number; y: number }[]>([]);
  const lastValidTimestampRef = useRef<number>(0);

  // Load persisted calibration once (only exists if user previously gave explicit consent)
  const [initialSavedCal] = useState(() => loadCalibrationBundle());

  // React UI State
  const [settings, setSettings] = useState<AppSettings>(() => DEFAULT_APP_SETTINGS);
  const [gameSnapshot, setGameSnapshot] = useState<GameSnapshot>(() =>
    new ChessController().getSnapshot(),
  );
  const [gameMode, setGameMode] = useState<GameMode>('human_vs_human');
  const [humanColor, setHumanColor] = useState<PieceColor>('w');
  const [orientation, setOrientation] = useState<BoardOrientation>('white');
  const [engineThinking, setEngineThinking] = useState(false);
  const [manualSelectedSource, setManualSelectedSource] = useState<SquareName | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<PendingPromotionState | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  // Camera & Vision state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraInfo, setCameraInfo] = useState<CameraStreamInfo | null>(null);
  const [cameraError, setCameraError] = useState<CameraErrorState | null>(null);
  const [devices, setDevices] = useState<CameraDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [latestLandmarks, setLatestLandmarks] = useState<NormalizedLandmarkLike[] | null>(
    null,
  );
  const [tabPaused, setTabPaused] = useState(false);

  // Gaze & Selection UI State
  const [gazeEnabled, setGazeEnabled] = useState(false);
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
  const [activeCalTarget, setActiveCalTarget] = useState<ActiveTargetVisual | null>(null);
  const [calibrationError, setCalibrationError] = useState<string | null>(null);

  const [gazeCursor, setGazeCursor] = useState<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });
  const [hoveredSquare, setHoveredSquare] = useState<SquareName | null>(null);
  const [hoveredQuadrant, setHoveredQuadrant] = useState<QuadrantId | null>(null);
  const [hoveredControl, setHoveredControl] = useState<'confirm' | 'cancel' | null>(null);
  const [selectionSnapshot, setSelectionSnapshot] = useState<SelectionSnapshot>(() =>
    new SelectionStateMachine().getSnapshot(),
  );
  const [qualityReport, setQualityReport] = useState<TrackingQualityReport>({
    level: 'Lost',
    heuristicScore: 0,
    heuristicLabel: HEURISTIC_QUALITY_LABEL,
    reasons: ['Camera inactive'],
  });
  const [perfSnapshot, setPerfSnapshot] = useState<PerformanceSnapshot>({
    uiFps: 0,
    visionFps: 0,
    visionLastMs: 0,
    visionP95Ms: 0,
    droppedFrames: 0,
    processedFrames: 0,
    memoryUsedMb: null,
  });

  // Sync theme to document root
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  // Hydrate estimator ref from saved calibration without triggering setState in effect
  useEffect(() => {
    if (!initialSavedCal) return;
    try {
      estimatorRef.current = GazeEstimator.fromJSON(initialSavedCal.estimator);
      calibrationMetaRef.current = initialSavedCal.metadata;
    } catch {
      eraseCalibrationBundle();
    }
  }, [initialSavedCal]);

  // Keep FSM and BlinkDetector synced with settings
  useEffect(() => {
    fsmRef.current.updateOptions({
      timings: settings.timings,
      fastTwoStageMode: settings.fastTwoStageMode,
      longBlinkConfirmEnabled: settings.longBlinkConfirmEnabled,
      precisionAssistanceMode: settings.precisionAssistanceMode,
    });
  }, [
    settings.timings,
    settings.fastTwoStageMode,
    settings.longBlinkConfirmEnabled,
    settings.precisionAssistanceMode,
  ]);

  useEffect(() => {
    blinkDetectorRef.current.updateThresholds(settings.blinkThresholds);
  }, [settings.blinkThresholds]);

  useEffect(() => {
    faceTrackerRef.current.setTargetFps(settings.visionTargetFps);
  }, [settings.visionTargetFps]);

  // Pause move generation when browser tab becomes hidden or loses focus (Section 16)
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      const hiddenOrUnfocused = document.hidden || !document.hasFocus();
      setTabPaused(hiddenOrUnfocused);
      if (hiddenOrUnfocused) {
        fsmRef.current.step({
          timestampMs: performance.now(),
          trackingReliable: false,
          interruptionReset: true,
          paused: true,
          hoveredSquare: null,
          hoveredQuadrant: null,
          hoveredControl: null,
          blinkEvent: 'none',
          selectableSources: [],
          legalDestinations: [],
          selectableQuadrants: [],
        });
        setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('blur', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('blur', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, []);

  // Compute selectable sources & legal destinations purely from GameSnapshot
  const selectableSources = useMemo<SquareName[]>(() => {
    if (gameSnapshot.isGameOver || engineThinking) return [];
    if (gameMode === 'human_vs_engine' && gameSnapshot.turn !== humanColor) return [];
    return Object.keys(gameSnapshot.legalDestinationsBySquare) as SquareName[];
  }, [gameSnapshot, engineThinking, gameMode, humanColor]);

  const activeSourceSquare = selectionSnapshot.selectedSource ?? manualSelectedSource;

  const legalDestinations = useMemo<SquareName[]>(() => {
    if (!activeSourceSquare) return [];
    return gameSnapshot.legalDestinationsBySquare[activeSourceSquare] ?? [];
  }, [activeSourceSquare, gameSnapshot]);

  const selectableQuadrants = useMemo<QuadrantId[]>(() => {
    const targets =
      selectionSnapshot.selectedSource !== null ? legalDestinations : selectableSources;
    const targetSet = new Set(targets);
    const quads: QuadrantId[] = ['NW', 'NE', 'SW', 'SE'];
    return quads.filter((q) =>
      getQuadrantSquares(q, orientation).some((sq) => targetSet.has(sq)),
    );
  }, [selectionSnapshot.selectedSource, legalDestinations, selectableSources, orientation]);

  const requestEngineMoveIfNeeded = useCallback(
    (snap: GameSnapshot, mode: GameMode, hColor: PieceColor) => {
      if (mode !== 'human_vs_engine' || snap.isGameOver || snap.turn === hColor) {
        setEngineThinking(false);
        return;
      }
      if (typeof Worker === 'undefined') return;

      if (!chessWorkerRef.current) {
        chessWorkerRef.current = new Worker(
          new URL('./workers/chess.worker.ts', import.meta.url),
          { type: 'module' },
        );
      }

      const worker = chessWorkerRef.current;
      const reqId = chessRequestIdRef.current++;
      setEngineThinking(true);

      const onMessage = (event: MessageEvent<ChessWorkerResponse>) => {
        const msg = event.data;
        if (msg.id !== reqId) return;
        worker.removeEventListener('message', onMessage);
        setEngineThinking(false);

        if (msg.type === 'BEST_MOVE_RESULT' && msg.result) {
          const move: EngineSearchResult = msg.result;
          const res = chessRef.current.makeMove(move.from, move.to, move.promotion);
          if (res.ok) {
            setGameSnapshot(chessRef.current.getSnapshot());
          }
        } else if (msg.type === 'ERROR') {
          setMoveError(msg.error ?? 'Computer opponent error.');
        }
      };

      worker.addEventListener('message', onMessage);
      const req: ChessWorkerRequest = {
        id: reqId,
        type: 'FIND_BEST_MOVE',
        fen: snap.fen,
        config: { targetDepth: 3, timeBudgetMs: 500 },
      };
      worker.postMessage(req);
    },
    [],
  );

  // Execute a validated chess move and trigger computer opponent if applicable
  const executeValidatedMove = useCallback(
    (from: SquareName, to: SquareName, promotion?: PromotionPiece): boolean => {
      if (chessRef.current.needsPromotion(from, to) && !promotion) {
        setPendingPromotion({
          from,
          to,
          color: chessRef.current.getTurn(),
        });
        return false;
      }

      const result = chessRef.current.makeMove(from, to, promotion);
      if (!result.ok) {
        setMoveError(result.error ?? 'Illegal move rejected.');
        return false;
      }

      setMoveError(null);
      setManualSelectedSource(null);
      setPendingPromotion(null);
      const nextSnap = chessRef.current.getSnapshot();
      setGameSnapshot(nextSnap);
      requestEngineMoveIfNeeded(nextSnap, gameMode, humanColor);
      return true;
    },
    [gameMode, humanColor, requestEngineMoveIfNeeded],
  );

  // Dispose chess worker & camera on unmount / window close, and listen for device changes
  useEffect(() => {
    const cameraManager = cameraManagerRef.current;
    const faceTracker = faceTrackerRef.current;

    cameraManager.onDeviceChange(() => {
      void cameraManager.enumerateVideoDevices().then(setDevices).catch(() => undefined);
    });

    const handleBeforeUnload = () => {
      cameraManager.stop();
      faceTracker.dispose();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      cameraManager.onDeviceChange(null);
      cameraManager.stop();
      faceTracker.dispose();
      chessWorkerRef.current?.terminate();
      chessWorkerRef.current = null;
    };
  }, []);

  // Calibration helper: start collection
  const startCalibrationCollection = useCallback(() => {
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
  }, []);

  const advanceCalibrationStep = useCallback(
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

        // Target finished collecting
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

        // Training finished -> train Ridge Regression models and begin 16-square validation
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
            cameraDeviceId: cameraInfo?.deviceId ?? null,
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

      // All 16 validation targets collected -> evaluate acceptance targets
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
        if (settings.persistCalibrationConsent && calibrationMetaRef.current) {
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
        setGazeEnabled(false);
        setCalibrationUiPhase('result_failed');
      }
    },
    [cameraInfo, orientation, settings.persistCalibrationConsent],
  );

  // Core gaze-point processing step shared by live MediaPipe frames & synthetic test bridge
  const processPredictedWorkspacePoint = useCallback(
    (params: {
      rawX: number;
      rawY: number;
      timestampMs: number;
      faceDetected: boolean;
      landmarksValid: boolean;
      isBlink: boolean;
      blinkEvent: 'none' | 'ordinary_blink' | 'long_blink';
      headWithinRange: boolean;
      headReason?: string;
    }) => {
      const {
        rawX,
        rawY,
        timestampMs,
        faceDetected,
        landmarksValid,
        isBlink,
        blinkEvent,
        headWithinRange,
        headReason,
      } = params;

      const isTrackingValid = faceDetected && landmarksValid;
      recentValidWindowRef.current.push(isTrackingValid);
      if (recentValidWindowRef.current.length > 25) {
        recentValidWindowRef.current.shift();
      }
      const validRatio =
        recentValidWindowRef.current.filter(Boolean).length /
        Math.max(1, recentValidWindowRef.current.length);

      const filterOutcome = signalFilterRef.current.update({
        x: rawX,
        y: rawY,
        timestampMs,
        isTrackingValid,
        isBlink,
        headWithinRange,
      });

      if (filterOutcome.point) {
        lastValidTimestampRef.current = timestampMs;
        recentRawGazeRef.current.push({ x: rawX, y: rawY });
        if (recentRawGazeRef.current.length > 8) recentRawGazeRef.current.shift();
      }

      // Estimate recent jitter in px
      let jitterPx = 0;
      if (recentRawGazeRef.current.length >= 2) {
        let sumDist = 0;
        for (let i = 1; i < recentRawGazeRef.current.length; i++) {
          const prev = recentRawGazeRef.current[i - 1]!;
          const curr = recentRawGazeRef.current[i]!;
          sumDist += Math.hypot(curr.x - prev.x, curr.y - prev.y);
        }
        jitterPx = sumDist / (recentRawGazeRef.current.length - 1);
      }

      const timeSinceLastValidMs =
        lastValidTimestampRef.current > 0
          ? Math.max(0, timestampMs - lastValidTimestampRef.current)
          : 9999;

      const qReport = assessTrackingQuality({
        faceDetected,
        landmarksValid,
        isBlink,
        headDeviation: {
          withinRange: headWithinRange,
          reason: headReason,
          centerOffsetNorm: 0,
          scaleRatio: 1,
          rollDeltaDeg: 0,
        },
        timeSinceLastValidMs: filterOutcome.point ? 0 : timeSinceLastValidMs,
        recentValidRatio: validRatio,
        jitterPx,
      });
      setQualityReport(qReport);

      const filtered = filterOutcome.point;
      if (filtered) {
        setGazeCursor({ x: filtered.x, y: filtered.y });
      } else if (qReport.level === 'Lost') {
        setGazeCursor({ x: null, y: null });
      }

      // Only drive chess move FSM when gaze control is active and permitted
      const canDriveGazeSelection =
        gazeEnabled &&
        (directGazeAllowed || settings.precisionAssistanceMode) &&
        calibrationUiPhase === 'idle';

      const boardRect = rectFromElement(boardRef.current);
      const confirmRect = rectFromElement(confirmBtnRef.current);
      const cancelRect = rectFromElement(cancelBtnRef.current);

      let sq: SquareName | null = null;
      let quad: QuadrantId | null = null;
      let ctrl: 'confirm' | 'cancel' | null = null;

      if (filtered && canDriveGazeSelection) {
        ctrl = hitTestGazeControls(filtered.x, filtered.y, {
          confirmRect,
          cancelRect,
        });

        if (!ctrl && boardRect) {
          const fsmSnap = fsmRef.current.getSnapshot(timestampMs);
          if (settings.precisionAssistanceMode) {
            if (fsmSnap.precisionStep === 'quadrant') {
              quad = mapScreenToQuadrant(filtered.x, filtered.y, boardRect);
            } else if (fsmSnap.activeQuadrant) {
              sq = mapScreenToEnlargedSquare(
                filtered.x,
                filtered.y,
                boardRect,
                fsmSnap.activeQuadrant,
                orientation,
              );
            }
          } else {
            sq = mapScreenToSquare(filtered.x, filtered.y, boardRect, orientation);
          }
        }
      }

      setHoveredSquare(sq);
      setHoveredQuadrant(quad);
      setHoveredControl(ctrl);

      const isPaused =
        tabPaused ||
        !canDriveGazeSelection ||
        gameSnapshot.isGameOver ||
        engineThinking ||
        pendingPromotion !== null ||
        (gameMode === 'human_vs_engine' && gameSnapshot.turn !== humanColor);

      const trackingReliable =
        filtered !== null && qReport.level !== 'Lost' && headWithinRange && !isBlink;

      const fsmOut = fsmRef.current.step({
        timestampMs,
        trackingReliable,
        interruptionReset: filterOutcome.interruptionExceeded,
        paused: isPaused,
        hoveredSquare: sq,
        hoveredQuadrant: quad,
        hoveredControl: ctrl,
        blinkEvent,
        selectableSources,
        legalDestinations,
        selectableQuadrants,
      });

      setSelectionSnapshot(fsmOut.snapshot);

      if (fsmOut.moveToExecute) {
        executeValidatedMove(fsmOut.moveToExecute.from, fsmOut.moveToExecute.to);
      }
    },
    [
      calibrationUiPhase,
      directGazeAllowed,
      engineThinking,
      executeValidatedMove,
      gameMode,
      gameSnapshot.isGameOver,
      gameSnapshot.turn,
      gazeEnabled,
      humanColor,
      legalDestinations,
      orientation,
      pendingPromotion,
      selectableQuadrants,
      selectableSources,
      settings.precisionAssistanceMode,
      tabPaused,
    ],
  );

  // Handle MediaPipe Worker frame results
  const handleVisionFrame = useCallback(
    (payload: VisionFramePayload) => {
      const lm = payload.landmarks;
      if (settings.showLandmarksOverlay) {
        setLatestLandmarks(lm);
      } else {
        setLatestLandmarks(null);
      }

      const extracted = lm
        ? extractGazeFeatures(
            lm,
            payload.frameWidth,
            payload.frameHeight,
            payload.transformationMatrix,
          )
        : null;

      const { leftBlinkScore, rightBlinkScore } = extractBlinkScores(
        payload.blendshapes ?? undefined,
      );

      const headCheck = extracted
        ? checkHeadDeviation(
            extracted.headPose,
            calibrationMetaRef.current?.headBaseline ?? null,
          )
        : {
            withinRange: false,
            reason: 'Head landmarks unavailable',
            centerOffsetNorm: 0,
            scaleRatio: 1,
            rollDeltaDeg: 0,
          };

      const blinkOut = blinkDetectorRef.current.update({
        timestampMs: payload.timestampMs,
        leftBlinkScore,
        rightBlinkScore,
        leftLidRatio: extracted?.eyes.left.lidOpenRatio ?? null,
        rightLidRatio: extracted?.eyes.right.lidOpenRatio ?? null,
        trackingReliable: Boolean(extracted && headCheck.withinRange),
      });

      // Check calibration geometry invalidation
      const wsRect = rectFromElement(workspaceRef.current);
      if (calibrated && calibrationMetaRef.current && wsRect) {
        const inv = shouldInvalidateCalibration(
          calibrationMetaRef.current,
          cameraInfo?.deviceId ?? null,
          wsRect,
        );
        if (inv.invalidate) {
          estimatorRef.current.reset();
          calibrationMetaRef.current = null;
          setCalibrated(false);
          setDirectGazeAllowed(false);
          setGazeEnabled(false);
          setCalibrationError(inv.reason ?? 'Calibration invalidated.');
        }
      }

      // If calibrating, feed samples directly to calibration session
      if (calibrationSessionRef.current) {
        advanceCalibrationStep(
          payload.timestampMs,
          extracted?.features ?? null,
          extracted?.headPose ?? null,
          blinkOut.isEyeClosed,
          Boolean(payload.faceDetected && extracted),
        );
        return;
      }

      // Predict gaze coordinates if estimator is calibrated
      let rawX = Number.NaN;
      let rawY = Number.NaN;
      if (estimatorRef.current.isCalibrated() && extracted && wsRect) {
        const pred = estimatorRef.current.predictWorkspace(extracted.features, wsRect);
        if (pred) {
          rawX = pred.pixelX;
          rawY = pred.pixelY;
        }
      }

      processPredictedWorkspacePoint({
        rawX,
        rawY,
        timestampMs: payload.timestampMs,
        faceDetected: payload.faceDetected,
        landmarksValid: Boolean(extracted),
        isBlink: blinkOut.isEyeClosed,
        blinkEvent: blinkOut.event,
        headWithinRange: headCheck.withinRange,
        headReason: headCheck.reason,
      });
    },
    [
      advanceCalibrationStep,
      calibrated,
      cameraInfo,
      processPredictedWorkspacePoint,
      settings.showLandmarksOverlay,
    ],
  );

  // Register frame callback on FaceTracker
  useEffect(() => {
    const tracker = faceTrackerRef.current;
    tracker.onFrame(handleVisionFrame);
    return () => {
      tracker.onFrame(null);
    };
  }, [handleVisionFrame]);

  // Animation loop: capture video frames + update diagnostics telemetry
  useEffect(() => {
    let rafId = 0;
    let lastTelemetryPushMs = 0;

    const tick = (nowMs: number) => {
      const uiFps = uiFpsRef.current.recordFrame(nowMs);

      if (cameraActive && videoRef.current) {
        void faceTrackerRef.current.submitVideoFrame(
          videoRef.current,
          nowMs,
          settings.showLandmarksOverlay,
        );
      }

      if (nowMs - lastTelemetryPushMs >= 250) {
        lastTelemetryPushMs = nowMs;
        const tel = faceTrackerRef.current.getTelemetry();
        setPerfSnapshot({
          uiFps,
          visionFps: tel.throughputFps,
          visionLastMs: tel.lastInferenceMs,
          visionP95Ms: tel.p95InferenceMs,
          droppedFrames: tel.droppedFrames,
          processedFrames: tel.processedFrames,
          memoryUsedMb: getBrowserMemoryUsedMb(),
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [cameraActive, settings.showLandmarksOverlay]);

  // Camera start / stop / device change handlers
  const handleStartCamera = useCallback(
    async (deviceIdOverride?: string) => {
      setCameraError(null);
      try {
        const targetId = deviceIdOverride !== undefined ? deviceIdOverride : selectedDeviceId;
        const info = await cameraManagerRef.current.start(targetId || undefined);

        if (videoRef.current) {
          videoRef.current.srcObject = info.stream;
          await videoRef.current.play().catch(() => undefined);
        }

        const enumerated = await cameraManagerRef.current.enumerateVideoDevices();
        setDevices(enumerated);
        if (info.deviceId) setSelectedDeviceId(info.deviceId);
        setCameraInfo(info);
        setCameraActive(true);

        cameraManagerRef.current.onDisconnect((reason) => {
          setCameraActive(false);
          setCameraInfo(null);
          setGazeEnabled(false);
          setCameraError({ code: 'disconnected', message: reason });
        });

        await faceTrackerRef.current.initialize(settings.visionDelegate);
      } catch (err) {
        cameraManagerRef.current.stop();
        setCameraActive(false);
        setCameraInfo(null);
        setCameraError(classifyCameraError(err));
      }
    },
    [selectedDeviceId, settings.visionDelegate],
  );

  const handleStopCamera = useCallback(() => {
    cameraManagerRef.current.stop();
    faceTrackerRef.current.dispose();
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setCameraInfo(null);
    setGazeEnabled(false);
    setLatestLandmarks(null);
    setGazeCursor({ x: null, y: null });
    setQualityReport({
      level: 'Lost',
      heuristicScore: 0,
      heuristicLabel: HEURISTIC_QUALITY_LABEL,
      reasons: ['Camera stopped'],
    });
  }, []);

  const handleSelectDevice = useCallback(
    (deviceId: string) => {
      setSelectedDeviceId(deviceId);
      if (cameraActive) {
        void handleStartCamera(deviceId);
      }
    },
    [cameraActive, handleStartCamera],
  );

  const handleChangeDelegate = useCallback(
    async (delegate: VisionDelegate) => {
      setSettings((prev) => ({ ...prev, visionDelegate: delegate }));
      if (cameraActive) {
        try {
          await faceTrackerRef.current.initialize(delegate);
        } catch (err) {
          setCameraError({
            code: 'unknown',
            message:
              err instanceof Error
                ? `Delegate switch failed: ${err.message}`
                : 'Failed to switch MediaPipe delegate.',
          });
        }
      }
    },
    [cameraActive],
  );

  // Manual square click / keyboard fallback
  const handleManualSquareClick = useCallback(
    (square: SquareName) => {
      if (gameSnapshot.isGameOver || engineThinking) return;
      if (gameMode === 'human_vs_engine' && gameSnapshot.turn !== humanColor) return;

      if (manualSelectedSource === square) {
        setManualSelectedSource(null);
        return;
      }

      if (manualSelectedSource && legalDestinations.includes(square)) {
        executeValidatedMove(manualSelectedSource, square);
        return;
      }

      if (selectableSources.includes(square)) {
        setManualSelectedSource(square);
      } else {
        setManualSelectedSource(null);
      }
    },
    [
      engineThinking,
      executeValidatedMove,
      gameMode,
      gameSnapshot.isGameOver,
      gameSnapshot.turn,
      humanColor,
      legalDestinations,
      manualSelectedSource,
      selectableSources,
    ],
  );

  // Manual confirm / cancel button clicks
  const handleConfirmClick = useCallback(() => {
    if (selectionSnapshot.pendingMove) {
      const { from, to } = selectionSnapshot.pendingMove;
      fsmRef.current.cancelSelection();
      setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
      executeValidatedMove(from, to);
    }
  }, [executeValidatedMove, selectionSnapshot.pendingMove]);

  const handleCancelClick = useCallback(() => {
    fsmRef.current.cancelSelection();
    setManualSelectedSource(null);
    setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
  }, []);

  // Deterministic synthetic gaze test bridge for automated E2E verification
  useEffect(() => {
    const api = {
      injectGazePoint: (
        x: number,
        y: number,
        timestampMs: number,
        opts?: {
          faceDetected?: boolean;
          landmarksValid?: boolean;
          isBlink?: boolean;
          blinkEvent?: 'none' | 'ordinary_blink' | 'long_blink';
          headWithinRange?: boolean;
        },
      ) => {
        processPredictedWorkspacePoint({
          rawX: x,
          rawY: y,
          timestampMs,
          faceDetected: opts?.faceDetected ?? true,
          landmarksValid: opts?.landmarksValid ?? true,
          isBlink: opts?.isBlink ?? false,
          blinkEvent: opts?.blinkEvent ?? 'none',
          headWithinRange: opts?.headWithinRange ?? true,
        });
      },
      enableSyntheticGazeMode: (opts?: { directAllowed?: boolean }) => {
        setCalibrated(true);
        setDirectGazeAllowed(opts?.directAllowed ?? true);
        setGazeEnabled(true);
      },
      getState: () => ({
        fen: chessRef.current.getFen(),
        selection: fsmRef.current.getSnapshot(performance.now()),
        quality: qualityReport,
        calibrated,
        directGazeAllowed,
        gazeEnabled,
        settings,
      }),
    };
    (window as unknown as { __GAZE_CHESS_TEST__?: typeof api }).__GAZE_CHESS_TEST__ = api;
    return () => {
      delete (window as unknown as { __GAZE_CHESS_TEST__?: typeof api }).__GAZE_CHESS_TEST__;
    };
  }, [
    calibrated,
    directGazeAllowed,
    gazeEnabled,
    processPredictedWorkspacePoint,
    qualityReport,
    settings,
  ]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      if (patch.precisionAssistanceMode === false && !directGazeAllowed) {
        setGazeEnabled(false);
      }
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        if (patch.persistCalibrationConsent === false) {
          eraseCalibrationBundle();
          setHasSavedCalibration(false);
        } else if (
          patch.persistCalibrationConsent === true &&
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
        return next;
      });
    },
    [directGazeAllowed],
  );

  const canCancelSelection =
    selectionSnapshot.selectedSource !== null ||
    selectionSnapshot.pendingMove !== null ||
    selectionSnapshot.activeQuadrant !== null ||
    manualSelectedSource !== null;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <h1>GazeChess</h1>
          <span className="version-chip mono">v1.0</span>
          <span className="privacy-chip">Local-Only · Zero Cloud</span>
        </div>

        <div className="top-actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => {
              setCalibrationError(null);
              setCalibrationUiPhase('instructions');
            }}
            disabled={!cameraActive}
            title={!cameraActive ? 'Start webcam first to run calibration' : 'Run 16-point calibration'}
            data-testid="open-calibration-btn"
          >
            Calibrate Gaze
          </button>

          <button
            type="button"
            className={`btn btn--sm ${gazeEnabled ? 'btn--primary' : 'btn--secondary'}`}
            disabled={!calibrated || (!directGazeAllowed && !settings.precisionAssistanceMode)}
            onClick={() => setGazeEnabled((v) => !v)}
            data-testid="toggle-gaze-control-btn"
          >
            {gazeEnabled ? 'Gaze Control: Active' : 'Gaze Control: Paused'}
          </button>
        </div>
      </header>

      {tabPaused && gazeEnabled && (
        <div className="alert alert--warning global-banner" role="status">
          Tab unfocused or hidden — gaze move generation is paused for safety.
        </div>
      )}

      {moveError && (
        <div className="alert alert--error global-banner" role="alert">
          {moveError}
        </div>
      )}

      <main className="main-workspace" ref={workspaceRef} data-testid="workspace">
        <aside className="side-column">
          <CameraPreview
            videoRef={videoRef}
            cameraActive={cameraActive}
            cameraInfo={cameraInfo}
            cameraError={cameraError}
            devices={devices}
            selectedDeviceId={selectedDeviceId}
            mirroredPreview={settings.mirroredPreview}
            showCameraPreview={settings.showCameraPreview}
            showLandmarksOverlay={settings.showLandmarksOverlay}
            latestLandmarks={latestLandmarks}
            onStartCamera={() => void handleStartCamera()}
            onStopCamera={handleStopCamera}
            onSelectDevice={handleSelectDevice}
            onTogglePreview={() =>
              handleUpdateSettings({ showCameraPreview: !settings.showCameraPreview })
            }
            onToggleLandmarks={() =>
              handleUpdateSettings({
                showLandmarksOverlay: !settings.showLandmarksOverlay,
              })
            }
            onToggleMirrored={() =>
              handleUpdateSettings({ mirroredPreview: !settings.mirroredPreview })
            }
          />

          <DiagnosticsPanel
            quality={qualityReport}
            perf={perfSnapshot}
            delegate={settings.visionDelegate}
            selection={selectionSnapshot}
            validation={validationMetrics}
            calibrated={calibrated}
            directGazeAllowed={directGazeAllowed}
            onChangeDelegate={(d) => void handleChangeDelegate(d)}
          />
        </aside>

        <section className="center-column" aria-label="Chessboard Workspace">
          <Chessboard
            boardRef={boardRef}
            snapshot={gameSnapshot}
            orientation={orientation}
            selection={selectionSnapshot}
            manualSelectedSource={manualSelectedSource}
            legalDestinations={legalDestinations}
            hoveredSquare={hoveredSquare}
            hoveredQuadrant={hoveredQuadrant}
            selectableQuadrants={selectableQuadrants}
            precisionAssistanceMode={settings.precisionAssistanceMode}
            onSquareClick={handleManualSquareClick}
            onQuadrantClick={(q) => {
              fsmRef.current.selectQuadrantManually(q);
              setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
            }}
            onResetQuadrant={() => {
              fsmRef.current.cancelSelection();
              setManualSelectedSource(null);
              setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
            }}
          />

          <div className="gaze-action-bar" data-testid="gaze-action-bar">
            <button
              ref={confirmBtnRef}
              type="button"
              disabled={!selectionSnapshot.pendingMove}
              onClick={handleConfirmClick}
              className={[
                'gaze-action-btn gaze-action-btn--confirm',
                hoveredControl === 'confirm' ? 'gaze-action-btn--hovered' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-testid="confirm-move-btn"
            >
              <span>
                {selectionSnapshot.pendingMove
                  ? `Confirm ${selectionSnapshot.pendingMove.from} → ${selectionSnapshot.pendingMove.to}`
                  : 'Confirm Move'}
              </span>
              {hoveredControl === 'confirm' &&
                selectionSnapshot.dwellTargetKind === 'confirm' && (
                  <span
                    className="action-dwell-bar"
                    style={{ transform: `scaleX(${selectionSnapshot.dwellProgress})` }}
                  />
                )}
            </button>

            <button
              ref={cancelBtnRef}
              type="button"
              disabled={!canCancelSelection}
              onClick={handleCancelClick}
              className={[
                'gaze-action-btn gaze-action-btn--cancel',
                hoveredControl === 'cancel' ? 'gaze-action-btn--hovered' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-testid="cancel-move-btn"
            >
              <span>Cancel Selection</span>
              {hoveredControl === 'cancel' &&
                selectionSnapshot.dwellTargetKind === 'cancel' && (
                  <span
                    className="action-dwell-bar"
                    style={{ transform: `scaleX(${selectionSnapshot.dwellProgress})` }}
                  />
                )}
            </button>
          </div>
        </section>

        <aside className="side-column">
          <MoveHistoryPanel
            snapshot={gameSnapshot}
            gameMode={gameMode}
            humanColor={humanColor}
            orientation={orientation}
            engineThinking={engineThinking}
            onModeChange={(mode) => {
              setGameMode(mode);
              setManualSelectedSource(null);
              fsmRef.current.reset();
              requestEngineMoveIfNeeded(gameSnapshot, mode, humanColor);
            }}
            onHumanColorChange={(color) => {
              setHumanColor(color);
              setOrientation(color === 'w' ? 'white' : 'black');
              requestEngineMoveIfNeeded(gameSnapshot, gameMode, color);
            }}
            onUndo={() => {
              if (
                gameMode === 'human_vs_engine' &&
                gameSnapshot.turn === humanColor &&
                gameSnapshot.history.length >= 2
              ) {
                chessRef.current.undo();
                chessRef.current.undo();
              } else {
                chessRef.current.undo();
              }
              setManualSelectedSource(null);
              fsmRef.current.reset();
              setGameSnapshot(chessRef.current.getSnapshot());
            }}
            onRestart={() => {
              chessRef.current.restart();
              setManualSelectedSource(null);
              setPendingPromotion(null);
              setMoveError(null);
              fsmRef.current.reset();
              const nextSnap = chessRef.current.getSnapshot();
              setGameSnapshot(nextSnap);
              requestEngineMoveIfNeeded(nextSnap, gameMode, humanColor);
            }}
            onFlipBoard={() =>
              setOrientation((o) => (o === 'white' ? 'black' : 'white'))
            }
            onImportFen={(fen) => {
              const res = chessRef.current.importFen(fen);
              if (res.ok) {
                setManualSelectedSource(null);
                fsmRef.current.reset();
                const nextSnap = chessRef.current.getSnapshot();
                setGameSnapshot(nextSnap);
                requestEngineMoveIfNeeded(nextSnap, gameMode, humanColor);
              }
              return res;
            }}
          />

          <SettingsPanel
            settings={settings}
            hasSavedCalibration={hasSavedCalibration}
            onUpdateSettings={handleUpdateSettings}
            onEraseCalibration={() => {
              eraseCalibrationBundle();
              estimatorRef.current.reset();
              calibrationMetaRef.current = null;
              setHasSavedCalibration(false);
              setCalibrated(false);
              setDirectGazeAllowed(false);
              setValidationMetrics(null);
              setGazeEnabled(false);
            }}
          />
        </aside>

        <GazeCursor
          x={gazeCursor.x}
          y={gazeCursor.y}
          visible={gazeEnabled && calibrationUiPhase === 'idle'}
          dwellProgress={selectionSnapshot.dwellProgress}
          qualityLevel={qualityReport.level}
        />

        <CalibrationOverlay
          phase={calibrationUiPhase}
          activeTarget={activeCalTarget}
          validationMetrics={validationMetrics}
          errorMessage={calibrationError}
          onStartCollection={startCalibrationCollection}
          onCancel={() => {
            calibrationSessionRef.current = null;
            setActiveCalTarget(null);
            setCalibrationUiPhase('idle');
          }}
          onAcceptAndPlay={() => {
            setCalibrationUiPhase('idle');
            setGazeEnabled(true);
          }}
          onUsePrecisionMode={() => {
            handleUpdateSettings({ precisionAssistanceMode: true });
            setCalibrationUiPhase('idle');
            setGazeEnabled(true);
          }}
        />

        {pendingPromotion && (
          <PromotionModal
            from={pendingPromotion.from}
            to={pendingPromotion.to}
            color={pendingPromotion.color}
            onSelect={(piece) => {
              executeValidatedMove(
                pendingPromotion.from,
                pendingPromotion.to,
                piece,
              );
            }}
            onCancel={() => setPendingPromotion(null)}
          />
        )}
      </main>
    </div>
  );
}

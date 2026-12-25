import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getQuadrantSquares,
  mapScreenToEnlargedSquare,
  mapScreenToQuadrant,
  mapScreenToSquare,
} from './chess/BoardMapping';
import type { BoardRect, QuadrantId, SquareName } from './chess/GameState';
import { CalibrationOverlay } from './components/CalibrationOverlay';
import { CameraPreview } from './components/CameraPreview';
import { Chessboard } from './components/Chessboard';
import { GazeCursor } from './components/GazeCursor';
import { MoveHistoryPanel } from './components/MoveHistoryPanel';
import {
  PromotionModal,
  type PromotionModalTarget,
} from './components/PromotionModal';
import { DiagnosticsPanel } from './diagnostics/DiagnosticsPanel';
import { SignalFilter } from './gaze/SignalFilter';
import {
  assessTrackingQuality,
  HEURISTIC_QUALITY_LABEL,
  type TrackingQualityReport,
} from './gaze/TrackingQuality';
import { useCalibrationController } from './hooks/useCalibrationController';
import { useCameraVision } from './hooks/useCameraVision';
import { useChessGame } from './hooks/useChessGame';
import { useWindowFocusPause } from './hooks/useWindowFocusPause';
import { DwellDetector } from './interaction/DwellDetector';
import { hitTestGazeControls, isPointInsideRect } from './interaction/GazeControls';
import {
  SelectionStateMachine,
  type SelectionSnapshot,
} from './interaction/SelectionStateMachine';
import { SettingsPanel } from './settings/SettingsPanel';
import { DEFAULT_APP_SETTINGS, type AppSettings } from './settings/SettingsStore';
import { BlinkDetector, extractBlinkScores } from './vision/BlinkDetector';
import type { VisionFramePayload } from './vision/FaceTracker';
import { extractGazeFeatures } from './vision/FeatureExtractor';
import type { VisionDelegate } from './workers/vision.worker';

const PROMOTION_TARGETS: readonly PromotionModalTarget[] = [
  'q',
  'r',
  'b',
  'n',
  'cancel',
];

function rectFromElement(el: HTMLElement | null): BoardRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/**
 * Top-level GazeChess workspace composition wiring webcam/MediaPipe vision,
 * personalized calibration, signal filtering, dwell selection, hands-free
 * pawn promotion, and chess UI.
 */
export function App() {
  const signalFilterRef = useRef(new SignalFilter());
  const blinkDetectorRef = useRef(
    new BlinkDetector(DEFAULT_APP_SETTINGS.blinkThresholds),
  );
  const fsmRef = useRef(new SelectionStateMachine());
  const promotionDwellRef = useRef(new DwellDetector());
  const recentValidWindowRef = useRef<boolean[]>([]);
  const recentRawGazeRef = useRef<{ x: number; y: number }[]>([]);
  const lastValidTimestampRef = useRef<number>(0);

  const calibrationAreaRef = useRef<HTMLDivElement | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const promotionBtnRefs = useRef<
    Record<PromotionModalTarget, HTMLButtonElement | null>
  >({
    q: null,
    r: null,
    b: null,
    n: null,
    cancel: null,
  });

  const visionFrameHandlerRef = useRef<(payload: VisionFramePayload) => void>(() => {});
  const cameraDeviceIdRef = useRef<string | null>(null);

  const [settings, setSettings] = useState<AppSettings>(() => DEFAULT_APP_SETTINGS);
  const [gazeEnabled, setGazeEnabled] = useState(false);
  const [gazeCursor, setGazeCursor] = useState<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });
  const [hoveredSquare, setHoveredSquare] = useState<SquareName | null>(null);
  const [hoveredQuadrant, setHoveredQuadrant] = useState<QuadrantId | null>(null);
  const [hoveredControl, setHoveredControl] = useState<'confirm' | 'cancel' | null>(
    null,
  );
  const [promotionHover, setPromotionHover] = useState<{
    target: PromotionModalTarget | null;
    progress: number;
  }>({ target: null, progress: 0 });
  const [selectionSnapshot, setSelectionSnapshot] = useState<SelectionSnapshot>(() =>
    new SelectionStateMachine().getSnapshot(),
  );
  const [qualityReport, setQualityReport] = useState<TrackingQualityReport>({
    level: 'Lost',
    heuristicScore: 0,
    heuristicLabel: HEURISTIC_QUALITY_LABEL,
    reasons: ['Camera inactive'],
  });

  const resetSelectionFsm = useCallback(() => {
    fsmRef.current.reset();
    promotionDwellRef.current.reset();
    setPromotionHover({ target: null, progress: 0 });
    setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
  }, []);

  const disableGaze = useCallback(() => {
    setGazeEnabled(false);
  }, []);

  const chess = useChessGame(resetSelectionFsm);

  const handleTabBlurPause = useCallback(() => {
    promotionDwellRef.current.reset();
    setPromotionHover({ target: null, progress: 0 });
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
  }, []);

  const tabPaused = useWindowFocusPause(handleTabBlurPause);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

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

  // Reset promotion dwell whenever the modal opens or closes
  useEffect(() => {
    promotionDwellRef.current.reset();
  }, [chess.pendingPromotion]);

  const handleCameraDisconnectOrStop = useCallback(() => {
    setGazeEnabled(false);
    setGazeCursor({ x: null, y: null });
    promotionDwellRef.current.reset();
    setPromotionHover({ target: null, progress: 0 });
    setQualityReport({
      level: 'Lost',
      heuristicScore: 0,
      heuristicLabel: HEURISTIC_QUALITY_LABEL,
      reasons: ['Camera stopped'],
    });
  }, []);

  const dispatchVisionFrame = useCallback((payload: VisionFramePayload) => {
    visionFrameHandlerRef.current(payload);
  }, []);

  const camera = useCameraVision({
    visionDelegate: settings.visionDelegate,
    visionTargetFps: settings.visionTargetFps,
    showLandmarksOverlay: settings.showLandmarksOverlay,
    onFrame: dispatchVisionFrame,
    onDisconnectGazeDisable: handleCameraDisconnectOrStop,
  });

  const activeCameraDeviceId = camera.cameraInfo?.deviceId ?? null;
  useEffect(() => {
    cameraDeviceIdRef.current = activeCameraDeviceId;
  }, [activeCameraDeviceId]);

  const activeSourceSquare =
    selectionSnapshot.selectedSource ?? chess.manualSelectedSource;

  const legalDestinations = useMemo<SquareName[]>(() => {
    if (!activeSourceSquare) return [];
    return chess.gameSnapshot.legalDestinationsBySquare[activeSourceSquare] ?? [];
  }, [activeSourceSquare, chess.gameSnapshot]);

  const selectableQuadrants = useMemo<QuadrantId[]>(() => {
    const targets =
      selectionSnapshot.selectedSource !== null
        ? legalDestinations
        : chess.selectableSources;
    const targetSet = new Set(targets);
    const quads: QuadrantId[] = ['NW', 'NE', 'SW', 'SE'];
    return quads.filter((q) =>
      getQuadrantSquares(q, chess.orientation).some((sq) => targetSet.has(sq)),
    );
  }, [
    selectionSnapshot.selectedSource,
    legalDestinations,
    chess.selectableSources,
    chess.orientation,
  ]);

  const calibration = useCalibrationController({
    calibrationAreaRef,
    boardRef,
    orientation: chess.orientation,
    cameraActive: camera.cameraActive,
    cameraDeviceId: activeCameraDeviceId,
    cameraDeviceIdRef,
    persistCalibrationConsent: settings.persistCalibrationConsent,
    onDisableGaze: disableGaze,
  });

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

      const canDriveGazeSelection =
        gazeEnabled &&
        (calibration.directGazeAllowed || settings.precisionAssistanceMode) &&
        calibration.calibrationUiPhase === 'idle';

      const trackingReliable =
        filtered !== null && qReport.level !== 'Lost' && headWithinRange && !isBlink;

      // Hands-free pawn promotion routing: when modal is open, route gaze ONLY to modal controls
      if (chess.pendingPromotion !== null) {
        setHoveredSquare(null);
        setHoveredQuadrant(null);
        setHoveredControl(null);

        let modalHit: PromotionModalTarget | null = null;
        if (filtered && canDriveGazeSelection && !tabPaused && trackingReliable) {
          for (const target of PROMOTION_TARGETS) {
            const rect = rectFromElement(promotionBtnRefs.current[target]);
            if (isPointInsideRect(filtered.x, filtered.y, rect)) {
              modalHit = target;
              break;
            }
          }
        }

        const dwellState = promotionDwellRef.current.update({
          targetId: modalHit ? `promote:${modalHit}` : null,
          thresholdMs: settings.timings.confirmMoveMs,
          timestampMs,
          trackingReliable:
            trackingReliable && canDriveGazeSelection && !tabPaused,
          interruptionReset: filterOutcome.interruptionExceeded,
        });

        setPromotionHover({
          target: modalHit,
          progress: dwellState.progress,
        });

        if (dwellState.justCompleted && modalHit) {
          promotionDwellRef.current.reset();
          setPromotionHover({ target: null, progress: 0 });
          if (modalHit === 'cancel') {
            chess.setPendingPromotion(null);
            fsmRef.current.cancelSelection();
            setSelectionSnapshot(fsmRef.current.getSnapshot(timestampMs));
          } else {
            const { from, to } = chess.pendingPromotion;
            chess.executeValidatedMove(from, to, modalHit);
            fsmRef.current.cancelSelection();
            setSelectionSnapshot(fsmRef.current.getSnapshot(timestampMs));
          }
        }
        return;
      }

      promotionDwellRef.current.reset();
      setPromotionHover({ target: null, progress: 0 });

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
                chess.orientation,
              );
            }
          } else {
            sq = mapScreenToSquare(filtered.x, filtered.y, boardRect, chess.orientation);
          }
        }
      }

      setHoveredSquare(sq);
      setHoveredQuadrant(quad);
      setHoveredControl(ctrl);

      const isPaused =
        tabPaused ||
        !canDriveGazeSelection ||
        chess.gameSnapshot.isGameOver ||
        chess.engineThinking ||
        (chess.gameMode === 'human_vs_engine' &&
          chess.gameSnapshot.turn !== chess.humanColor);

      const fsmOut = fsmRef.current.step({
        timestampMs,
        trackingReliable,
        interruptionReset: filterOutcome.interruptionExceeded,
        paused: isPaused,
        hoveredSquare: sq,
        hoveredQuadrant: quad,
        hoveredControl: ctrl,
        blinkEvent,
        selectableSources: chess.selectableSources,
        legalDestinations,
        selectableQuadrants,
      });

      setSelectionSnapshot(fsmOut.snapshot);

      if (fsmOut.moveToExecute) {
        chess.executeValidatedMove(fsmOut.moveToExecute.from, fsmOut.moveToExecute.to);
      }
    },
    [
      calibration.calibrationUiPhase,
      calibration.directGazeAllowed,
      chess,
      gazeEnabled,
      legalDestinations,
      selectableQuadrants,
      settings.precisionAssistanceMode,
      settings.timings.confirmMoveMs,
      tabPaused,
    ],
  );

  const handleVisionFrame = useCallback(
    (payload: VisionFramePayload) => {
      const lm = payload.landmarks;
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

      if (calibration.isSessionActive()) {
        calibration.advanceStep(
          payload.timestampMs,
          extracted?.features ?? null,
          extracted?.headPose ?? null,
          leftBlinkScore !== null &&
            rightBlinkScore !== null &&
            leftBlinkScore >= settings.blinkThresholds.closureScoreThreshold &&
            rightBlinkScore >= settings.blinkThresholds.closureScoreThreshold,
          Boolean(payload.faceDetected && extracted),
        );
        return;
      }

      const { rawX, rawY, headCheck } = calibration.checkInvalidationAndPredict(
        extracted?.features ?? null,
        extracted?.headPose ?? null,
      );

      const blinkOut = blinkDetectorRef.current.update({
        timestampMs: payload.timestampMs,
        leftBlinkScore,
        rightBlinkScore,
        leftLidRatio: extracted?.eyes.left.lidOpenRatio ?? null,
        rightLidRatio: extracted?.eyes.right.lidOpenRatio ?? null,
        trackingReliable: Boolean(extracted && headCheck.withinRange),
      });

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
      calibration,
      processPredictedWorkspacePoint,
      settings.blinkThresholds.closureScoreThreshold,
    ],
  );

  useEffect(() => {
    visionFrameHandlerRef.current = handleVisionFrame;
  }, [handleVisionFrame]);

  const handleChangeDelegate = useCallback(
    async (delegate: VisionDelegate) => {
      setSettings((prev) => ({ ...prev, visionDelegate: delegate }));
      await camera.changeDelegate(delegate);
    },
    [camera],
  );

  const handleConfirmClick = useCallback(() => {
    if (!selectionSnapshot.pendingMove) return;
    const { from, to } = selectionSnapshot.pendingMove;
    fsmRef.current.cancelSelection();
    setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
    chess.executeValidatedMove(from, to);
  }, [chess, selectionSnapshot.pendingMove]);

  const handleCancelClick = useCallback(() => {
    fsmRef.current.cancelSelection();
    chess.setManualSelectedSource(null);
    setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
  }, [chess]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      if (patch.precisionAssistanceMode === false && !calibration.directGazeAllowed) {
        setGazeEnabled(false);
      }
      if (typeof patch.persistCalibrationConsent === 'boolean') {
        calibration.syncPersistenceConsent(patch.persistCalibrationConsent);
      }
      setSettings((prev) => ({ ...prev, ...patch }));
    },
    [calibration],
  );

  // Expose deterministic E2E test bridge ONLY when explicitly built/served with VITE_E2E_TEST=true
  useEffect(() => {
    if (import.meta.env.VITE_E2E_TEST !== 'true') {
      return;
    }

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
      injectVisionFrame: (payload: VisionFramePayload) => {
        handleVisionFrame(payload);
      },
      enableSyntheticGazeMode: (opts?: { directAllowed?: boolean }) => {
        calibration.markSyntheticCalibrated(opts?.directAllowed ?? true);
        setGazeEnabled(true);
      },
      getState: () => ({
        fen: chess.getCurrentFen(),
        selection: fsmRef.current.getSnapshot(performance.now()),
        quality: qualityReport,
        calibrated: calibration.calibrated,
        directGazeAllowed: calibration.directGazeAllowed,
        gazeEnabled,
        perf: camera.perfSnapshot,
        settings,
      }),
    };
    (window as unknown as { __GAZE_CHESS_TEST__?: typeof api }).__GAZE_CHESS_TEST__ =
      api;
    return () => {
      delete (window as unknown as { __GAZE_CHESS_TEST__?: typeof api })
        .__GAZE_CHESS_TEST__;
    };
  }, [
    calibration,
    camera.perfSnapshot,
    chess,
    gazeEnabled,
    handleVisionFrame,
    processPredictedWorkspacePoint,
    qualityReport,
    settings,
  ]);

  const canCancelSelection =
    selectionSnapshot.selectedSource !== null ||
    selectionSnapshot.pendingMove !== null ||
    selectionSnapshot.activeQuadrant !== null ||
    chess.manualSelectedSource !== null;

  const activeCursorProgress =
    chess.pendingPromotion !== null
      ? promotionHover.progress
      : selectionSnapshot.dwellProgress;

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
            onClick={calibration.openInstructions}
            disabled={!camera.cameraActive}
            title={
              !camera.cameraActive
                ? 'Start webcam first to run calibration'
                : 'Run 16-point calibration'
            }
            data-testid="open-calibration-btn"
          >
            Calibrate Gaze
          </button>

          <button
            type="button"
            className={`btn btn--sm ${gazeEnabled ? 'btn--primary' : 'btn--secondary'}`}
            disabled={
              !calibration.calibrated ||
              (!calibration.directGazeAllowed && !settings.precisionAssistanceMode)
            }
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

      {chess.moveError && (
        <div className="alert alert--error global-banner" role="alert">
          {chess.moveError}
        </div>
      )}

      <main className="main-workspace" data-testid="workspace">
        <aside className="side-column">
          <CameraPreview
            videoRef={camera.videoRef}
            cameraActive={camera.cameraActive}
            cameraInfo={camera.cameraInfo}
            cameraError={camera.cameraError}
            devices={camera.devices}
            selectedDeviceId={camera.selectedDeviceId}
            mirroredPreview={settings.mirroredPreview}
            showCameraPreview={settings.showCameraPreview}
            showLandmarksOverlay={settings.showLandmarksOverlay}
            latestLandmarks={camera.latestLandmarks}
            onStartCamera={() => void camera.startCamera()}
            onStopCamera={camera.stopCamera}
            onSelectDevice={camera.selectDevice}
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
            perf={camera.perfSnapshot}
            delegate={settings.visionDelegate}
            selection={selectionSnapshot}
            validation={calibration.validationMetrics}
            calibrated={calibration.calibrated}
            directGazeAllowed={calibration.directGazeAllowed}
            onChangeDelegate={(d) => void handleChangeDelegate(d)}
          />
        </aside>

        <section
          ref={calibrationAreaRef}
          className="center-column"
          aria-label="Chessboard Workspace"
          data-testid="board-and-controls"
        >
          <Chessboard
            boardRef={boardRef}
            snapshot={chess.gameSnapshot}
            orientation={chess.orientation}
            selection={selectionSnapshot}
            manualSelectedSource={chess.manualSelectedSource}
            legalDestinations={legalDestinations}
            hoveredSquare={hoveredSquare}
            hoveredQuadrant={hoveredQuadrant}
            selectableQuadrants={selectableQuadrants}
            precisionAssistanceMode={settings.precisionAssistanceMode}
            onSquareClick={chess.handleManualSquareClick}
            onQuadrantClick={(q) => {
              fsmRef.current.selectQuadrantManually(q);
              setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
            }}
            onResetQuadrant={() => {
              fsmRef.current.cancelSelection();
              chess.setManualSelectedSource(null);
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
            snapshot={chess.gameSnapshot}
            gameMode={chess.gameMode}
            humanColor={chess.humanColor}
            orientation={chess.orientation}
            engineThinking={chess.engineThinking}
            onModeChange={chess.changeMode}
            onHumanColorChange={chess.changeHumanColor}
            onUndo={chess.undoMove}
            onRestart={chess.restartGame}
            onFlipBoard={chess.flipBoard}
            onImportFen={chess.importFen}
          />

          <SettingsPanel
            settings={settings}
            hasSavedCalibration={calibration.hasSavedCalibration}
            onUpdateSettings={handleUpdateSettings}
            onEraseCalibration={calibration.eraseCalibration}
          />
        </aside>

        <GazeCursor
          x={gazeCursor.x}
          y={gazeCursor.y}
          visible={gazeEnabled && calibration.calibrationUiPhase === 'idle'}
          dwellProgress={activeCursorProgress}
          qualityLevel={qualityReport.level}
        />

        <CalibrationOverlay
          phase={calibration.calibrationUiPhase}
          activeTarget={calibration.activeCalTarget}
          validationMetrics={calibration.validationMetrics}
          errorMessage={calibration.calibrationError}
          onStartCollection={calibration.startCollection}
          onCancel={calibration.cancelCalibration}
          onAcceptAndPlay={() => {
            calibration.setCalibrationUiPhase('idle');
            setGazeEnabled(true);
          }}
          onUsePrecisionMode={() => {
            handleUpdateSettings({ precisionAssistanceMode: true });
            calibration.setCalibrationUiPhase('idle');
            setGazeEnabled(true);
          }}
        />

        {chess.pendingPromotion && (
          <PromotionModal
            from={chess.pendingPromotion.from}
            to={chess.pendingPromotion.to}
            color={chess.pendingPromotion.color}
            hoveredTarget={promotionHover.target}
            dwellProgress={promotionHover.progress}
            buttonRefs={promotionBtnRefs}
            onSelect={(piece) => {
              promotionDwellRef.current.reset();
              setPromotionHover({ target: null, progress: 0 });
              chess.executeValidatedMove(
                chess.pendingPromotion!.from,
                chess.pendingPromotion!.to,
                piece,
              );
              fsmRef.current.cancelSelection();
              setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
            }}
            onCancel={() => {
              promotionDwellRef.current.reset();
              setPromotionHover({ target: null, progress: 0 });
              chess.setPendingPromotion(null);
              fsmRef.current.cancelSelection();
              setSelectionSnapshot(fsmRef.current.getSnapshot(performance.now()));
            }}
          />
        )}
      </main>
    </div>
  );
}

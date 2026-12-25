import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CameraManager,
  classifyCameraError,
  type CameraDeviceInfo,
  type CameraErrorState,
  type CameraStreamInfo,
} from '../camera/CameraManager';
import {
  getBrowserMemoryUsedMb,
  UiFpsTracker,
  type PerformanceSnapshot,
} from '../diagnostics/PerformanceMonitor';
import { FaceTracker, type VisionFramePayload } from '../vision/FaceTracker';
import type { NormalizedLandmarkLike } from '../vision/IrisTracker';
import type { VisionDelegate } from '../workers/vision.worker';

interface UseCameraVisionOptions {
  visionDelegate: VisionDelegate;
  visionTargetFps: number;
  showLandmarksOverlay: boolean;
  onFrame: (payload: VisionFramePayload) => void;
  onDisconnectGazeDisable: () => void;
}

/**
 * Manages webcam lifecycle (`CameraManager`), local MediaPipe Web Worker
 * (`FaceTracker`), `requestAnimationFrame` capture loop, device hot-plugging,
 * and live FPS / latency telemetry.
 */
export function useCameraVision({
  visionDelegate,
  visionTargetFps,
  showLandmarksOverlay,
  onFrame,
  onDisconnectGazeDisable,
}: UseCameraVisionOptions) {
  const cameraManagerRef = useRef(new CameraManager());
  const faceTrackerRef = useRef(new FaceTracker(visionDelegate, visionTargetFps));
  const uiFpsRef = useRef(new UiFpsTracker());
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraInfo, setCameraInfo] = useState<CameraStreamInfo | null>(null);
  const [cameraError, setCameraError] = useState<CameraErrorState | null>(null);
  const [devices, setDevices] = useState<CameraDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [latestLandmarks, setLatestLandmarks] = useState<NormalizedLandmarkLike[] | null>(
    null,
  );
  const [perfSnapshot, setPerfSnapshot] = useState<PerformanceSnapshot>({
    uiFps: 0,
    visionFps: 0,
    visionLastMs: 0,
    visionP95Ms: 0,
    droppedFrames: 0,
    processedFrames: 0,
    memoryUsedMb: null,
  });

  useEffect(() => {
    faceTrackerRef.current.setTargetFps(visionTargetFps);
  }, [visionTargetFps]);

  useEffect(() => {
    const tracker = faceTrackerRef.current;
    tracker.onFrame((payload) => {
      setLatestLandmarks(showLandmarksOverlay ? payload.landmarks : null);
      onFrame(payload);
    });
    return () => {
      tracker.onFrame(null);
    };
  }, [onFrame, showLandmarksOverlay]);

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
    };
  }, []);

  useEffect(() => {
    let rafId = 0;
    let lastTelemetryPushMs = 0;

    const tick = (nowMs: number) => {
      const uiFps = uiFpsRef.current.recordFrame(nowMs);

      if (cameraActive && videoRef.current) {
        void faceTrackerRef.current.submitVideoFrame(
          videoRef.current,
          nowMs,
          showLandmarksOverlay,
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
  }, [cameraActive, showLandmarksOverlay]);

  const startCamera = useCallback(
    async (deviceIdOverride?: string) => {
      setCameraError(null);
      try {
        const targetId =
          deviceIdOverride !== undefined ? deviceIdOverride : selectedDeviceId;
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
          onDisconnectGazeDisable();
          setCameraError({ code: 'disconnected', message: reason });
        });

        await faceTrackerRef.current.initialize(visionDelegate);
      } catch (err) {
        cameraManagerRef.current.stop();
        setCameraActive(false);
        setCameraInfo(null);
        setCameraError(classifyCameraError(err));
      }
    },
    [onDisconnectGazeDisable, selectedDeviceId, visionDelegate],
  );

  const stopCamera = useCallback(() => {
    cameraManagerRef.current.stop();
    faceTrackerRef.current.dispose();
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setCameraInfo(null);
    setLatestLandmarks(null);
    onDisconnectGazeDisable();
  }, [onDisconnectGazeDisable]);

  const selectDevice = useCallback(
    (deviceId: string) => {
      setSelectedDeviceId(deviceId);
      if (cameraActive) {
        void startCamera(deviceId);
      }
    },
    [cameraActive, startCamera],
  );

  const changeDelegate = useCallback(
    async (delegate: VisionDelegate) => {
      if (!cameraActive) return;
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
    },
    [cameraActive],
  );

  return {
    videoRef,
    cameraActive,
    cameraInfo,
    cameraError,
    devices,
    selectedDeviceId,
    latestLandmarks,
    perfSnapshot,
    startCamera,
    stopCamera,
    selectDevice,
    changeDelegate,
  };
}

import { useEffect, useRef, type RefObject } from 'react';
import type {
  CameraDeviceInfo,
  CameraErrorState,
  CameraStreamInfo,
} from '../camera/CameraManager';
import { LANDMARK_INDICES, type NormalizedLandmarkLike } from '../vision/IrisTracker';

interface CameraPreviewProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  cameraActive: boolean;
  cameraInfo: CameraStreamInfo | null;
  cameraError: CameraErrorState | null;
  devices: readonly CameraDeviceInfo[];
  selectedDeviceId: string;
  mirroredPreview: boolean;
  showCameraPreview: boolean;
  showLandmarksOverlay: boolean;
  latestLandmarks: readonly NormalizedLandmarkLike[] | null;
  onStartCamera: () => void;
  onStopCamera: () => void;
  onSelectDevice: (deviceId: string) => void;
  onTogglePreview: () => void;
  onToggleLandmarks: () => void;
  onToggleMirrored: () => void;
}

export function CameraPreview({
  videoRef,
  cameraActive,
  cameraInfo,
  cameraError,
  devices,
  selectedDeviceId,
  mirroredPreview,
  showCameraPreview,
  showLandmarksOverlay,
  latestLandmarks,
  onStartCamera,
  onStopCamera,
  onSelectDevice,
  onTogglePreview,
  onToggleLandmarks,
  onToggleMirrored,
}: CameraPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!cameraActive || !showCameraPreview || !showLandmarksOverlay || !latestLandmarks) {
      return;
    }

    const w = canvas.width;
    const h = canvas.height;

    const drawPoints = (
      indices: readonly number[],
      color: string,
      radius: number,
    ) => {
      ctx.fillStyle = color;
      for (const idx of indices) {
        const lm = latestLandmarks[idx];
        if (!lm) continue;
        ctx.beginPath();
        ctx.arc(lm.x * w, lm.y * h, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // Eye corners & eyelids (cyan)
    drawPoints(
      [
        LANDMARK_INDICES.RIGHT_EYE_OUTER,
        LANDMARK_INDICES.RIGHT_EYE_INNER,
        LANDMARK_INDICES.RIGHT_EYE_UPPER,
        LANDMARK_INDICES.RIGHT_EYE_LOWER,
        LANDMARK_INDICES.LEFT_EYE_INNER,
        LANDMARK_INDICES.LEFT_EYE_OUTER,
        LANDMARK_INDICES.LEFT_EYE_UPPER,
        LANDMARK_INDICES.LEFT_EYE_LOWER,
      ],
      '#38bdf8',
      2.3,
    );

    // Iris contour & centers (emerald)
    drawPoints(
      [
        ...LANDMARK_INDICES.RIGHT_IRIS_CONTOUR,
        ...LANDMARK_INDICES.LEFT_IRIS_CONTOUR,
      ],
      '#10b981',
      1.8,
    );
    drawPoints(
      [LANDMARK_INDICES.RIGHT_IRIS_CENTER, LANDMARK_INDICES.LEFT_IRIS_CENTER],
      '#facc15',
      3.2,
    );

    // Nose tip (amber)
    drawPoints([LANDMARK_INDICES.NOSE_TIP], '#fb923c', 3);
  }, [cameraActive, showCameraPreview, showLandmarksOverlay, latestLandmarks]);

  return (
    <section className="panel" aria-label="Webcam & Landmark Controls" data-testid="camera-panel">
      <div className="panel-header">
        <h2>Webcam</h2>
        <div className="panel-header-actions">
          {!cameraActive ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={onStartCamera}
              data-testid="start-camera-btn"
            >
              Start Camera
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--danger btn--sm"
              onClick={onStopCamera}
              data-testid="stop-camera-btn"
            >
              Stop Camera
            </button>
          )}
        </div>
      </div>

      <div className="camera-controls-row">
        <label className="field-label" htmlFor="camera-device-select">
          Device
        </label>
        <select
          id="camera-device-select"
          className="select-input"
          value={selectedDeviceId}
          onChange={(e) => onSelectDevice(e.target.value)}
          data-testid="camera-device-select"
        >
          <option value="">Default Webcam</option>
          {devices.map((dev) => (
            <option key={dev.deviceId} value={dev.deviceId}>
              {dev.label}
            </option>
          ))}
        </select>
      </div>

      <div className="camera-toggle-row">
        <button
          type="button"
          className="btn btn--secondary btn--xs"
          onClick={onTogglePreview}
          data-testid="toggle-preview-btn"
        >
          {showCameraPreview ? 'Hide Preview' : 'Show Preview'}
        </button>
        <button
          type="button"
          className="btn btn--secondary btn--xs"
          onClick={onToggleLandmarks}
          data-testid="toggle-landmarks-btn"
        >
          {showLandmarksOverlay ? 'Hide Landmarks' : 'Show Landmarks'}
        </button>
        <button
          type="button"
          className="btn btn--secondary btn--xs"
          onClick={onToggleMirrored}
          data-testid="toggle-mirror-btn"
        >
          {mirroredPreview ? 'Mirrored: On' : 'Mirrored: Off'}
        </button>
      </div>

      {cameraError && (
        <div className="alert alert--error" role="alert" data-testid="camera-error">
          <strong>Camera Error ({cameraError.code}):</strong> {cameraError.message}
        </div>
      )}

      {/* Keep <video> mounted when cameraActive so MediaPipe capture keeps running even if preview is hidden */}
      <div
        className={`camera-viewport ${!showCameraPreview ? 'camera-viewport--hidden' : ''}`}
        data-testid="camera-viewport"
      >
        <video
          ref={videoRef}
          className={`camera-video ${mirroredPreview ? 'camera-mirrored' : ''}`}
          autoPlay
          playsInline
          muted
        />
        <canvas
          ref={canvasRef}
          width={320}
          height={180}
          className={`camera-overlay ${mirroredPreview ? 'camera-mirrored' : ''}`}
        />
        {!cameraActive && (
          <div className="camera-placeholder">
            <span>Camera inactive. Click Start Camera to grant webcam access.</span>
          </div>
        )}
      </div>

      {cameraInfo && (
        <div className="mono-meta" data-testid="camera-resolution">
          {cameraInfo.width}×{cameraInfo.height} @ {Math.round(cameraInfo.frameRate)} FPS
          {!cameraInfo.resolutionMatched && ' (fallback resolution)'}
        </div>
      )}
    </section>
  );
}

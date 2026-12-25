# GazeChess v1.0 Architecture

GazeChess is a standalone, local-only React + TypeScript chess application controlled via webcam eye tracking and dwell-based / precision-assisted selection. All video capture, MediaPipe inference, mathematical gaze regression, chess rule validation, and computer-opponent search execute locally in the browser with zero external network requests.

## 1. System Data Flow

```text
Webcam (1280×720 @ 30 FPS requested, audio: false)
  │
  ▼ [requestAnimationFrame throttled to 20 FPS, 1-in-flight ImageBitmap]
src/workers/vision.worker.ts (MediaPipe FaceLandmarker VIDEO mode)
  │  └─ closes transferred ImageBitmap immediately after detectForVideo()
  ▼
src/vision/
  ├── IrisTracker.ts        (478-landmark topology validation & pixel eye geometry)
  ├── HeadPose.ts           (head roll, facial center, interocular scale, deviation check)
  ├── BlinkDetector.ts      (blendshape + lid-ratio ordinary vs long-blink classifier)
  └── FeatureExtractor.ts   (10-D gaze feature vector)
  │
  ▼
src/gaze/
  ├── Calibration.ts        (16-point 4×4 × 2 passes, 16-square validation)
  ├── RidgeRegression.ts    (ml-matrix SVD solver, unregularized intercept, λ = 0.05)
  ├── GazeEstimator.ts      (Model X / Model Y without out-of-board clamping)
  ├── SignalFilter.ts       (3-sample median + 80 ms EMA + 150 ms loss reset)
  └── TrackingQuality.ts    (Good / Unstable / Lost + explicit heuristic indicator)
  │
  ▼
src/interaction/
  ├── GazeControls.ts       (Confirm / Cancel button bounding-box hit testing)
  ├── DwellDetector.ts      (single-fire dwell accumulator with reset guards)
  └── SelectionStateMachine.ts (IDLE → SOURCE → DEST → PENDING → CONFIRM → COOLDOWN)
  │
  ▼
src/chess/
  ├── BoardMapping.ts       (DOMRect mapping, 10% margin, 4-quadrant 160 px zoom)
  ├── ChessController.ts    (chess.js authoritative rule validation, PGN/FEN)
  └── OpponentEngine.ts     (deterministic iterative-deepening negamax depth 3 / 500 ms)
        ▲
        └─ src/workers/chess.worker.ts (off-main-thread opponent search)

src/hooks/
  ├── useCameraVision.ts         (webcam lifecycle, MediaPipe worker loop, telemetry)
  ├── useCalibrationController.ts(16-point 2-pass training, 16-square validation, opt-in persistence)
  ├── useChessGame.ts            (chess rules state, promotion modal, engine worker trigger)
  └── useWindowFocusPause.ts     (tab visibility/blur safety pause)

src/styles/
  ├── theme.css                  (dark/light variables, typography, shared controls)
  ├── layout.css                 (shell, top bar, 3-column workspace, webcam box)
  ├── board.css                  (chessboard, quadrants, gaze buttons, cursor)
  └── panels.css                 (calibration overlay, diagnostics, history, settings, modal)
```

## 2. Verified MediaPipe Topology & Local Asset Manifest

Verified against `@mediapipe/tasks-vision@1.5.0`:

| Landmark Role | Verified Index |
|---|---|
| Right Eye Outer / Inner Corner | `33` / `133` |
| Right Eye Upper / Lower Lid | `159` / `145` |
| Right Iris Center / Contour | `468` / `469, 470, 471, 472` |
| Left Eye Inner / Outer Corner | `362` / `263` |
| Left Eye Upper / Lower Lid | `386` / `374` |
| Left Iris Center / Contour | `473` / `474, 475, 476, 477` |
| Nose Tip | `1` |

Bundled local assets (Apache-2.0 License, `@mediapipe/tasks-vision@1.5.0`, float16 `face_landmarker.task`):

| File | Size | SHA-256 |
|---|---:|---|
| `public/models/face_landmarker.task` | 3.6 MB | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| `public/wasm/vision_wasm_internal.js` | 337 KB | `67b4ad679449712b3711f2979a580f893980e05e6ccec74c89149094387ed8b4` |
| `public/wasm/vision_wasm_internal.wasm` | 13 MB | `19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122` |
| `public/wasm/vision_wasm_module_internal.js` | 337 KB | `359a23ccd39f2f4184bc5938d5788c859eff7f0760c36dc29b5facc3522210c8` |
| `public/wasm/vision_wasm_module_internal.wasm` | 13 MB | `9551169cf8ba633aef26ce709ec4fc9084540b119706440f66ce8f967418cf1a` |

## 3. Mathematical Gaze Model

1. **Eye-frame normalization**: For each eye, corner midpoint $C = \frac{1}{2}(P_{\text{left}} + P_{\text{right}})$, inter-corner distance $d = \|P_{\text{right}} - P_{\text{left}}\|_2$, axis unit vector $u = (P_{\text{right}} - P_{\text{left}}) / d$, downward normal $v = (-u_y, u_x)$, iris center $I$:
   $$\text{gazeX} = \frac{(I - C) \cdot u}{d}, \quad \text{gazeY} = \frac{(I - C) \cdot v}{d}$$
2. **10-D feature vector**: `[R.gazeX, R.gazeY, L.gazeX, L.gazeY, eyeMidX/W, eyeMidY/H, ln(interocular/W), (noseX - eyeMidX)/interocular, (noseY - eyeMidY)/interocular, rollRad]`.
3. **Training standardization & Ridge objective**: Features are z-score standardized on the calibration training set. Two independent models (`Model X`, `Model Y`) minimize:
   $$\frac{1}{N} \sum_{i=1}^N (\hat{y}_i - y_i)^2 + \lambda \sum_{j=1}^{10} w_j^2, \quad \lambda = 0.05$$
   with an **unregularized intercept** $b = \bar{y}$ via augmented SVD least squares (`ml-matrix` `SingularValueDecomposition`), avoiding matrix inversion.

## 4. Privacy & Safety Boundaries

- Server binds strictly to `127.0.0.1:5173`.
- Vision worker script responses (`src/workers/vision.worker.ts` in dev and `assets/vision.worker-*.js` in preview/dist) must serve `Content-Security-Policy: connect-src 'self'` alongside `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on all documents/assets when hosted from `dist/`.
- Microphone access is disabled (`audio: false`).
- Webcam activation requires explicit user action (`Start Camera`), and tracks stop on disable/unload.
- No camera frames or raw landmarks are persisted.
- Calibration weights remain in RAM by default; `localStorage` persistence requires explicit opt-in and can be erased in one click.
- Move generation pauses automatically when the tab is hidden (`document.hidden`) or unfocused (`!document.hasFocus()`).

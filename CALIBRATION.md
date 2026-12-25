# GazeChess Calibration & Precision Guide

## 1. Environment & Posture Preparation

1. Position your MacBook on a stable surface at eye level or comfortable viewing distance (45–65 cm).
2. Ensure even, glare-free front lighting on your face and avoid strong backlighting behind your head.
3. Click **Start Camera** in the **Webcam** panel to grant local webcam access (`1280×720 @ 30 FPS` requested, microphone disabled).
4. Verify in the preview that both eyes, eye corners, and iris centers are clearly visible.

## 2. Running the 16-Point Calibration

1. Click **Calibrate Gaze** in the top bar and click **Begin Calibration**.
2. Keep your head steady and move only your eyes to look directly at each target dot across the `4 × 4` workspace grid (`0.10, 0.37, 0.63, 0.90`):
   - **Stabilization (400 ms, amber ring):** Shift your gaze to the dot and hold steady.
   - **Collection (1,000 ms, cyan ring):** Maintain fixation while at least `15` valid frames are collected (blinks and tracking-loss frames are automatically rejected).
3. Complete **Pass 1** (row-major) and **Pass 2** (randomized order) — 32 total aggregated observations (~45 seconds).
4. Complete the **16-square validation pass** (`a, c, f, h` × `1, 3, 6, 8`).

## 3. Validation Acceptance Targets

After the 16-square validation pass, GazeChess evaluates:

| Metric | Direct-Control Target |
|---|---|
| Correct-square classification | ≥ 80% |
| Median positional error | ≤ 0.35 square widths |
| 90th-percentile (P90) error | ≤ 0.75 square widths |

- **If validation passes:** Click **Enable Gaze Control** to play directly on the 8×8 chessboard.
- **If validation fails:** Direct 64-square gaze selection remains disabled to prevent unintended moves. Either click **Recalibrate** after adjusting lighting/posture, or click **Use Precision-Assistance Mode** to play using the enlarged `4 × 4` quadrant zoom (`160 × 160 px` squares on a `640 × 640 px` board).

## 4. When Calibration Invalidates Automatically

GazeChess invalidates calibration if:
- You switch to a different webcam device.
- The browser window or workspace geometry changes substantially.
- Your head position/scale/tilt moves outside the calibrated range (`Unstable` tracking warning).

## 5. Privacy Controls

- By default, calibration weights remain **in memory only** and clear when you close or reload the tab.
- To reuse your calibration across reloads, check **Save calibration weights locally** in **Settings & Privacy**. Click **Erase Calibration** at any time to wipe saved weights.

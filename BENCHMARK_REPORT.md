# GazeChess v1.0 — Performance Benchmark, Test Report & Roadmap

## 1. Automated Test Summary

| Test Category | Required Min | Implemented & Passing | Runner |
|---|---:|---:|---|
| Feature extraction & blink | 8 | 10 | Vitest (`tests/unit/featureExtractor.test.ts`) |
| Regression, calibration & head pose | 10 | 12 | Vitest (`tests/unit/ridgeAndCalibration.test.ts`) |
| Signal filtering & tracking quality | 6 | 6 | Vitest (`tests/unit/signalFilter.test.ts`) |
| Chessboard coordinate mapping | 8 | 8 | Vitest (`tests/unit/boardMapping.test.ts`) |
| Selection state machine & dwell | 12 | 14 | Vitest (`tests/unit/selectionStateMachine.test.ts`) |
| Chess rules, engine & privacy store | 8 | 11 | Vitest (`tests/unit/chessRulesAndEngine.test.ts`) |
| End-to-end Chrome workflows | 8 | 10 | Playwright (`tests/e2e/gazechess.spec.ts`) |
| **Total** | **60** | **71** | **All passing** |

All 12 mandatory scenarios are verified: invalid camera permissions, missing face landmarks, >150 ms tracking interruption, normal blink during selection, rapid gaze movement between squares, illegal chess moves, duplicate move prevention, pawn promotion, board orientation changes, failed calibration fallback, offline operation (zero external network requests), and asynchronous chess worker execution.

> **Important distinction:** All automated tests and headless benchmarks use deterministic synthetic gaze inputs, synthetic landmark vectors, and synthetic `canvas.captureStream()` streams. Live human webcam accuracy (classification rate, median/P90 square error) depends on physical lighting, camera angle, glasses glare, and user calibration compliance and must be measured interactively during calibration.

## 2. Measured Runtime & MediaPipe Delegate Benchmark (Apple M4, macOS ARM64)

Measured via `node scripts/benchmark.mjs` (`2026-12-25T14:58:31Z`) in headless Google Chrome with `1280×720` `ImageBitmap` frames transferred into a module Web Worker using locally bundled `@mediapipe/tasks-vision@1.5.0`:

| Metric | Target | Measured CPU (`XNNPACK`) | Measured GPU (`WebGL / Metal`) |
|---|---:|---:|---:|
| Worker + Model Init Latency | — | `142.9 ms` | `161.5 ms` |
| Mean Frame Inference (`1280×720` synthetic) | — | `6.7 ms` | `6.0 ms` |
| P95 Frame Inference (`1280×720` synthetic) | `≤ 100 ms` | `8.3 ms` | `7.9 ms` |
| Est. Throughput Ceiling (synthetic) | `≥ 15–20 FPS` | `150.2 FPS` | `167.3 FPS` |
| Measured JS Heap (`performance.memory`) | `≤ 500 MB` | `12.4 MB` | `17.5 MB` |
| Runtime External Network Requests | `0` | `0` | `0` |

**Delegate Selection Decision:** `CPU (XNNPACK)` is set as the default delegate because it initializes faster (`142.9 ms` vs `161.5 ms`), uses less JS heap (`12.4 MB` vs `17.5 MB`), avoids occasional headless WebGL worker initialization stalls observed during testing, and achieves `8.3 ms` P95 latency on Apple M4. Users can switch live between `CPU` and `GPU` inside the **Diagnostics** panel.

## 3. Known Limitations (v1.0)

1. **Webcam Appearance Sensitivity:** Strong backlighting, eyeglasses reflections, or partial face occlusion degrade MediaPipe iris landmark precision and can cause the 16-square validation pass to fall below the 80% direct-control threshold (handled safely by offering **Precision-Assistance Mode**).
2. **Head-Pose Extrapolation:** Ridge regression is calibrated for a modest seated head-motion envelope; leaning far forward/sideways invalidates calibration (`Unstable` warning) and requires recalibration.
3. **2-D Linear Ridge Model:** While the 10-D standardized feature vector includes head position, scale, roll, and nose offset terms, linear ridge regression cannot model strong non-linear eyelid/corneal distortions at extreme downward gaze angles as accurately as polynomial or neural gaze models.
4. **Opponent Engine Strength:** The built-in iterative-deepening negamax engine searches to depth 3 within a 500 ms budget without a transposition table or quiescence search, making it suitable for casual play rather than master-level play.
5. **Headless vs. Live Calibration Testing:** Automated E2E tests validate the full state machine and worker pipelines with synthetic inputs; real-world eye-tracking accuracy must be evaluated per user via the built-in 16-square validation screen.

## 4. Future Improvement Roadmap

- **v1.1 — Polynomial / Kernel Ridge Gaze Model:** Add degree-2 interaction terms (`gazeX * gazeY`, `gazeX^2`) with cross-validated $\lambda$ selection to reduce corner-of-board error.
- **v1.2 — Quiescence & Transposition Table:** Add Zobrist hashing and capture-quiescence search in `OpponentEngine.ts` (depth 4–5 under 500 ms).
- **v1.3 — Gaze-Accessible Promotion & Game Controls:** Extend dwell selection directly to promotion piece buttons, Undo, and Board Flip controls for 100% hands-free match play.
- **v1.4 — Adaptive Drift Recalibration:** Perform subtle implicit 1-point drift checks when dwelling on known confirmation targets.

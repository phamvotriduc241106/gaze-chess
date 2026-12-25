# GazeChess v1.0

Standalone, local-only React + TypeScript chess application controlled by webcam eye movements and dwell-based / precision-assisted selection.

- **Localhost URL:** `http://localhost:5173` (bound strictly to `127.0.0.1:5173`)
- **Zero Cloud / Zero Backend:** All video acquisition, MediaPipe FaceLandmarker WASM inference, ridge regression calibration, signal filtering, legal chess validation (`chess.js`), and depth-3 computer opponent search run strictly inside your local Google Chrome tab and Web Workers.

## Prerequisites

- macOS ARM64 (Apple Silicon; tested on Apple M4, 16 GB unified memory)
- Node.js `>= 22.12` (verified on `v26.12.1`) and npm (`12.2.1`)
- Google Chrome with built-in MacBook webcam permission

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in Google Chrome.

## Available Commands

```bash
npm run dev        # Start local Vite dev server on http://127.0.0.1:5173
npm run typecheck  # Strict TypeScript check (tsc --noEmit)
npm run lint       # ESLint + React Hooks checks
npm test           # Vitest unit test suite (61 tests across 6 modules)
npm run test:e2e   # Playwright end-to-end suite in Google Chrome (10 tests)
npm run build      # Production TypeScript + Vite bundle
```

## Documentation

- [ARCHITECTURE.md](./ARCHITECTURE.md) — Data pipeline, verified MediaPipe 478-landmark topology, local asset SHA-256 manifest, mathematical model, and privacy boundaries.
- [CALIBRATION.md](./CALIBRATION.md) — Step-by-step 16-point calibration instructions, validation acceptance targets, and Precision-Assistance Mode guide.
- [BENCHMARK_REPORT.md](./BENCHMARK_REPORT.md) — Measured MediaPipe CPU vs. GPU delegate latencies, test report summary, known limitations, and roadmap.

## Privacy Guarantees

- Camera capture requires explicit user consent (`Start Camera`) and disables audio (`audio: false`).
- Raw video frames and facial landmarks are processed transiently in memory and never stored or uploaded.
- Calibration weights stay in RAM by default; persistent `localStorage` caching requires explicit opt-in and can be erased in one click (`Erase Calibration`).
- Gaze move generation automatically pauses whenever the browser tab is hidden or loses focus.

## Production Hosting Header Requirements (`dist/`)

When serving the built `dist/` bundle from any static HTTP host (Nginx, Caddy, Cloudflare, etc.) outside `vite dev` / `vite preview`, configure these response headers:

1. **All responses:**
   - `Cross-Origin-Opener-Policy: same-origin`
   - `Cross-Origin-Embedder-Policy: require-corp`
2. **Vision worker script (`assets/vision.worker-*.js`):**
   - `Content-Security-Policy: connect-src 'self'` (blocks any external telemetry or network connections from the MediaPipe worker).


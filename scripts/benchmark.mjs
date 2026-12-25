import { chromium } from '@playwright/test';
import { Chess } from 'chess.js';
import { performance } from 'node:perf_hooks';

async function benchmarkMediaPipeDelegates(baseUrl) {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--use-angle=metal'],
  });

  const results = {};

  for (const delegate of ['CPU', 'GPU']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await page.goto(baseUrl, { waitUntil: 'networkidle' });

      const stats = await page.evaluate(async (del) => {
        const wasmRes = await fetch('/wasm/vision_wasm_module_internal.wasm');
        const modelRes = await fetch('/models/face_landmarker.task');
        if (!wasmRes.ok || !modelRes.ok) {
          throw new Error('Local MediaPipe WASM/model assets failed to load');
        }

        const bundleUrl = new URL('/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs', location.origin).href;
        const originUrl = location.origin;

        // Benchmark FaceLandmarker inside a real module Web Worker using local assets
        const workerCode = `
          import { FaceLandmarker } from '${bundleUrl}';
          let lm = null;
          self.onmessage = async (e) => {
            const msg = e.data;
            if (msg.type === 'INIT') {
              try {
                const t0 = performance.now();
                const loaderRes = await fetch('${originUrl}/wasm/vision_wasm_module_internal.js');
                const loaderJs = await loaderRes.text();
                const loaderBlob = URL.createObjectURL(new Blob([loaderJs], { type: 'application/javascript' }));
                const vision = {
                  wasmLoaderPath: loaderBlob,
                  wasmBinaryPath: '${originUrl}/wasm/vision_wasm_module_internal.wasm',
                };
                lm = await FaceLandmarker.createFromOptions(vision, {
                  baseOptions: { modelAssetPath: '${originUrl}/models/face_landmarker.task', delegate: msg.delegate },
                  runningMode: 'VIDEO',
                  numFaces: 1,
                  minFaceDetectionConfidence: 0.6,
                  minFacePresenceConfidence: 0.6,
                  minTrackingConfidence: 0.6,
                  outputFaceBlendshapes: true,
                  outputFacialTransformationMatrixes: true,
                });
                URL.revokeObjectURL(loaderBlob);
                self.postMessage({ type: 'INIT_OK', initMs: performance.now() - t0 });
              } catch (err) {
                self.postMessage({ type: 'INIT_ERR', error: String(err) });
              }
            } else if (msg.type === 'RUN') {
              try {
                const t0 = performance.now();
                lm.detectForVideo(msg.bitmap, msg.ts);
                const dt = performance.now() - t0;
                msg.bitmap.close();
                self.postMessage({ type: 'RUN_OK', inferMs: dt });
              } catch (err) {
                msg.bitmap.close();
                self.postMessage({ type: 'RUN_ERR', error: String(err) });
              }
            }
          };
        `;
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        const workerUrl = URL.createObjectURL(blob);
        const worker = new Worker(workerUrl, { type: 'module' });

        const withTimeout = (promise, ms, label) =>
          Promise.race([
            promise,
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error(label + ' timed out after ' + ms + 'ms')), ms),
            ),
          ]);

        let initResult;
        try {
          initResult = await withTimeout(
            new Promise((resolve, reject) => {
              worker.onmessage = (ev) => resolve(ev.data);
              worker.onerror = (ev) => reject(new Error(ev.message || 'Worker error'));
              worker.postMessage({ type: 'INIT', delegate: del });
            }),
            15000,
            'INIT ' + del,
          );
        } catch (err) {
          worker.terminate();
          URL.revokeObjectURL(workerUrl);
          return { supported: false, error: String(err) };
        }

        if (initResult.type !== 'INIT_OK') {
          worker.terminate();
          URL.revokeObjectURL(workerUrl);
          return { supported: false, error: initResult.error };
        }

        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#d2b48c';
        ctx.fillRect(0, 0, 1280, 720);

        const inferTimes = [];
        try {
          for (let i = 0; i < 30; i++) {
            const bitmap = await createImageBitmap(canvas);
            const runOut = await withTimeout(
              new Promise((resolve, reject) => {
                worker.onmessage = (ev) => resolve(ev.data);
                worker.onerror = (ev) => reject(new Error(ev.message || 'Worker run error'));
                worker.postMessage({ type: 'RUN', bitmap, ts: (i + 1) * 50 }, [bitmap]);
              }),
              5000,
              'RUN ' + del,
            );
            if (runOut.type !== 'RUN_OK') {
              worker.terminate();
              URL.revokeObjectURL(workerUrl);
              return { supported: false, error: runOut.error };
            }
            inferTimes.push(runOut.inferMs);
          }
        } catch (err) {
          worker.terminate();
          URL.revokeObjectURL(workerUrl);
          return { supported: false, error: String(err) };
        }

        worker.terminate();
        URL.revokeObjectURL(workerUrl);

        // Drop first warmup frame for steady-state stats
        const steady = inferTimes.slice(1).sort((a, b) => a - b);
        const mean = steady.reduce((a, b) => a + b, 0) / steady.length;
        const p95 = steady[Math.min(steady.length - 1, Math.floor(steady.length * 0.95))];
        const perfMem = performance.memory?.usedJSHeapSize ?? null;

        return {
          supported: true,
          initMs: Math.round(initResult.initMs * 10) / 10,
          meanInferMs: Math.round(mean * 10) / 10,
          p95InferMs: Math.round(p95 * 10) / 10,
          estMaxFps: Math.round((1000 / mean) * 10) / 10,
          jsHeapMb: perfMem ? Math.round((perfMem / (1024 * 1024)) * 10) / 10 : null,
        };
      }, delegate);

      results[delegate] = stats;
    } finally {
      await context.close();
    }
  }

  await browser.close();
  return results;
}

async function main() {
  const baseUrl = process.env.BENCH_URL || 'http://127.0.0.1:5173';
  const delegateStats = await benchmarkMediaPipeDelegates(baseUrl);

  // Measure Chess.js board legal-move generation baseline in Node
  const t0 = performance.now();
  const c = new Chess();
  for (let i = 0; i < 100; i++) {
    c.moves({ verbose: true });
  }
  const chessMovesPerCallMs = (performance.now() - t0) / 100;

  console.log(
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        platform: `${process.platform}/${process.arch}`,
        nodeVersion: process.version,
        mediaPipeDelegates: delegateStats,
        chessLegalMoveGenMs: Math.round(chessMovesPerCallMs * 1000) / 1000,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

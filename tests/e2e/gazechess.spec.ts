import { expect, test, type Page } from '@playwright/test';

const PROD_PREVIEW_URL = 'http://127.0.0.1:4173';

interface SyntheticTestBridge {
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
  ) => void;
  injectVisionFrame: (payload: {
    frameId: number;
    timestampMs: number;
    frameWidth: number;
    frameHeight: number;
    inferenceTimeMs: number;
    faceDetected: boolean;
    landmarks: { x: number; y: number; z?: number }[] | null;
    blendshapes: { categoryName: string; score: number }[] | null;
    transformationMatrix: number[] | null;
  }) => void;
  enableSyntheticGazeMode: (opts?: { directAllowed?: boolean }) => void;
  getState: () => {
    fen: string;
    selection: {
      phase: string;
      selectedSource: string | null;
      pendingMove: { from: string; to: string } | null;
    };
    quality: { level: string };
    calibrated: boolean;
    directGazeAllowed: boolean;
    gazeEnabled: boolean;
    perf: { processedFrames: number };
  };
}

async function getBoxCenter(page: Page, testId: string): Promise<{ x: number; y: number }> {
  const box = await page.getByTestId(testId).boundingBox();
  if (!box) {
    throw new Error(`Missing bounding box for data-testid=${testId}`);
  }
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  };
}

async function driveGazeDwell(
  page: Page,
  x: number,
  y: number,
  startTs: number,
  durationMs: number,
  stepMs = 50,
  opts?: {
    faceDetected?: boolean;
    landmarksValid?: boolean;
    isBlink?: boolean;
    blinkEvent?: 'none' | 'ordinary_blink' | 'long_blink';
    headWithinRange?: boolean;
  },
): Promise<number> {
  const nextTs = await page.evaluate(
    ({ gx, gy, tStart, dur, step, frameOpts }) => {
      const bridge = (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__;
      let ts = tStart;
      const endTs = tStart + dur;
      while (ts <= endTs) {
        bridge?.injectGazePoint(gx, gy, ts, frameOpts);
        ts += step;
      }
      return ts;
    },
    { gx: x, gy: y, tStart: startTs, dur: durationMs, step: stepMs, frameOpts: opts },
  );
  // Allow React state & useEffect test bridge closures to commit between dwells
  await page.waitForTimeout(25);
  return nextTs;
}

function installMockCameraInitScript(page: Page, width = 640, height = 480) {
  return page.addInitScript(
    ({ w, h }) => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            let tick = 0;
            const draw = () => {
              if (ctx) {
                ctx.fillStyle = '#1e293b';
                ctx.fillRect(0, 0, w, h);
                ctx.fillStyle = '#38bdf8';
                ctx.fillRect((tick * 7) % (w - 40), h / 2 - 20, 40, 40);
                tick++;
              }
            };
            draw();
            const timer = window.setInterval(draw, 33);
            const stream = canvas.captureStream(30);
            const track = stream.getVideoTracks()[0];
            if (track) {
              const origStop = track.stop.bind(track);
              track.stop = () => {
                window.clearInterval(timer);
                origStop();
              };
              Object.defineProperty(track, 'getSettings', {
                value: () => ({
                  width: w,
                  height: h,
                  frameRate: 30,
                  deviceId: `mock-cam-${w}x${h}`,
                }),
              });
            }
            return stream;
          },
          enumerateDevices: async () => [
            {
              deviceId: `mock-cam-${w}x${h}`,
              groupId: 'g1',
              kind: 'videoinput',
              label: `Mock Camera (${w}×${h})`,
              toJSON: () => ({}),
            },
          ],
        },
      });
    },
    { w: width, h: height },
  );
}

async function runSyntheticCalibration(
  page: Page,
  viewport: { width: number; height: number },
  corruptValidation = false,
): Promise<{
  trainTargetsChecked: number;
  validationTargetsChecked: number;
}> {
  await page.getByTestId('open-calibration-btn').click();
  await page.getByTestId('begin-calibration-btn').click();
  await expect(page.getByTestId('calibration-target')).toBeVisible();

  let ts = await page.evaluate(() => performance.now() + 20);
  let frameId = 1;
  let trainTargetsChecked = 0;
  let validationTargetsChecked = 0;

  // Helper injected once into page context to synthesize MediaPipe 478 landmarks
  const feedTargetFrames = async (useCorruptedCoords: boolean) => {
    await page.evaluate(
      ({ startTs, fIdStart, corrupt }) => {
        const bridge = (
          window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
        ).__GAZE_CHESS_TEST__;
        const targetEl = document.querySelector('[data-testid="calibration-target"]') as HTMLElement | null;
        const areaEl = document.querySelector('[data-testid="board-and-controls"]') as HTMLElement | null;
        if (!bridge || !targetEl || !areaEl) return;

        const targetRect = targetEl.getBoundingClientRect();
        const cx = targetRect.left + targetRect.width / 2;
        const cy = targetRect.top + targetRect.height / 2;
        const areaRect = areaEl.getBoundingClientRect();

        const normX = corrupt ? 0.1 : (cx - areaRect.left) / areaRect.width;
        const normY = corrupt ? 0.1 : (cy - areaRect.top) / areaRect.height;

        const makeLandmarks = (nx: number, ny: number) => {
          const lms = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
          const dx = (nx - 0.5) * 0.04;
          const dy = (ny - 0.5) * 0.03;

          lms[33] = { x: 0.35, y: 0.4, z: 0 };
          lms[133] = { x: 0.45, y: 0.4, z: 0 };
          lms[159] = { x: 0.4, y: 0.38, z: 0 };
          lms[145] = { x: 0.4, y: 0.42, z: 0 };
          lms[468] = { x: 0.4 + dx, y: 0.4 + dy, z: 0 };

          lms[362] = { x: 0.55, y: 0.4, z: 0 };
          lms[263] = { x: 0.65, y: 0.4, z: 0 };
          lms[386] = { x: 0.6, y: 0.38, z: 0 };
          lms[374] = { x: 0.6, y: 0.42, z: 0 };
          lms[473] = { x: 0.6 + dx, y: 0.4 + dy, z: 0 };

          lms[1] = { x: 0.5, y: 0.52, z: 0 };
          return lms;
        };

        const lms = makeLandmarks(normX, normY);
        const blendshapes = [
          { categoryName: 'eyeBlinkLeft', score: 0.05 },
          { categoryName: 'eyeBlinkRight', score: 0.05 },
        ];

        // Stabilization frame + 18 valid collection frames (450..1350 ms) + completion frame (1450 ms)
        let fId = fIdStart;
        const timestamps = [startTs + 420];
        for (let i = 0; i < 18; i++) {
          timestamps.push(startTs + 450 + i * 50);
        }
        timestamps.push(startTs + 1460);

        for (const t of timestamps) {
          bridge.injectVisionFrame({
            frameId: fId++,
            timestampMs: t,
            frameWidth: 1280,
            frameHeight: 720,
            inferenceTimeMs: 6,
            faceDetected: true,
            landmarks: lms,
            blendshapes,
            transformationMatrix: null,
          });
        }
      },
      { startTs: ts, fIdStart: frameId, corrupt: useCorruptedCoords },
    );
    ts += 1500;
    frameId += 25;
  };

  // 32 training presentations
  for (let i = 0; i < 32; i++) {
    const hudText = await page.locator('.calibration-hud').textContent();
    expect(hudText).toContain(`Target ${i + 1}/32`);

    const box = await page.getByTestId('calibration-target').boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);

    const scrollY = await page.evaluate(() => window.scrollY);
    expect(scrollY).toBe(0);

    trainTargetsChecked++;
    await feedTargetFrames(false);
  }

  // 16 validation targets
  for (let i = 0; i < 16; i++) {
    const hudText = await page.locator('.calibration-hud').textContent();
    expect(hudText).toContain('Validation Check');
    expect(hudText).toContain(`Target ${i + 1}/16`);

    const box = await page.getByTestId('calibration-target').boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);

    const scrollY = await page.evaluate(() => window.scrollY);
    expect(scrollY).toBe(0);

    validationTargetsChecked++;
    await feedTargetFrames(corruptValidation);
  }

  await expect(page.getByTestId('calibration-result-card')).toBeVisible();
  return { trainTargetsChecked, validationTargetsChecked };
}

test.describe('GazeChess E2E Workflows', () => {
  test('1. Enforces worker CSP connect-src self and zero external telemetry in dev with >=30 real MediaPipe frames', async ({
    page,
  }) => {
    const attemptedExternalRequests: string[] = [];
    let visionWorkerCspHeader: string | undefined;
    let docCoop: string | undefined;
    let docCoep: string | undefined;

    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (
        url.protocol === 'data:' ||
        url.protocol === 'blob:' ||
        url.hostname === '127.0.0.1' ||
        url.hostname === 'localhost'
      ) {
        return route.continue();
      }
      attemptedExternalRequests.push(route.request().url());
      return route.abort();
    });

    page.on('response', (res) => {
      const url = res.url();
      if (url.includes('vision.worker')) {
        visionWorkerCspHeader = res.headers()['content-security-policy'];
      }
      if (url === 'http://127.0.0.1:5174/' || url === 'http://localhost:5174/') {
        docCoop = res.headers()['cross-origin-opener-policy'];
        docCoep = res.headers()['cross-origin-embedder-policy'];
      }
    });

    await installMockCameraInitScript(page, 640, 480);
    await page.goto('/');

    expect(docCoop).toBe('same-origin');
    expect(docCoep).toBe('require-corp');

    await page.getByTestId('start-camera-btn').click();
    await expect(page.getByTestId('open-calibration-btn')).toBeEnabled({ timeout: 15_000 });
    await expect
      .poll(() => visionWorkerCspHeader, { timeout: 15_000 })
      .toBe("connect-src 'self'");

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const bridge = (
              window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
            ).__GAZE_CHESS_TEST__;
            return bridge?.getState().perf.processedFrames ?? 0;
          }),
        { timeout: 15_000 },
      )
      .toBeGreaterThanOrEqual(30);

    await page.getByTestId('stop-camera-btn').click();
    await expect(page.getByTestId('start-camera-btn')).toBeVisible();
    await page.waitForTimeout(250);

    expect(attemptedExternalRequests).toEqual([]);
  });

  test('2. Verifies normal production build omits __GAZE_CHESS_TEST__, serves worker CSP & isolation headers, and processes >=30 frames offline', async ({
    page,
  }) => {
    const attemptedExternalRequests: string[] = [];
    let visionWorkerCspHeader: string | undefined;
    let docCoop: string | undefined;
    let docCoep: string | undefined;

    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (
        url.protocol === 'data:' ||
        url.protocol === 'blob:' ||
        url.hostname === '127.0.0.1' ||
        url.hostname === 'localhost'
      ) {
        return route.continue();
      }
      attemptedExternalRequests.push(route.request().url());
      return route.abort();
    });

    page.on('response', (res) => {
      const url = res.url();
      if (url.includes('vision.worker')) {
        visionWorkerCspHeader = res.headers()['content-security-policy'];
      }
      if (url === `${PROD_PREVIEW_URL}/`) {
        docCoop = res.headers()['cross-origin-opener-policy'];
        docCoep = res.headers()['cross-origin-embedder-policy'];
      }
    });

    await installMockCameraInitScript(page, 640, 480);
    await page.goto(PROD_PREVIEW_URL);

    // __GAZE_CHESS_TEST__ must be strictly absent from normal production build
    const hasTestBridge = await page.evaluate(() => '__GAZE_CHESS_TEST__' in window);
    expect(hasTestBridge).toBe(false);
    expect(docCoop).toBe('same-origin');
    expect(docCoep).toBe('require-corp');

    await page.getByTestId('start-camera-btn').click();
    await expect(page.getByTestId('open-calibration-btn')).toBeEnabled({ timeout: 15_000 });
    await expect
      .poll(() => visionWorkerCspHeader, { timeout: 15_000 })
      .toBe("connect-src 'self'");

    // Read processed frame count directly from Diagnostics UI (no test hook in prod)
    await expect
      .poll(
        async () => {
          const diagText = await page.getByTestId('diagnostics-panel').textContent();
          const match = diagText?.match(/Processed \/ Dropped\s*(\d+)\s*\/\s*\d+/);
          return match ? Number.parseInt(match[1]!, 10) : 0;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThanOrEqual(30);

    await page.getByTestId('stop-camera-btn').click();
    await page.waitForTimeout(200);
    expect(attemptedExternalRequests).toEqual([]);
  });

  test('3. Handles camera permission denial cleanly with explicit error banner', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            throw new DOMException('Permission denied by user', 'NotAllowedError');
          },
          enumerateDevices: async () => [],
        },
      });
    });

    await page.goto('/');
    await page.getByTestId('start-camera-btn').click();
    await expect(page.getByTestId('camera-error')).toBeVisible();
    await expect(page.getByTestId('camera-error')).toContainText('permission_denied');
  });

  test('4. Keeps board and Confirm/Cancel above fold and all 32+16 calibration points visible without scrolling at 1024x768, 1152x720, and 1440x900', async ({
    page,
  }) => {
    await installMockCameraInitScript(page, 640, 480);

    for (const vp of [
      { width: 1024, height: 768, orientation: 'white' as const },
      { width: 1152, height: 720, orientation: 'black' as const },
      { width: 1440, height: 900, orientation: 'white' as const },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/');

      if (vp.orientation === 'black') {
        await page.getByTestId('flip-board-btn').click();
        await expect(page.getByTestId('flip-board-btn')).toContainText('black');
      }

      const boardAreaBox = await page.getByTestId('board-and-controls').boundingBox();
      const confirmBox = await page.getByTestId('confirm-move-btn').boundingBox();
      const cancelBox = await page.getByTestId('cancel-move-btn').boundingBox();

      expect(boardAreaBox).not.toBeNull();
      expect(confirmBox).not.toBeNull();
      expect(cancelBox).not.toBeNull();
      expect(boardAreaBox!.y + boardAreaBox!.height).toBeLessThanOrEqual(vp.height);
      expect(confirmBox!.y + confirmBox!.height).toBeLessThanOrEqual(vp.height);
      expect(cancelBox!.y + cancelBox!.height).toBeLessThanOrEqual(vp.height);

      // Narrow laptop layouts must place side panels below board-and-controls
      if (vp.width < 1260) {
        const camBox = await page.getByTestId('camera-panel').boundingBox();
        expect(camBox).not.toBeNull();
        expect(camBox!.y).toBeGreaterThanOrEqual(boardAreaBox!.y + boardAreaBox!.height - 2);
      }

      await page.getByTestId('start-camera-btn').click();
      await expect(page.getByTestId('open-calibration-btn')).toBeEnabled({ timeout: 15_000 });

      const calCounts = await runSyntheticCalibration(page, vp, false);
      expect(calCounts.trainTargetsChecked).toBe(32);
      expect(calCounts.validationTargetsChecked).toBe(16);
      await expect(page.getByTestId('accept-calibration-btn')).toBeVisible();
      await page.getByTestId('accept-calibration-btn').click();
      await expect(page.getByTestId('toggle-gaze-control-btn')).toBeEnabled();

      await page.getByTestId('stop-camera-btn').click();
    }
  });

  test('5. Failed validation disables direct gaze, mid-session geometry abort restores valid prior calibration, and cancel checks layout match', async ({
    page,
  }) => {
    await installMockCameraInitScript(page, 640, 480);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByTestId('start-camera-btn').click();
    await expect(page.getByTestId('open-calibration-btn')).toBeEnabled({ timeout: 15_000 });

    // 1. Complete a passing calibration first
    await runSyntheticCalibration(page, { width: 1440, height: 900 }, false);
    await page.getByTestId('accept-calibration-btn').click();
    await expect(page.getByTestId('toggle-gaze-control-btn')).toContainText('Gaze Control: Active');

    // 2. Start a second calibration and cancel -> retains prior valid calibration
    await page.getByTestId('open-calibration-btn').click();
    await page.getByTestId('begin-calibration-btn').click();
    await page.getByTestId('abort-calibration-btn').click();
    let state = await page.evaluate(() =>
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.getState(),
    );
    expect(state?.calibrated).toBe(true);
    expect(state?.directGazeAllowed).toBe(true);

    // 3. Start another calibration and resize viewport drastically -> aborts mid-session & invalidates unmatched prior calibration
    await page.getByTestId('open-calibration-btn').click();
    await page.getByTestId('begin-calibration-btn').click();
    await page.setViewportSize({ width: 800, height: 600 });
    await expect(page.getByTestId('begin-calibration-btn')).toBeVisible();
    await page.getByTestId('cancel-calibration-btn').click();
    state = await page.evaluate(() =>
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.getState(),
    );
    expect(state?.calibrated).toBe(false);
    expect(state?.directGazeAllowed).toBe(false);

    // 4. Failed validation cannot enable direct gaze
    await runSyntheticCalibration(page, { width: 800, height: 600 }, true);
    await expect(page.getByTestId('enable-precision-btn')).toBeVisible();
    await expect(page.getByTestId('accept-calibration-btn')).toHaveCount(0);
    state = await page.evaluate(() =>
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.getState(),
    );
    expect(state?.directGazeAllowed).toBe(false);
    await expect(page.getByTestId('toggle-gaze-control-btn')).toBeDisabled();
  });

  test('6. Supports manual mouse/keyboard play, flip, undo, restart, and FEN import', async ({
    page,
  }) => {
    await page.goto('/');

    await page.getByTestId('square-e2').click();
    await page.getByTestId('square-e4').click();
    await expect(page.getByTestId('move-list')).toContainText('e4');

    await page.getByTestId('flip-board-btn').click();
    await expect(page.getByTestId('flip-board-btn')).toContainText('black');

    await page.getByTestId('undo-btn').click();
    await expect(page.getByTestId('move-list')).toContainText('No moves played yet.');

    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    await page.getByTestId('fen-import-input').fill(fen);
    await page.getByTestId('fen-import-btn').click();
    await expect(page.getByTestId('game-status')).toContainText('Black to move');

    await page.getByTestId('restart-btn').click();
    await expect(page.getByTestId('game-status')).toContainText('White to move');
  });

  test('7. Completes all 4 pawn promotion choices and Cancel hands-free via gaze dwell', async ({
    page,
  }) => {
    await page.goto('/');
    await page.evaluate(() => {
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.enableSyntheticGazeMode({ directAllowed: true });
    });

    const promoCases: { choice: 'q' | 'r' | 'b' | 'n'; expectedSan: string }[] = [
      { choice: 'q', expectedSan: 'e8=Q' },
      { choice: 'r', expectedSan: 'e8=R' },
      { choice: 'b', expectedSan: 'e8=B' },
      { choice: 'n', expectedSan: 'e8=N' },
    ];

    let ts = 1000;
    for (const { choice, expectedSan } of promoCases) {
      await page
        .getByTestId('fen-import-input')
        .fill('k7/4P3/8/8/8/8/8/4K3 w - - 0 1');
      await page.getByTestId('fen-import-btn').click();

      const e7 = await getBoxCenter(page, 'square-e7');
      const e8 = await getBoxCenter(page, 'square-e8');
      const confirm = await getBoxCenter(page, 'confirm-move-btn');

      ts = await driveGazeDwell(page, e7.x, e7.y, ts + 600, 950);
      ts = await driveGazeDwell(page, e8.x, e8.y, ts + 50, 1300);
      ts = await driveGazeDwell(page, confirm.x, confirm.y, ts + 50, 1000);

      await expect(page.getByTestId('promotion-modal')).toBeVisible();

      // Verify target change + tracking loss resets modal dwell without premature promotion
      const btn = await getBoxCenter(page, `promote-${choice}`);
      const alt = await getBoxCenter(page, choice === 'q' ? 'promote-r' : 'promote-q');
      ts = await driveGazeDwell(page, alt.x, alt.y, ts + 100, 400);
      ts = await driveGazeDwell(page, btn.x, btn.y, ts + 50, 400);
      ts = await driveGazeDwell(page, btn.x, btn.y, ts + 220, 50, 50, {
        faceDetected: false,
        landmarksValid: false,
      });
      await expect(page.getByTestId('promotion-modal')).toBeVisible();

      // Complete full dwell on the chosen promotion piece -> commits exactly 1 move
      ts = await driveGazeDwell(page, btn.x, btn.y, ts + 260, 950);
      await expect(page.getByTestId('promotion-modal')).toHaveCount(0);
      await expect(page.getByTestId('move-list')).toContainText(expectedSan);

      const plyCount = await page.locator('[data-testid="move-list"] tbody tr').count();
      expect(plyCount).toBe(1);
    }

    // Gaze Cancel on promotion modal commits 0 moves
    await page
      .getByTestId('fen-import-input')
      .fill('k7/4P3/8/8/8/8/8/4K3 w - - 0 1');
    await page.getByTestId('fen-import-btn').click();

    const e7 = await getBoxCenter(page, 'square-e7');
    const e8 = await getBoxCenter(page, 'square-e8');
    const confirm = await getBoxCenter(page, 'confirm-move-btn');
    ts = await driveGazeDwell(page, e7.x, e7.y, ts + 600, 950);
    ts = await driveGazeDwell(page, e8.x, e8.y, ts + 50, 1300);
    ts = await driveGazeDwell(page, confirm.x, confirm.y, ts + 50, 1000);

    await expect(page.getByTestId('promotion-modal')).toBeVisible();
    const cancelModalBtn = await getBoxCenter(page, 'promote-cancel');
    await driveGazeDwell(page, cancelModalBtn.x, cancelModalBtn.y, ts + 100, 950);
    await expect(page.getByTestId('promotion-modal')).toHaveCount(0);
    await expect(page.getByTestId('move-list')).toContainText('No moves played yet.');
  });

  test('8. Executes full eye-controlled move via synthetic gaze without duplicates', async ({
    page,
  }) => {
    await page.goto('/');
    await page.evaluate(() => {
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.enableSyntheticGazeMode({ directAllowed: true });
    });

    const e2 = await getBoxCenter(page, 'square-e2');
    const e4 = await getBoxCenter(page, 'square-e4');
    const confirm = await getBoxCenter(page, 'confirm-move-btn');

    let ts = 1000;
    ts = await driveGazeDwell(page, e2.x, e2.y, ts, 900);
    ts = await driveGazeDwell(page, e4.x, e4.y, ts + 50, 1300);
    await expect(page.getByTestId('confirm-move-btn')).toContainText('Confirm e2 → e4');

    await driveGazeDwell(page, confirm.x, confirm.y, ts + 50, 1400);

    await expect(page.getByTestId('move-list')).toContainText('e4');
    const state = await page.evaluate(() =>
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.getState(),
    );
    expect(state?.fen).toContain('4P3');
  });

  test('9. Resets dwell on >150ms tracking interruption, ignores normal blinks, and cancels via Cancel button', async ({
    page,
  }) => {
    await page.goto('/');
    await page.evaluate(() => {
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.enableSyntheticGazeMode({ directAllowed: true });
    });

    const e2 = await getBoxCenter(page, 'square-e2');
    const e4 = await getBoxCenter(page, 'square-e4');
    const cancel = await getBoxCenter(page, 'cancel-move-btn');

    let ts = await driveGazeDwell(page, e2.x, e2.y, 1000, 450);
    ts = await driveGazeDwell(page, 0, 0, ts + 220, 20, 50, {
      faceDetected: false,
      landmarksValid: false,
    });

    ts = await driveGazeDwell(page, e2.x, e2.y, ts + 260, 900);
    ts = await driveGazeDwell(page, e4.x, e4.y, ts + 50, 1300);
    await expect(page.getByTestId('confirm-move-btn')).toContainText('Confirm e2 → e4');

    ts = await driveGazeDwell(page, e4.x, e4.y, ts + 50, 20, 50, {
      blinkEvent: 'ordinary_blink',
    });
    await expect(page.getByTestId('move-list')).toContainText('No moves played yet.');

    await driveGazeDwell(page, cancel.x, cancel.y, ts + 100, 1000);
    await expect(page.getByTestId('confirm-move-btn')).toContainText('Confirm Move');
  });

  test('10. Completes Precision-Assistance move and Human vs Computer Opponent Worker play', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('precision-mode-toggle').check();
    await page.evaluate(() => {
      (
        window as unknown as { __GAZE_CHESS_TEST__?: SyntheticTestBridge }
      ).__GAZE_CHESS_TEST__?.enableSyntheticGazeMode({ directAllowed: false });
    });

    await expect(page.getByTestId('quadrant-overlay')).toBeVisible();
    const seQuad = await getBoxCenter(page, 'quadrant-SE');
    let ts = await driveGazeDwell(page, seQuad.x, seQuad.y, 1000, 900);

    await expect(page.getByTestId('chessboard')).toHaveAttribute('data-mode', 'precision-zoom');
    const e2Zoomed = await getBoxCenter(page, 'square-e2');
    ts = await driveGazeDwell(page, e2Zoomed.x, e2Zoomed.y, ts + 50, 1000);

    await expect(page.getByTestId('quadrant-overlay')).toBeVisible();
    const seQuad2 = await getBoxCenter(page, 'quadrant-SE');
    ts = await driveGazeDwell(page, seQuad2.x, seQuad2.y, ts + 50, 1300);

    const e4Zoomed = await getBoxCenter(page, 'square-e4');
    ts = await driveGazeDwell(page, e4Zoomed.x, e4Zoomed.y, ts + 50, 1300);

    const confirm = await getBoxCenter(page, 'confirm-move-btn');
    await driveGazeDwell(page, confirm.x, confirm.y, ts + 50, 1100);
    await expect(page.getByTestId('move-list')).toContainText('e4');

    // Switch to Human vs Engine and make a second move e7->e5? Wait: it's Black's turn now, so switching to humanColor='w' triggers engine reply for Black immediately!
    await page.getByTestId('game-mode-select').selectOption('human_vs_engine');
    await expect(page.getByTestId('game-status')).toContainText('White to move', {
      timeout: 10_000,
    });
    const cells = page.locator('[data-testid="move-list"] tbody tr td');
    await expect(cells.nth(2)).not.toBeEmpty();
  });
});

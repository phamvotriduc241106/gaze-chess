import { expect, test, type Page } from '@playwright/test';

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
): Promise<number> {
  let ts = startTs;
  const endTs = startTs + durationMs;
  while (ts <= endTs) {
    await page.evaluate(
      ({ gx, gy, t }) => {
        const bridge = (
          window as unknown as {
            __GAZE_CHESS_TEST__?: {
              injectGazePoint: (px: number, py: number, timestampMs: number) => void;
            };
          }
        ).__GAZE_CHESS_TEST__;
        bridge?.injectGazePoint(gx, gy, t);
      },
      { gx: x, gy: y, t: ts },
    );
    ts += stepMs;
  }
  return ts;
}

test.describe('GazeChess E2E Workflows', () => {
  test('1. Boots on localhost with 640x640 chessboard, dark/light themes, and zero external requests', async ({
    page,
  }) => {
    const externalUrls: string[] = [];
    const pageErrors: string[] = [];

    page.on('request', (req) => {
      const url = new URL(req.url());
      if (
        url.protocol !== 'data:' &&
        url.protocol !== 'blob:' &&
        url.hostname !== '127.0.0.1' &&
        url.hostname !== 'localhost'
      ) {
        externalUrls.push(req.url());
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'GazeChess' })).toBeVisible();

    const boardBox = await page.getByTestId('chessboard').boundingBox();
    expect(boardBox).not.toBeNull();
    expect(Math.round(boardBox!.width)).toBe(640);
    expect(Math.round(boardBox!.height)).toBe(640);

    // Theme toggle dark -> light -> dark
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    expect(externalUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('2. Operates cleanly offline when all non-localhost network requests are aborted', async ({
    page,
  }) => {
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (
        url.hostname === '127.0.0.1' ||
        url.hostname === 'localhost' ||
        url.protocol === 'data:' ||
        url.protocol === 'blob:'
      ) {
        return route.continue();
      }
      return route.abort();
    });

    await page.goto('/');
    await page.getByTestId('square-e2').click();
    await page.getByTestId('square-e4').click();
    await expect(page.getByTestId('move-list')).toContainText('1.');
    await expect(page.getByTestId('move-list')).toContainText('e4');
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

  test('4. Accepts fallback camera resolution, loads local MediaPipe worker, and toggles preview/landmarks', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            const canvas = document.createElement('canvas');
            canvas.width = 640;
            canvas.height = 480;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#222';
              ctx.fillRect(0, 0, 640, 480);
            }
            const stream = canvas.captureStream(30);
            const track = stream.getVideoTracks()[0];
            if (track) {
              Object.defineProperty(track, 'getSettings', {
                value: () => ({
                  width: 640,
                  height: 480,
                  frameRate: 30,
                  deviceId: 'mock-cam-640',
                }),
              });
            }
            return stream;
          },
          enumerateDevices: async () => [
            {
              deviceId: 'mock-cam-640',
              groupId: 'g1',
              kind: 'videoinput',
              label: 'Mock MacBook Camera',
              toJSON: () => ({}),
            },
          ],
        },
      });
    });

    await page.goto('/');
    await page.getByTestId('start-camera-btn').click();

    await expect(page.getByTestId('camera-resolution')).toContainText('640×480');
    await expect(page.getByTestId('camera-resolution')).toContainText('fallback resolution');
    await expect(page.getByTestId('open-calibration-btn')).toBeEnabled({ timeout: 15_000 });

    // Hide/show preview & landmarks independently
    await page.getByTestId('toggle-landmarks-btn').click();
    await expect(page.getByTestId('toggle-landmarks-btn')).toContainText('Show Landmarks');

    await page.getByTestId('toggle-preview-btn').click();
    await expect(page.getByTestId('camera-viewport')).toHaveClass(/camera-viewport--hidden/);

    await page.getByTestId('stop-camera-btn').click();
    await expect(page.getByTestId('start-camera-btn')).toBeVisible();
  });

  test('5. Supports manual mouse/keyboard play, flip, undo, restart, and FEN import', async ({
    page,
  }) => {
    await page.goto('/');

    // Mouse move e2 -> e4
    await page.getByTestId('square-e2').click();
    await page.getByTestId('square-e4').click();
    await expect(page.getByTestId('move-list')).toContainText('e4');

    // Flip board
    await page.getByTestId('flip-board-btn').click();
    await expect(page.getByTestId('flip-board-btn')).toContainText('black');

    // Undo move
    await page.getByTestId('undo-btn').click();
    await expect(page.getByTestId('move-list')).toContainText('No moves played yet.');

    // Import FEN
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    await page.getByTestId('fen-import-input').fill(fen);
    await page.getByTestId('fen-import-btn').click();
    await expect(page.getByTestId('game-status')).toContainText('Black to move');

    // Restart
    await page.getByTestId('restart-btn').click();
    await expect(page.getByTestId('game-status')).toContainText('White to move');
  });

  test('6. Executes pawn promotion via PromotionModal', async ({ page }) => {
    await page.goto('/');
    await page
      .getByTestId('fen-import-input')
      .fill('k7/4P3/8/8/8/8/8/4K3 w - - 0 1');
    await page.getByTestId('fen-import-btn').click();

    await page.getByTestId('square-e7').click();
    await page.getByTestId('square-e8').click();
    await expect(page.getByTestId('promotion-modal')).toBeVisible();
    await page.getByTestId('promote-r').click();

    await expect(page.getByTestId('move-list')).toContainText('e8=R');
  });

  test('7. Executes full eye-controlled move via synthetic gaze without duplicates', async ({
    page,
  }) => {
    await page.goto('/');
    await page.evaluate(() => {
      (
        window as unknown as {
          __GAZE_CHESS_TEST__?: {
            enableSyntheticGazeMode: (o?: { directAllowed?: boolean }) => void;
          };
        }
      ).__GAZE_CHESS_TEST__?.enableSyntheticGazeMode({ directAllowed: true });
    });

    const e2 = await getBoxCenter(page, 'square-e2');
    const e4 = await getBoxCenter(page, 'square-e4');
    const confirm = await getBoxCenter(page, 'confirm-move-btn');

    let ts = 1000;
    // Select e2 (>= 650 ms + EMA settle)
    ts = await driveGazeDwell(page, e2.x, e2.y, ts, 900);
    // Select e4 (>= 900 ms + EMA saccade settle)
    ts = await driveGazeDwell(page, e4.x, e4.y, ts + 50, 1300);
    await expect(page.getByTestId('confirm-move-btn')).toContainText('Confirm e2 → e4');

    // Confirm move (>= 600 ms + EMA settle) and continue hovering to verify duplicate prevention
    await driveGazeDwell(page, confirm.x, confirm.y, ts + 50, 1400);

    await expect(page.getByTestId('move-list')).toContainText('e4');
    const state = await page.evaluate(() =>
      (
        window as unknown as {
          __GAZE_CHESS_TEST__?: { getState: () => { fen: string } };
        }
      ).__GAZE_CHESS_TEST__?.getState(),
    );
    expect(state?.fen).toContain('4P3');
  });

  test('8. Resets dwell on >150ms tracking interruption, ignores normal blinks, and cancels via Cancel button', async ({
    page,
  }) => {
    await page.goto('/');
    await page.evaluate(() => {
      (
        window as unknown as {
          __GAZE_CHESS_TEST__?: {
            enableSyntheticGazeMode: (o?: { directAllowed?: boolean }) => void;
          };
        }
      ).__GAZE_CHESS_TEST__?.enableSyntheticGazeMode({ directAllowed: true });
    });

    const e2 = await getBoxCenter(page, 'square-e2');
    const e4 = await getBoxCenter(page, 'square-e4');
    const cancel = await getBoxCenter(page, 'cancel-move-btn');

    // Dwell 450 ms on e2, then interrupt tracking for 220 ms -> must NOT select e2
    let ts = await driveGazeDwell(page, e2.x, e2.y, 1000, 450);
    await page.evaluate((t) => {
      (
        window as unknown as {
          __GAZE_CHESS_TEST__?: {
            injectGazePoint: (x: number, y: number, ts: number, opts?: object) => void;
          };
        }
      ).__GAZE_CHESS_TEST__?.injectGazePoint(0, 0, t, {
        faceDetected: false,
        landmarksValid: false,
      });
    }, ts + 220);

    // Complete fresh e2 -> e4 pending move (allowing EMA settle)
    ts = await driveGazeDwell(page, e2.x, e2.y, ts + 260, 900);
    ts = await driveGazeDwell(page, e4.x, e4.y, ts + 50, 1300);
    await expect(page.getByTestId('confirm-move-btn')).toContainText('Confirm e2 → e4');

    // Normal blink must NEVER execute pending move
    await page.evaluate(
      ({ gx, gy, t }) => {
        (
          window as unknown as {
            __GAZE_CHESS_TEST__?: {
              injectGazePoint: (x: number, y: number, ts: number, opts?: object) => void;
            };
          }
        ).__GAZE_CHESS_TEST__?.injectGazePoint(gx, gy, t, {
          blinkEvent: 'ordinary_blink',
        });
      },
      { gx: e4.x, gy: e4.y, t: ts + 50 },
    );
    await expect(page.getByTestId('move-list')).toContainText('No moves played yet.');

    // Cancel via Cancel button dwell (600 ms + EMA settle)
    await driveGazeDwell(page, cancel.x, cancel.y, ts + 100, 1000);
    await expect(page.getByTestId('confirm-move-btn')).toContainText('Confirm Move');
  });

  test('9. Completes Precision-Assistance hierarchical 4-quadrant -> 4x4 enlarged square move', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('precision-mode-toggle').check();
    await page.evaluate(() => {
      (
        window as unknown as {
          __GAZE_CHESS_TEST__?: {
            enableSyntheticGazeMode: (o?: { directAllowed?: boolean }) => void;
          };
        }
      ).__GAZE_CHESS_TEST__?.enableSyntheticGazeMode({ directAllowed: false });
    });

    await expect(page.getByTestId('quadrant-overlay')).toBeVisible();
    const seQuad = await getBoxCenter(page, 'quadrant-SE');
    let ts = await driveGazeDwell(page, seQuad.x, seQuad.y, 1000, 900);

    // Enlarged 4x4 zoomed board appears with e2 square (160x160)
    await expect(page.getByTestId('chessboard')).toHaveAttribute('data-mode', 'precision-zoom');
    const e2Zoomed = await getBoxCenter(page, 'square-e2');
    ts = await driveGazeDwell(page, e2Zoomed.x, e2Zoomed.y, ts + 50, 1000);

    // Back to quadrant selection for destination
    await expect(page.getByTestId('quadrant-overlay')).toBeVisible();
    const seQuad2 = await getBoxCenter(page, 'quadrant-SE');
    ts = await driveGazeDwell(page, seQuad2.x, seQuad2.y, ts + 50, 1300);

    const e4Zoomed = await getBoxCenter(page, 'square-e4');
    ts = await driveGazeDwell(page, e4Zoomed.x, e4Zoomed.y, ts + 50, 1300);

    const confirm = await getBoxCenter(page, 'confirm-move-btn');
    await driveGazeDwell(page, confirm.x, confirm.y, ts + 50, 1100);
    await expect(page.getByTestId('move-list')).toContainText('e4');
  });

  test('10. Plays Human vs Local Computer Opponent Worker and blocks illegal moves', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('game-mode-select').selectOption('human_vs_engine');

    // Attempt illegal move e2 -> e5 manually (e5 is not highlighted/legal)
    await page.getByTestId('square-e2').click();
    await page.getByTestId('square-e5').click();
    await expect(page.getByTestId('move-list')).toContainText('No moves played yet.');

    // Play legal move e2 -> e4
    await page.getByTestId('square-e2').click();
    await page.getByTestId('square-e4').click();
    await expect(page.getByTestId('move-list')).toContainText('e4');

    // Engine worker computes Black reply cleanly
    await expect(page.getByTestId('game-status')).toContainText('White to move', {
      timeout: 10_000,
    });
    const cells = page.locator('[data-testid="move-list"] tbody tr td');
    await expect(cells.nth(2)).not.toBeEmpty();
  });
});

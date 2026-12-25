import type { BoardRect } from '../chess/GameState';

export interface GazeControlBounds {
  confirmRect: BoardRect | null;
  cancelRect: BoardRect | null;
}

export function isPointInsideRect(
  x: number,
  y: number,
  rect: BoardRect | null,
  paddingPx = 0,
): boolean {
  if (!rect || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    x >= rect.left - paddingPx &&
    x <= rect.left + rect.width + paddingPx &&
    y >= rect.top - paddingPx &&
    y <= rect.top + rect.height + paddingPx
  );
}

export function hitTestGazeControls(
  gazeX: number,
  gazeY: number,
  bounds: GazeControlBounds,
): 'confirm' | 'cancel' | null {
  if (isPointInsideRect(gazeX, gazeY, bounds.confirmRect)) {
    return 'confirm';
  }
  if (isPointInsideRect(gazeX, gazeY, bounds.cancelRect)) {
    return 'cancel';
  }
  return null;
}

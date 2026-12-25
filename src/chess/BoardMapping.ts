import type {
  BoardOrientation,
  BoardRect,
  QuadrantId,
  SquareName,
} from './GameState';

const FILES = 'abcdefgh' as const;
export const DEFAULT_SQUARE_MARGIN_FRACTION = 0.1;
export const VALIDATION_FILES = ['a', 'c', 'f', 'h'] as const;
export const VALIDATION_RANKS = [1, 3, 6, 8] as const;

export function isValidBoardRect(rect: BoardRect): boolean {
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

/**
 * Converts a visual (column, row) in [0..7]×[0..7] (top-left origin) to algebraic square.
 */
export function gridCellToSquare(
  column: number,
  row: number,
  orientation: BoardOrientation,
): SquareName {
  if (column < 0 || column > 7 || row < 0 || row > 7) {
    throw new RangeError(`Grid cell (${column}, ${row}) out of 0..7 bounds`);
  }

  const fileIndex = orientation === 'white' ? column : 7 - column;
  const rank = orientation === 'white' ? 8 - row : 1 + row;
  const file = FILES[fileIndex]!;
  return `${file}${rank}` as SquareName;
}

/**
 * Converts an algebraic square into visual (column, row) in [0..7]×[0..7].
 */
export function squareToGridCell(
  square: SquareName,
  orientation: BoardOrientation,
): { column: number; row: number } {
  const fileChar = square[0];
  const rankChar = square[1];
  const fileIndex = FILES.indexOf(fileChar ?? '');
  const rank = Number.parseInt(rankChar ?? '', 10);

  if (fileIndex < 0 || Number.isNaN(rank) || rank < 1 || rank > 8) {
    throw new Error(`Invalid square name: ${square}`);
  }

  const column = orientation === 'white' ? fileIndex : 7 - fileIndex;
  const row = orientation === 'white' ? 8 - rank : rank - 1;
  return { column, row };
}

/**
 * Maps viewport CSS coordinates (gazeX, gazeY) to a chess square using the
 * board's bounding rect. Rejects out-of-board coordinates and applies a 10%
 * interior margin per square to reduce accidental adjacent-square hits.
 */
export function mapScreenToSquare(
  gazeX: number,
  gazeY: number,
  boardRect: BoardRect,
  orientation: BoardOrientation,
  marginFraction = DEFAULT_SQUARE_MARGIN_FRACTION,
): SquareName | null {
  if (!Number.isFinite(gazeX) || !Number.isFinite(gazeY)) {
    return null;
  }
  if (!isValidBoardRect(boardRect)) {
    return null;
  }

  const relX = gazeX - boardRect.left;
  const relY = gazeY - boardRect.top;

  if (relX < 0 || relX >= boardRect.width || relY < 0 || relY >= boardRect.height) {
    return null;
  }

  const squareWidth = boardRect.width / 8;
  const squareHeight = boardRect.height / 8;

  const column = Math.floor(relX / squareWidth);
  const row = Math.floor(relY / squareHeight);

  if (column < 0 || column > 7 || row < 0 || row > 7) {
    return null;
  }

  const clampedMargin = Math.max(0, Math.min(0.45, marginFraction));
  const localX = (relX - column * squareWidth) / squareWidth;
  const localY = (relY - row * squareHeight) / squareHeight;

  if (
    localX < clampedMargin ||
    localX > 1 - clampedMargin ||
    localY < clampedMargin ||
    localY > 1 - clampedMargin
  ) {
    return null;
  }

  return gridCellToSquare(column, row, orientation);
}

/**
 * Returns the CSS pixel center of a square within the given board bounding rect.
 */
export function getSquareCenter(
  square: SquareName,
  boardRect: BoardRect,
  orientation: BoardOrientation,
): { x: number; y: number } {
  if (!isValidBoardRect(boardRect)) {
    throw new Error('BoardRect must have positive finite dimensions.');
  }
  const { column, row } = squareToGridCell(square, orientation);
  const squareWidth = boardRect.width / 8;
  const squareHeight = boardRect.height / 8;
  return {
    x: boardRect.left + (column + 0.5) * squareWidth,
    y: boardRect.top + (row + 0.5) * squareHeight,
  };
}

/**
 * Returns all 64 squares ordered top-to-bottom, left-to-right for rendering.
 */
export function getOrderedSquares(orientation: BoardOrientation): SquareName[] {
  const squares: SquareName[] = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      squares.push(gridCellToSquare(col, row, orientation));
    }
  }
  return squares;
}

/**
 * Returns the 16 independent validation square centers required by Section 7:
 * files a, c, f, h and ranks 1, 3, 6, 8.
 */
export function getValidationSquares(): SquareName[] {
  const squares: SquareName[] = [];
  for (const rank of VALIDATION_RANKS) {
    for (const file of VALIDATION_FILES) {
      squares.push(`${file}${rank}` as SquareName);
    }
  }
  return squares;
}

/**
 * Maps viewport coordinates to one of the four 16-square quadrants for
 * Precision-Assistance Mode.
 */
export function mapScreenToQuadrant(
  gazeX: number,
  gazeY: number,
  boardRect: BoardRect,
  marginFraction = 0.05,
): QuadrantId | null {
  if (!Number.isFinite(gazeX) || !Number.isFinite(gazeY) || !isValidBoardRect(boardRect)) {
    return null;
  }

  const relX = gazeX - boardRect.left;
  const relY = gazeY - boardRect.top;
  if (relX < 0 || relX >= boardRect.width || relY < 0 || relY >= boardRect.height) {
    return null;
  }

  const quadW = boardRect.width / 2;
  const quadH = boardRect.height / 2;
  const qCol = Math.floor(relX / quadW);
  const qRow = Math.floor(relY / quadH);

  const clampedMargin = Math.max(0, Math.min(0.45, marginFraction));
  const localX = (relX - qCol * quadW) / quadW;
  const localY = (relY - qRow * quadH) / quadH;

  if (
    localX < clampedMargin ||
    localX > 1 - clampedMargin ||
    localY < clampedMargin ||
    localY > 1 - clampedMargin
  ) {
    return null;
  }

  if (qRow === 0 && qCol === 0) return 'NW';
  if (qRow === 0 && qCol === 1) return 'NE';
  if (qRow === 1 && qCol === 0) return 'SW';
  return 'SE';
}

/**
 * Returns the 16 squares inside a quadrant in visual top-left to bottom-right 4×4 order.
 */
export function getQuadrantSquares(
  quadrant: QuadrantId,
  orientation: BoardOrientation,
): SquareName[] {
  const startCol = quadrant === 'NE' || quadrant === 'SE' ? 4 : 0;
  const startRow = quadrant === 'SW' || quadrant === 'SE' ? 4 : 0;
  const squares: SquareName[] = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      squares.push(gridCellToSquare(startCol + c, startRow + r, orientation));
    }
  }
  return squares;
}

/**
 * Maps viewport coordinates onto an enlarged 4×4 zoomed quadrant board
 * (e.g., 160×160 px squares on a 640×640 px board).
 */
export function mapScreenToEnlargedSquare(
  gazeX: number,
  gazeY: number,
  boardRect: BoardRect,
  quadrant: QuadrantId,
  orientation: BoardOrientation,
  marginFraction = DEFAULT_SQUARE_MARGIN_FRACTION,
): SquareName | null {
  if (!Number.isFinite(gazeX) || !Number.isFinite(gazeY) || !isValidBoardRect(boardRect)) {
    return null;
  }

  const relX = gazeX - boardRect.left;
  const relY = gazeY - boardRect.top;
  if (relX < 0 || relX >= boardRect.width || relY < 0 || relY >= boardRect.height) {
    return null;
  }

  const cellW = boardRect.width / 4;
  const cellH = boardRect.height / 4;
  const subCol = Math.floor(relX / cellW);
  const subRow = Math.floor(relY / cellH);

  if (subCol < 0 || subCol > 3 || subRow < 0 || subRow > 3) {
    return null;
  }

  const clampedMargin = Math.max(0, Math.min(0.45, marginFraction));
  const localX = (relX - subCol * cellW) / cellW;
  const localY = (relY - subRow * cellH) / cellH;

  if (
    localX < clampedMargin ||
    localX > 1 - clampedMargin ||
    localY < clampedMargin ||
    localY > 1 - clampedMargin
  ) {
    return null;
  }

  const startCol = quadrant === 'NE' || quadrant === 'SE' ? 4 : 0;
  const startRow = quadrant === 'SW' || quadrant === 'SE' ? 4 : 0;
  return gridCellToSquare(startCol + subCol, startRow + subRow, orientation);
}

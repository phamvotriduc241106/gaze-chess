import { useMemo, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  getOrderedSquares,
  getQuadrantSquares,
  squareToGridCell,
} from '../chess/BoardMapping';
import type {
  BoardOrientation,
  BoardPiece,
  GameSnapshot,
  QuadrantId,
  SquareName,
} from '../chess/GameState';
import type { SelectionSnapshot } from '../interaction/SelectionStateMachine';
import { ChessPieceSvg } from './ChessPieceSvg';

interface ChessboardProps {
  boardRef: RefObject<HTMLDivElement | null>;
  snapshot: GameSnapshot;
  orientation: BoardOrientation;
  selection: SelectionSnapshot;
  manualSelectedSource: SquareName | null;
  legalDestinations: readonly SquareName[];
  hoveredSquare: SquareName | null;
  hoveredQuadrant: QuadrantId | null;
  selectableQuadrants: readonly QuadrantId[];
  precisionAssistanceMode: boolean;
  onSquareClick: (square: SquareName) => void;
  onQuadrantClick: (quadrant: QuadrantId) => void;
  onResetQuadrant: () => void;
}

const QUADRANTS: readonly QuadrantId[] = ['NW', 'NE', 'SW', 'SE'];

function isLightSquare(square: SquareName): boolean {
  const fileIdx = 'abcdefgh'.indexOf(square[0] ?? 'a');
  const rankNum = Number.parseInt(square[1] ?? '1', 10);
  return (fileIdx + rankNum) % 2 === 1;
}

function getPieceMap(board: (BoardPiece | null)[][]): Map<SquareName, BoardPiece> {
  const map = new Map<SquareName, BoardPiece>();
  for (const row of board) {
    for (const cell of row) {
      if (cell) map.set(cell.square, cell);
    }
  }
  return map;
}

export function Chessboard({
  boardRef,
  snapshot,
  orientation,
  selection,
  manualSelectedSource,
  legalDestinations,
  hoveredSquare,
  hoveredQuadrant,
  selectableQuadrants,
  precisionAssistanceMode,
  onSquareClick,
  onQuadrantClick,
  onResetQuadrant,
}: ChessboardProps) {
  const [keyboardFocusSquare, setKeyboardFocusSquare] = useState<SquareName>('e2');

  const pieceMap = useMemo(() => getPieceMap(snapshot.board), [snapshot.board]);
  const orderedSquares = useMemo(() => getOrderedSquares(orientation), [orientation]);

  const activeSource = selection.selectedSource ?? manualSelectedSource;
  const legalDestSet = useMemo(() => new Set(legalDestinations), [legalDestinations]);

  const kingInCheckSquare = useMemo(() => {
    if (!snapshot.isCheck) return null;
    for (const piece of pieceMap.values()) {
      if (piece.type === 'k' && piece.color === snapshot.turn) {
        return piece.square;
      }
    }
    return null;
  }, [pieceMap, snapshot.isCheck, snapshot.turn]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const { column, row } = squareToGridCell(keyboardFocusSquare, orientation);
    let nextCol = column;
    let nextRow = row;

    switch (e.key) {
      case 'ArrowLeft':
        nextCol = Math.max(0, column - 1);
        break;
      case 'ArrowRight':
        nextCol = Math.min(7, column + 1);
        break;
      case 'ArrowUp':
        nextRow = Math.max(0, row - 1);
        break;
      case 'ArrowDown':
        nextRow = Math.min(7, row + 1);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        onSquareClick(keyboardFocusSquare);
        return;
      case 'Escape':
        e.preventDefault();
        onResetQuadrant();
        return;
      default:
        return;
    }

    e.preventDefault();
    const targetSq = orderedSquares[nextRow * 8 + nextCol];
    if (targetSq) {
      setKeyboardFocusSquare(targetSq);
    }
  };

  const renderSquareCell = (square: SquareName, enlarged: boolean) => {
    const piece = pieceMap.get(square);
    const isLight = isLightSquare(square);
    const isSelected = activeSource === square;
    const isLegalDest = legalDestSet.has(square);
    const isLastMove =
      snapshot.lastMove?.from === square || snapshot.lastMove?.to === square;
    const isPendingFrom = selection.pendingMove?.from === square;
    const isPendingTo = selection.pendingMove?.to === square;
    const isInCheck = kingInCheckSquare === square;
    const isGazeHovered = hoveredSquare === square;
    const isKeyboardFocused = keyboardFocusSquare === square;

    const showDwellBar =
      isGazeHovered &&
      (selection.dwellTargetKind === 'source' || selection.dwellTargetKind === 'destination') &&
      selection.dwellProgress > 0;

    const classes = [
      'chess-square',
      isLight ? 'chess-square--light' : 'chess-square--dark',
      enlarged ? 'chess-square--enlarged' : '',
      isSelected ? 'chess-square--selected' : '',
      isLegalDest ? 'chess-square--legal' : '',
      isLastMove ? 'chess-square--last-move' : '',
      isPendingFrom ? 'chess-square--pending-from' : '',
      isPendingTo ? 'chess-square--pending-to' : '',
      isInCheck ? 'chess-square--check' : '',
      isGazeHovered ? 'chess-square--gaze-hover' : '',
      isKeyboardFocused ? 'chess-square--kbd-focus' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const { column, row } = squareToGridCell(square, orientation);
    const showFileLabel = enlarged || row === 7;
    const showRankLabel = enlarged || column === 0;

    return (
      <button
        key={square}
        type="button"
        className={classes}
        data-square={square}
        data-testid={`square-${square}`}
        aria-label={`Square ${square}${piece ? ` ${piece.color === 'w' ? 'White' : 'Black'} ${piece.type}` : ''}`}
        onClick={() => {
          setKeyboardFocusSquare(square);
          onSquareClick(square);
        }}
      >
        {showRankLabel && (
          <span className="square-coord square-coord--rank">{square[1]}</span>
        )}
        {showFileLabel && (
          <span className="square-coord square-coord--file">{square[0]}</span>
        )}

        {isLegalDest && !piece && <span className="legal-dot" aria-hidden="true" />}
        {isLegalDest && piece && <span className="legal-capture-ring" aria-hidden="true" />}

        {piece && (
          <span className="piece-wrapper">
            <ChessPieceSvg type={piece.type} color={piece.color} />
          </span>
        )}

        {showDwellBar && (
          <span
            className="square-dwell-fill"
            style={{ transform: `scaleX(${selection.dwellProgress})` }}
            aria-hidden="true"
          />
        )}
      </button>
    );
  };

  // Precision-Assistance Step 2: Enlarged 4×4 zoom of active quadrant (160×160 squares)
  if (
    precisionAssistanceMode &&
    selection.precisionStep === 'square' &&
    selection.activeQuadrant
  ) {
    const quadrantSquares = getQuadrantSquares(selection.activeQuadrant, orientation);

    return (
      <div className="board-stage">
        <div className="precision-banner">
          <span>
            Precision Zoom: Quadrant <strong>{selection.activeQuadrant}</strong> (160×160 px squares)
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={onResetQuadrant}
            data-testid="precision-back-btn"
          >
            All Quadrants
          </button>
        </div>
        <div
          ref={boardRef}
          className="chessboard chessboard--enlarged"
          data-testid="chessboard"
          data-mode="precision-zoom"
          tabIndex={0}
          onKeyDown={handleKeyDown}
        >
          {quadrantSquares.map((sq) => renderSquareCell(sq, true))}
        </div>
      </div>
    );
  }

  // Standard 8×8 board, optionally overlaid with 4 selectable quadrants in Precision Step 1
  return (
    <div className="board-stage">
      <div
        ref={boardRef}
        className="chessboard"
        data-testid="chessboard"
        data-mode={precisionAssistanceMode ? 'precision-quadrant' : 'standard'}
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        {orderedSquares.map((sq) => renderSquareCell(sq, false))}

        {precisionAssistanceMode && selection.precisionStep === 'quadrant' && (
          <div className="quadrant-overlay" data-testid="quadrant-overlay">
            {QUADRANTS.map((qId) => {
              const qSquares = getQuadrantSquares(qId, orientation);
              const firstSq = qSquares[0];
              const lastSq = qSquares[qSquares.length - 1];
              const isSelectable = selectableQuadrants.includes(qId);
              const isHovered = hoveredQuadrant === qId;
              const showDwell =
                isHovered &&
                selection.dwellTargetKind === 'quadrant' &&
                selection.dwellProgress > 0;

              return (
                <button
                  key={qId}
                  type="button"
                  disabled={!isSelectable}
                  className={[
                    'quadrant-cell',
                    isSelectable ? 'quadrant-cell--selectable' : 'quadrant-cell--disabled',
                    isHovered ? 'quadrant-cell--hovered' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-testid={`quadrant-${qId}`}
                  onClick={() => onQuadrantClick(qId)}
                >
                  <span className="quadrant-badge">
                    {qId} ({firstSq}–{lastSq})
                  </span>
                  {showDwell && (
                    <span
                      className="quadrant-dwell-bar"
                      style={{ transform: `scaleX(${selection.dwellProgress})` }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

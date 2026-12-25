import type { Color, PieceSymbol, Square } from 'chess.js';

export type PieceColor = Color;
export type PieceType = PieceSymbol;
export type SquareName = Square;
export type PromotionPiece = 'q' | 'r' | 'b' | 'n';

export type BoardOrientation = 'white' | 'black';
export type GameMode = 'human_vs_human' | 'human_vs_engine';

export type GameStatus =
  | 'active'
  | 'check'
  | 'checkmate'
  | 'stalemate'
  | 'threefold_repetition'
  | 'insufficient_material'
  | 'fifty_move_rule'
  | 'draw';

export interface BoardPiece {
  square: SquareName;
  type: PieceType;
  color: PieceColor;
}

export interface MoveRecord {
  ply: number;
  moveNumber: number;
  color: PieceColor;
  from: SquareName;
  to: SquareName;
  san: string;
  lan: string;
  piece: PieceType;
  captured?: PieceType;
  promotion?: PromotionPiece;
  flags: string;
  fenAfter: string;
}

export interface GameSnapshot {
  fen: string;
  pgn: string;
  turn: PieceColor;
  status: GameStatus;
  isGameOver: boolean;
  isCheck: boolean;
  winner: PieceColor | null;
  moveNumber: number;
  halfMoveClock: number;
  history: MoveRecord[];
  lastMove: { from: SquareName; to: SquareName } | null;
  board: (BoardPiece | null)[][];
  legalDestinationsBySquare: Partial<Record<SquareName, SquareName[]>>;
}

export interface MoveExecutionResult {
  ok: boolean;
  move?: MoveRecord;
  error?: string;
}

export interface BoardRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type QuadrantId = 'NW' | 'NE' | 'SW' | 'SE';

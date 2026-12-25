import { Chess, type Move } from 'chess.js';
import type { PromotionPiece, SquareName } from './GameState';

export const PIECE_VALUES: Record<'p' | 'n' | 'b' | 'r' | 'q' | 'k', number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
};

export interface EngineSearchConfig {
  targetDepth: number;
  timeBudgetMs: number;
}

export const DEFAULT_ENGINE_CONFIG: EngineSearchConfig = {
  targetDepth: 3,
  timeBudgetMs: 500,
};

export interface EngineSearchResult {
  from: SquareName;
  to: SquareName;
  promotion?: PromotionPiece;
  san: string;
  score: number;
  completedDepth: number;
  nodesSearched: number;
  elapsedMs: number;
  timedOut: boolean;
}

// Piece-square tables (from White's perspective, rank 8 at row 0 -> rank 1 at row 7)
const PAWN_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 25, 25, 10, 5, 5,
  0, 0, 0, 20, 20, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -20, -20, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0,
];

const KNIGHT_PST = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 10, 15, 15, 10, 0, -30,
  -30, 5, 15, 20, 20, 15, 5, -30,
  -30, 0, 15, 20, 20, 15, 0, -30,
  -30, 5, 10, 15, 15, 10, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50,
];

const BISHOP_PST = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 10, 10, 5, 0, -10,
  -10, 5, 5, 10, 10, 5, 5, -10,
  -10, 0, 10, 10, 10, 10, 0, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 5, 0, 0, 0, 0, 5, -10,
  -20, -10, -10, -10, -10, -10, -10, -20,
];

const ROOK_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 10, 10, 10, 10, 10, 10, 5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  0, 0, 0, 5, 5, 0, 0, 0,
];

const QUEEN_PST = [
  -20, -10, -10, -5, -5, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 5, 5, 5, 0, -10,
  -5, 0, 5, 5, 5, 5, 0, -5,
  0, 0, 5, 5, 5, 5, 0, -5,
  -10, 5, 5, 5, 5, 5, 0, -10,
  -10, 0, 5, 0, 0, 0, 0, -10,
  -20, -10, -10, -5, -5, -10, -10, -20,
];

const KING_PST = [
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -20, -30, -30, -40, -40, -30, -30, -20,
  -10, -20, -20, -20, -20, -20, -20, -10,
  20, 20, 0, 0, 0, 0, 20, 20,
  20, 30, 10, 0, 0, 10, 30, 20,
];

const PST_MAP: Record<'p' | 'n' | 'b' | 'r' | 'q' | 'k', number[]> = {
  p: PAWN_PST,
  n: KNIGHT_PST,
  b: BISHOP_PST,
  r: ROOK_PST,
  q: QUEEN_PST,
  k: KING_PST,
};

const CHECKMATE_SCORE = 100_000;

/**
 * Evaluates the current board position from the perspective of the side to move
 * (positive = favorable for side to move).
 */
export function evaluatePosition(chess: Chess): number {
  const board = chess.board();
  let whiteScore = 0;
  let blackScore = 0;

  for (let row = 0; row < 8; row++) {
    const rankRow = board[row];
    if (!rankRow) continue;
    for (let col = 0; col < 8; col++) {
      const piece = rankRow[col];
      if (!piece) continue;

      const base = PIECE_VALUES[piece.type];
      const pst = PST_MAP[piece.type];
      const pstIndex = piece.color === 'w' ? row * 8 + col : (7 - row) * 8 + col;
      const positional = pst[pstIndex] ?? 0;

      if (piece.color === 'w') {
        whiteScore += base + positional;
      } else {
        blackScore += base + positional;
      }
    }
  }

  const perspective = chess.turn() === 'w' ? 1 : -1;
  return (whiteScore - blackScore) * perspective;
}

function scoreMoveOrdering(move: Move, preferredLan?: string): number {
  if (preferredLan && move.lan === preferredLan) {
    return 1_000_000;
  }
  let score = 0;
  if (move.captured) {
    const victim = PIECE_VALUES[move.captured];
    const attacker = PIECE_VALUES[move.piece];
    score += 10_000 + victim * 10 - attacker;
  }
  if (move.promotion) {
    score += 8_000 + PIECE_VALUES[move.promotion as 'q' | 'r' | 'b' | 'n'];
  }
  if (move.san.includes('+')) {
    score += 500;
  }
  return score;
}

function getOrderedMoves(chess: Chess, preferredLan?: string): Move[] {
  const moves = chess.moves({ verbose: true });
  moves.sort((a, b) => {
    const diff = scoreMoveOrdering(b, preferredLan) - scoreMoveOrdering(a, preferredLan);
    if (diff !== 0) return diff;
    return a.lan.localeCompare(b.lan);
  });
  return moves;
}

class SearchTimeoutError extends Error {
  constructor() {
    super('Search time budget exceeded');
  }
}

/**
 * Deterministic iterative-deepening negamax engine with alpha-beta pruning.
 * Always returns the best legal move from the last completed depth iteration,
 * or null if the position is already terminal.
 */
export function findBestMove(
  fen: string,
  config: Partial<EngineSearchConfig> = {},
): EngineSearchResult | null {
  const targetDepth = Math.max(1, config.targetDepth ?? DEFAULT_ENGINE_CONFIG.targetDepth);
  const timeBudgetMs = Math.max(10, config.timeBudgetMs ?? DEFAULT_ENGINE_CONFIG.timeBudgetMs);

  const chess = new Chess(fen);
  if (chess.isGameOver()) {
    return null;
  }

  const rootMoves = getOrderedMoves(chess);
  if (rootMoves.length === 0) {
    return null;
  }

  const startMs = performance.now();
  const deadlineMs = startMs + timeBudgetMs;
  let nodesSearched = 0;
  let timedOut = false;

  // Deterministic fallback from depth 0 ordering in case budget is tiny
  const fallbackMove = rootMoves[0]!;
  let bestCompletedMove: Move = fallbackMove;
  let bestCompletedScore = 0;
  let completedDepth = 0;

  const checkDeadline = (): void => {
    if ((nodesSearched & 127) === 0 && performance.now() >= deadlineMs) {
      throw new SearchTimeoutError();
    }
  };

  const negamax = (depth: number, alpha: number, beta: number, plyFromRoot: number): number => {
    nodesSearched++;
    checkDeadline();

    if (chess.isDrawByFiftyMoves() || chess.isInsufficientMaterial()) {
      return 0;
    }
    if (plyFromRoot <= 2 && chess.isThreefoldRepetition()) {
      return 0;
    }
    if (depth <= 0) {
      return evaluatePosition(chess);
    }

    const moves = getOrderedMoves(chess);
    if (moves.length === 0) {
      return chess.inCheck() ? -(CHECKMATE_SCORE - plyFromRoot) : 0;
    }

    let maxScore = -Infinity;
    let a = alpha;

    for (const move of moves) {
      chess.move(move);
      const score = -negamax(depth - 1, -beta, -a, plyFromRoot + 1);
      chess.undo();

      if (score > maxScore) {
        maxScore = score;
      }
      if (score > a) {
        a = score;
      }
      if (a >= beta) {
        break;
      }
    }

    return maxScore;
  };

  for (let depth = 1; depth <= targetDepth; depth++) {
    try {
      const ordered = getOrderedMoves(chess, bestCompletedMove.lan);
      let iterBestMove = ordered[0]!;
      let iterBestScore = -Infinity;
      let alpha = -Infinity;
      const beta = Infinity;

      for (const move of ordered) {
        chess.move(move);
        const score = -negamax(depth - 1, -beta, -alpha, 1);
        chess.undo();

        if (score > iterBestScore) {
          iterBestScore = score;
          iterBestMove = move;
        }
        if (score > alpha) {
          alpha = score;
        }
      }

      bestCompletedMove = iterBestMove;
      bestCompletedScore = iterBestScore;
      completedDepth = depth;
    } catch (err) {
      if (err instanceof SearchTimeoutError) {
        timedOut = true;
        break;
      }
      throw err;
    }
  }

  const elapsedMs = performance.now() - startMs;

  return {
    from: bestCompletedMove.from,
    to: bestCompletedMove.to,
    promotion: bestCompletedMove.promotion as PromotionPiece | undefined,
    san: bestCompletedMove.san,
    score: bestCompletedScore,
    completedDepth,
    nodesSearched,
    elapsedMs,
    timedOut,
  };
}

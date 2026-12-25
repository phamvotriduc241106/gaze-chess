import { Chess, type Move } from 'chess.js';
import type {
  BoardPiece,
  GameSnapshot,
  GameStatus,
  MoveExecutionResult,
  MoveRecord,
  PieceColor,
  PromotionPiece,
  SquareName,
} from './GameState';

/**
 * Wraps `chess.js` as the single authoritative source of truth for chess rules,
 * legal move validation, history, PGN export, and FEN import/export.
 */
export class ChessController {
  private chess: Chess;
  private moveHistory: MoveRecord[] = [];

  constructor(initialFen?: string) {
    this.chess = initialFen ? new Chess(initialFen) : new Chess();
  }

  public getFen(): string {
    return this.chess.fen();
  }

  public getTurn(): PieceColor {
    return this.chess.turn();
  }

  public getPgn(): string {
    return this.chess.pgn();
  }

  public getHistory(): MoveRecord[] {
    return [...this.moveHistory];
  }

  public isGameOver(): boolean {
    return this.chess.isGameOver();
  }

  public getStatus(): GameStatus {
    if (this.chess.isCheckmate()) return 'checkmate';
    if (this.chess.isStalemate()) return 'stalemate';
    if (this.chess.isThreefoldRepetition()) return 'threefold_repetition';
    if (this.chess.isInsufficientMaterial()) return 'insufficient_material';
    if (this.chess.isDrawByFiftyMoves()) return 'fifty_move_rule';
    if (this.chess.isDraw()) return 'draw';
    if (this.chess.inCheck()) return 'check';
    return 'active';
  }

  public getPieceAt(square: SquareName): BoardPiece | null {
    const piece = this.chess.get(square);
    if (!piece) return null;
    return {
      square,
      type: piece.type,
      color: piece.color,
    };
  }

  public getLegalMovesForSquare(square: SquareName): Move[] {
    if (this.chess.isGameOver()) return [];
    return this.chess.moves({ square, verbose: true });
  }

  public getLegalDestinations(square: SquareName): SquareName[] {
    const moves = this.getLegalMovesForSquare(square);
    const seen = new Set<SquareName>();
    for (const move of moves) {
      seen.add(move.to);
    }
    return Array.from(seen);
  }

  public getAllLegalMoves(): Move[] {
    if (this.chess.isGameOver()) return [];
    return this.chess.moves({ verbose: true });
  }

  public needsPromotion(from: SquareName, to: SquareName): boolean {
    const moves = this.getLegalMovesForSquare(from);
    return moves.some((m) => m.to === to && Boolean(m.promotion));
  }

  public isLegalMove(
    from: SquareName,
    to: SquareName,
    promotion?: PromotionPiece,
  ): boolean {
    const moves = this.getLegalMovesForSquare(from);
    return moves.some((m) => {
      if (m.to !== to) return false;
      if (m.promotion) {
        return promotion ? m.promotion === promotion : m.promotion === 'q';
      }
      return !promotion;
    });
  }

  public makeMove(
    from: SquareName,
    to: SquareName,
    promotion?: PromotionPiece,
  ): MoveExecutionResult {
    if (this.chess.isGameOver()) {
      return { ok: false, error: 'Game is already over.' };
    }

    const requiresPromo = this.needsPromotion(from, to);
    const resolvedPromotion = requiresPromo ? (promotion ?? 'q') : undefined;

    try {
      const move = this.chess.move(
        resolvedPromotion
          ? { from, to, promotion: resolvedPromotion }
          : { from, to },
      );

      const ply = this.moveHistory.length + 1;
      const record: MoveRecord = {
        ply,
        moveNumber: Math.ceil(ply / 2),
        color: move.color,
        from: move.from,
        to: move.to,
        san: move.san,
        lan: move.lan,
        piece: move.piece,
        captured: move.captured,
        promotion: move.promotion as PromotionPiece | undefined,
        flags: move.flags,
        fenAfter: this.chess.fen(),
      };
      this.moveHistory.push(record);
      return { ok: true, move: record };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : `Illegal move: ${from}-${to}`,
      };
    }
  }

  public undo(): MoveRecord | null {
    const undone = this.chess.undo();
    if (!undone) return null;
    return this.moveHistory.pop() ?? null;
  }

  public restart(): void {
    this.chess.reset();
    this.moveHistory = [];
  }

  public importFen(fen: string): { ok: boolean; error?: string } {
    try {
      const next = new Chess(fen.trim());
      this.chess = next;
      this.moveHistory = [];
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid FEN string.',
      };
    }
  }

  public getSnapshot(): GameSnapshot {
    const status = this.getStatus();
    const turn = this.chess.turn();
    const winner: PieceColor | null =
      status === 'checkmate' ? (turn === 'w' ? 'b' : 'w') : null;

    const rawBoard = this.chess.board();
    const board: (BoardPiece | null)[][] = rawBoard.map((row) =>
      row.map((cell) =>
        cell
          ? {
              square: cell.square,
              type: cell.type,
              color: cell.color,
            }
          : null,
      ),
    );

    const last = this.moveHistory[this.moveHistory.length - 1];
    const fenParts = this.chess.fen().split(' ');
    const halfMoveClock = Number.parseInt(fenParts[4] ?? '0', 10) || 0;

    const legalDestinationsBySquare: Partial<Record<SquareName, SquareName[]>> = {};
    if (!this.chess.isGameOver()) {
      for (const m of this.chess.moves({ verbose: true })) {
        const list = legalDestinationsBySquare[m.from] ?? [];
        if (!list.includes(m.to)) {
          list.push(m.to);
          legalDestinationsBySquare[m.from] = list;
        }
      }
    }

    return {
      fen: this.chess.fen(),
      pgn: this.chess.pgn(),
      turn,
      status,
      isGameOver: this.chess.isGameOver(),
      isCheck: this.chess.inCheck(),
      winner,
      moveNumber: this.chess.moveNumber(),
      halfMoveClock,
      history: [...this.moveHistory],
      lastMove: last ? { from: last.from, to: last.to } : null,
      board,
      legalDestinationsBySquare,
    };
  }
}

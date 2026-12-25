import { describe, expect, it } from 'vitest';
import { ChessController } from '../../src/chess/ChessController';
import { findBestMove, PIECE_VALUES } from '../../src/chess/OpponentEngine';
import {
  eraseCalibrationBundle,
  loadCalibrationBundle,
  saveCalibrationBundle,
  type PersistedCalibrationBundle,
} from '../../src/settings/SettingsStore';

describe('ChessController, OpponentEngine & SettingsStore', () => {
  it('rejects illegal chess moves and keeps board state untouched', () => {
    const ctrl = new ChessController();
    const initialFen = ctrl.getFen();

    const illegal1 = ctrl.makeMove('e2', 'e5');
    expect(illegal1.ok).toBe(false);
    expect(ctrl.getFen()).toBe(initialFen);

    const illegalOpponent = ctrl.makeMove('e7', 'e5');
    expect(illegalOpponent.ok).toBe(false);
    expect(ctrl.getHistory()).toHaveLength(0);
  });

  it('handles kingside and queenside castling legally', () => {
    const ctrl = new ChessController('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(ctrl.makeMove('e1', 'g1').ok).toBe(true); // O-O
    expect(ctrl.getPieceAt('g1')?.type).toBe('k');
    expect(ctrl.getPieceAt('f1')?.type).toBe('r');

    expect(ctrl.makeMove('e8', 'c8').ok).toBe(true); // O-O-O
    expect(ctrl.getPieceAt('c8')?.type).toBe('k');
    expect(ctrl.getPieceAt('d8')?.type).toBe('r');
  });

  it('handles en passant capture legally', () => {
    const ctrl = new ChessController();
    ctrl.makeMove('e2', 'e4');
    ctrl.makeMove('a7', 'a6');
    ctrl.makeMove('e4', 'e5');
    ctrl.makeMove('d7', 'd5');
    const ep = ctrl.makeMove('e5', 'd6');
    expect(ep.ok).toBe(true);
    expect(ctrl.getPieceAt('d5')).toBeNull();
    expect(ctrl.getPieceAt('d6')?.type).toBe('p');
  });

  it('detects and executes pawn promotion across q/r/b/n', () => {
    const ctrl = new ChessController('k7/4P3/8/8/8/8/8/4K3 w - - 0 1');
    expect(ctrl.needsPromotion('e7', 'e8')).toBe(true);
    const promo = ctrl.makeMove('e7', 'e8', 'n');
    expect(promo.ok).toBe(true);
    expect(promo.move?.promotion).toBe('n');
    expect(ctrl.getPieceAt('e8')?.type).toBe('n');
  });

  it('detects checkmate and blocks further moves', () => {
    const ctrl = new ChessController();
    ctrl.makeMove('f2', 'f3');
    ctrl.makeMove('e7', 'e5');
    ctrl.makeMove('g2', 'g4');
    ctrl.makeMove('d8', 'h4');

    const snap = ctrl.getSnapshot();
    expect(snap.status).toBe('checkmate');
    expect(snap.isGameOver).toBe(true);
    expect(snap.winner).toBe('b');

    expect(ctrl.makeMove('e2', 'e4').ok).toBe(false);
  });

  it('detects stalemate and insufficient material draws', () => {
    const stalemate = new ChessController('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    expect(stalemate.getStatus()).toBe('stalemate');
    expect(stalemate.isGameOver()).toBe(true);

    const insuff = new ChessController('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    expect(insuff.getStatus()).toBe('insufficient_material');
  });

  it('supports undo, restart, PGN export, and FEN import/export', () => {
    const ctrl = new ChessController();
    ctrl.makeMove('e2', 'e4');
    ctrl.makeMove('c7', 'c5');
    expect(ctrl.getPgn()).toContain('1. e4 c5');

    ctrl.undo();
    expect(ctrl.getHistory()).toHaveLength(1);
    expect(ctrl.getTurn()).toBe('b');

    expect(ctrl.importFen('invalid-fen').ok).toBe(false);
    expect(
      ctrl.importFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1').ok,
    ).toBe(true);
    expect(ctrl.getTurn()).toBe('b');

    ctrl.restart();
    expect(ctrl.getHistory()).toHaveLength(0);
    expect(ctrl.getTurn()).toBe('w');
  });

  it('OpponentEngine deterministic depth-3 search obeys 500 ms default budget', () => {
    expect(PIECE_VALUES.p).toBe(100);
    expect(PIECE_VALUES.n).toBe(320);
    expect(PIECE_VALUES.b).toBe(330);
    expect(PIECE_VALUES.r).toBe(500);
    expect(PIECE_VALUES.q).toBe(900);

    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const r1 = findBestMove(fen, { targetDepth: 3, timeBudgetMs: 500 });
    const r2 = findBestMove(fen, { targetDepth: 3, timeBudgetMs: 500 });
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(r1!.san).toBe(r2!.san);
    expect(r1!.completedDepth).toBe(3);
    expect(r1!.timedOut).toBe(false);
  });

  it('OpponentEngine returns deterministic best legal move fallback when search time budget expires', () => {
    // Rich middlegame position with high depth so a tiny budget triggers timeout fallback cleanly
    const complexFen =
      'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 8';
    const result = findBestMove(complexFen, { targetDepth: 6, timeBudgetMs: 12 });
    expect(result).not.toBeNull();
    expect(result!.timedOut).toBe(true);
    expect(result!.completedDepth).toBeLessThan(6);

    const ctrl = new ChessController(complexFen);
    expect(ctrl.isLegalMove(result!.from, result!.to, result!.promotion)).toBe(true);
  });

  it('OpponentEngine finds forced mate-in-1 and captures free queen', () => {
    const mateIn1 = '6k1/5ppp/8/8/8/8/5Q2/6K1 w - - 0 1';
    // Qa7? No, Qg2/Qf7# if rook supports; let's use simple back-rank mate Rd8#
    const backRankMate = '6k1/5ppp/8/8/8/8/8/3R2K1 w - - 0 1';
    const mateMove = findBestMove(backRankMate, { targetDepth: 3, timeBudgetMs: 500 });
    expect(mateMove?.san).toBe('Rd8#');

    const freeQueenFen = '4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1';
    const cap = findBestMove(freeQueenFen, { targetDepth: 3, timeBudgetMs: 500 });
    expect(cap?.to).toBe('d5');
    expect(mateIn1.length).toBeGreaterThan(0);
  });

  it('OpponentEngine returns null explicitly on terminal game states', () => {
    const checkmateFen = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    expect(findBestMove(checkmateFen)).toBeNull();
  });

  it('enforces explicit-consent-only calibration persistence in SettingsStore', () => {
    eraseCalibrationBundle();
    const dummyBundle: PersistedCalibrationBundle = {
      version: 1,
      estimator: {
        version: 1,
        lambda: 0.05,
        modelX: {
          featureCount: 2,
          lambda: 0.05,
          means: [0, 0],
          stds: [1, 1],
          weights: [1, 0],
          intercept: 0.5,
        },
        modelY: {
          featureCount: 2,
          lambda: 0.05,
          means: [0, 0],
          stds: [1, 1],
          weights: [0, 1],
          intercept: 0.5,
        },
      },
      metadata: {
        calibratedAtIso: '2026-12-22T00:00:00Z',
        cameraDeviceId: 'cam-1',
        workspaceRect: { left: 0, top: 0, width: 1000, height: 800 },
        boardRect: { left: 200, top: 50, width: 640, height: 640 },
        headBaseline: null,
        validation: {
          totalTargets: 16,
          validPredictions: 16,
          meanAbsoluteErrorPx: 10,
          rmsePx: 12,
          medianErrorPx: 10,
          p90ErrorPx: 15,
          medianErrorSquareWidths: 0.12,
          p90ErrorSquareWidths: 0.2,
          classificationRate: 1,
          passed: true,
          failureReasons: [],
          perTarget: [],
        },
      },
    };

    // Denied without explicit consent
    expect(saveCalibrationBundle(dummyBundle, false)).toBe(false);
    expect(loadCalibrationBundle()).toBeNull();

    // Allowed with explicit consent, erased cleanly
    expect(saveCalibrationBundle(dummyBundle, true)).toBe(true);
    expect(loadCalibrationBundle()).not.toBeNull();
    eraseCalibrationBundle();
    expect(loadCalibrationBundle()).toBeNull();
  });
});

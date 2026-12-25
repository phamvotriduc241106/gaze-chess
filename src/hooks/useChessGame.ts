import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChessController } from '../chess/ChessController';
import type {
  BoardOrientation,
  GameMode,
  GameSnapshot,
  PieceColor,
  PromotionPiece,
  SquareName,
} from '../chess/GameState';
import type { EngineSearchResult } from '../chess/OpponentEngine';
import type { ChessWorkerRequest, ChessWorkerResponse } from '../workers/chess.worker';

export interface PendingPromotionState {
  from: SquareName;
  to: SquareName;
  color: PieceColor;
}

/**
 * Encapsulates authoritative chess rule state (`chess.js`), manual click/keyboard
 * move selection, pawn promotion prompts, FEN import, and the off-main-thread
 * depth-3 computer opponent Web Worker.
 */
export function useChessGame(onBoardReset?: () => void) {
  const chessRef = useRef(new ChessController());
  const chessWorkerRef = useRef<Worker | null>(null);
  const chessRequestIdRef = useRef(1);

  const [gameSnapshot, setGameSnapshot] = useState<GameSnapshot>(() =>
    new ChessController().getSnapshot(),
  );
  const [gameMode, setGameMode] = useState<GameMode>('human_vs_human');
  const [humanColor, setHumanColor] = useState<PieceColor>('w');
  const [orientation, setOrientation] = useState<BoardOrientation>('white');
  const [engineThinking, setEngineThinking] = useState(false);
  const [manualSelectedSource, setManualSelectedSource] = useState<SquareName | null>(
    null,
  );
  const [pendingPromotion, setPendingPromotion] = useState<PendingPromotionState | null>(
    null,
  );
  const [moveError, setMoveError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      chessWorkerRef.current?.terminate();
      chessWorkerRef.current = null;
    };
  }, []);

  const selectableSources = useMemo<SquareName[]>(() => {
    if (gameSnapshot.isGameOver || engineThinking) return [];
    if (gameMode === 'human_vs_engine' && gameSnapshot.turn !== humanColor) return [];
    return Object.keys(gameSnapshot.legalDestinationsBySquare) as SquareName[];
  }, [gameSnapshot, engineThinking, gameMode, humanColor]);

  const requestEngineMoveIfNeeded = useCallback(
    (snap: GameSnapshot, mode: GameMode, hColor: PieceColor) => {
      if (mode !== 'human_vs_engine' || snap.isGameOver || snap.turn === hColor) {
        setEngineThinking(false);
        return;
      }
      if (typeof Worker === 'undefined') return;

      if (!chessWorkerRef.current) {
        chessWorkerRef.current = new Worker(
          new URL('../workers/chess.worker.ts', import.meta.url),
          { type: 'module' },
        );
      }

      const worker = chessWorkerRef.current;
      const reqId = chessRequestIdRef.current++;
      setEngineThinking(true);

      const onMessage = (event: MessageEvent<ChessWorkerResponse>) => {
        const msg = event.data;
        if (msg.id !== reqId) return;
        worker.removeEventListener('message', onMessage);
        setEngineThinking(false);

        if (msg.type === 'BEST_MOVE_RESULT' && msg.result) {
          const move: EngineSearchResult = msg.result;
          const res = chessRef.current.makeMove(move.from, move.to, move.promotion);
          if (res.ok) {
            setGameSnapshot(chessRef.current.getSnapshot());
          }
        } else if (msg.type === 'ERROR') {
          setMoveError(msg.error ?? 'Computer opponent error.');
        }
      };

      worker.addEventListener('message', onMessage);
      const req: ChessWorkerRequest = {
        id: reqId,
        type: 'FIND_BEST_MOVE',
        fen: snap.fen,
        config: { targetDepth: 3, timeBudgetMs: 500 },
      };
      worker.postMessage(req);
    },
    [],
  );

  const executeValidatedMove = useCallback(
    (from: SquareName, to: SquareName, promotion?: PromotionPiece): boolean => {
      if (chessRef.current.needsPromotion(from, to) && !promotion) {
        setPendingPromotion({
          from,
          to,
          color: chessRef.current.getTurn(),
        });
        return false;
      }

      const result = chessRef.current.makeMove(from, to, promotion);
      if (!result.ok) {
        setMoveError(result.error ?? 'Illegal move rejected.');
        return false;
      }

      setMoveError(null);
      setManualSelectedSource(null);
      setPendingPromotion(null);
      const nextSnap = chessRef.current.getSnapshot();
      setGameSnapshot(nextSnap);
      requestEngineMoveIfNeeded(nextSnap, gameMode, humanColor);
      return true;
    },
    [gameMode, humanColor, requestEngineMoveIfNeeded],
  );

  const handleManualSquareClick = useCallback(
    (square: SquareName) => {
      if (gameSnapshot.isGameOver || engineThinking) return;
      if (gameMode === 'human_vs_engine' && gameSnapshot.turn !== humanColor) return;

      if (manualSelectedSource === square) {
        setManualSelectedSource(null);
        return;
      }

      const activeDests = manualSelectedSource
        ? (gameSnapshot.legalDestinationsBySquare[manualSelectedSource] ?? [])
        : [];

      if (manualSelectedSource && activeDests.includes(square)) {
        executeValidatedMove(manualSelectedSource, square);
        return;
      }

      if (selectableSources.includes(square)) {
        setManualSelectedSource(square);
      } else {
        setManualSelectedSource(null);
      }
    },
    [
      engineThinking,
      executeValidatedMove,
      gameMode,
      gameSnapshot.isGameOver,
      gameSnapshot.legalDestinationsBySquare,
      gameSnapshot.turn,
      humanColor,
      manualSelectedSource,
      selectableSources,
    ],
  );

  const changeMode = useCallback(
    (mode: GameMode) => {
      setGameMode(mode);
      setManualSelectedSource(null);
      onBoardReset?.();
      requestEngineMoveIfNeeded(gameSnapshot, mode, humanColor);
    },
    [gameSnapshot, humanColor, onBoardReset, requestEngineMoveIfNeeded],
  );

  const changeHumanColor = useCallback(
    (color: PieceColor) => {
      setHumanColor(color);
      setOrientation(color === 'w' ? 'white' : 'black');
      requestEngineMoveIfNeeded(gameSnapshot, gameMode, color);
    },
    [gameMode, gameSnapshot, requestEngineMoveIfNeeded],
  );

  const undoMove = useCallback(() => {
    if (
      gameMode === 'human_vs_engine' &&
      gameSnapshot.turn === humanColor &&
      gameSnapshot.history.length >= 2
    ) {
      chessRef.current.undo();
      chessRef.current.undo();
    } else {
      chessRef.current.undo();
    }
    setManualSelectedSource(null);
    onBoardReset?.();
    setGameSnapshot(chessRef.current.getSnapshot());
  }, [gameMode, gameSnapshot.history.length, gameSnapshot.turn, humanColor, onBoardReset]);

  const restartGame = useCallback(() => {
    chessRef.current.restart();
    setManualSelectedSource(null);
    setPendingPromotion(null);
    setMoveError(null);
    onBoardReset?.();
    const nextSnap = chessRef.current.getSnapshot();
    setGameSnapshot(nextSnap);
    requestEngineMoveIfNeeded(nextSnap, gameMode, humanColor);
  }, [gameMode, humanColor, onBoardReset, requestEngineMoveIfNeeded]);

  const flipBoard = useCallback(() => {
    setOrientation((o) => (o === 'white' ? 'black' : 'white'));
  }, []);

  const importFen = useCallback(
    (fen: string): { ok: boolean; error?: string } => {
      const res = chessRef.current.importFen(fen);
      if (res.ok) {
        setManualSelectedSource(null);
        onBoardReset?.();
        const nextSnap = chessRef.current.getSnapshot();
        setGameSnapshot(nextSnap);
        requestEngineMoveIfNeeded(nextSnap, gameMode, humanColor);
      }
      return res;
    },
    [gameMode, humanColor, onBoardReset, requestEngineMoveIfNeeded],
  );

  const getCurrentFen = useCallback(() => chessRef.current.getFen(), []);

  return {
    gameSnapshot,
    gameMode,
    humanColor,
    orientation,
    engineThinking,
    manualSelectedSource,
    pendingPromotion,
    moveError,
    selectableSources,
    setManualSelectedSource,
    setPendingPromotion,
    executeValidatedMove,
    handleManualSquareClick,
    changeMode,
    changeHumanColor,
    undoMove,
    restartGame,
    flipBoard,
    importFen,
    getCurrentFen,
  };
}

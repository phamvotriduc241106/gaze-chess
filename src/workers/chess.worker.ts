import { findBestMove, type EngineSearchConfig, type EngineSearchResult } from '../chess/OpponentEngine';

export interface ChessWorkerRequest {
  id: number;
  type: 'FIND_BEST_MOVE';
  fen: string;
  config?: Partial<EngineSearchConfig>;
}

export interface ChessWorkerResponse {
  id: number;
  type: 'BEST_MOVE_RESULT' | 'ERROR';
  result?: EngineSearchResult | null;
  error?: string;
}

self.onmessage = (event: MessageEvent<ChessWorkerRequest>) => {
  const msg = event.data;
  if (msg.type !== 'FIND_BEST_MOVE') return;

  try {
    const result = findBestMove(msg.fen, msg.config);
    const response: ChessWorkerResponse = {
      id: msg.id,
      type: 'BEST_MOVE_RESULT',
      result,
    };
    self.postMessage(response);
  } catch (err) {
    const response: ChessWorkerResponse = {
      id: msg.id,
      type: 'ERROR',
      error: err instanceof Error ? err.message : 'Engine search failed.',
    };
    self.postMessage(response);
  }
};

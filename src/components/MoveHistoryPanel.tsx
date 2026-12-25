import { useState } from 'react';
import type {
  BoardOrientation,
  GameMode,
  GameSnapshot,
  PieceColor,
} from '../chess/GameState';

interface MoveHistoryPanelProps {
  snapshot: GameSnapshot;
  gameMode: GameMode;
  humanColor: PieceColor;
  orientation: BoardOrientation;
  engineThinking: boolean;
  onModeChange: (mode: GameMode) => void;
  onHumanColorChange: (color: PieceColor) => void;
  onUndo: () => void;
  onRestart: () => void;
  onFlipBoard: () => void;
  onImportFen: (fen: string) => { ok: boolean; error?: string };
}

function formatStatusLabel(snapshot: GameSnapshot, engineThinking: boolean): string {
  if (engineThinking) return 'Engine thinking…';
  const side = snapshot.turn === 'w' ? 'White' : 'Black';
  switch (snapshot.status) {
    case 'checkmate':
      return `Checkmate — ${snapshot.winner === 'w' ? 'White' : 'Black'} wins`;
    case 'stalemate':
      return 'Draw — Stalemate';
    case 'threefold_repetition':
      return 'Draw — Threefold Repetition';
    case 'insufficient_material':
      return 'Draw — Insufficient Material';
    case 'fifty_move_rule':
      return 'Draw — 50-Move Rule';
    case 'draw':
      return 'Draw';
    case 'check':
      return `${side} to move (Check!)`;
    default:
      return `${side} to move`;
  }
}

export function MoveHistoryPanel({
  snapshot,
  gameMode,
  humanColor,
  orientation,
  engineThinking,
  onModeChange,
  onHumanColorChange,
  onUndo,
  onRestart,
  onFlipBoard,
  onImportFen,
}: MoveHistoryPanelProps) {
  const [fenInput, setFenInput] = useState('');
  const [fenStatus, setFenStatus] = useState<string | null>(null);
  const [pgnCopied, setPgnCopied] = useState(false);

  const pairs: {
    moveNumber: number;
    white?: string;
    black?: string;
  }[] = [];

  for (const m of snapshot.history) {
    const idx = Math.floor((m.ply - 1) / 2);
    if (!pairs[idx]) {
      pairs[idx] = { moveNumber: idx + 1 };
    }
    if (m.color === 'w') {
      pairs[idx]!.white = m.san;
    } else {
      pairs[idx]!.black = m.san;
    }
  }

  const handleCopyPgn = async () => {
    const pgn = snapshot.pgn || '(No moves recorded)';
    try {
      await navigator.clipboard.writeText(pgn);
      setPgnCopied(true);
      setTimeout(() => setPgnCopied(false), 1800);
    } catch {
      setFenStatus(`PGN: ${pgn}`);
    }
  };

  const handleImportFen = () => {
    if (!fenInput.trim()) return;
    const res = onImportFen(fenInput);
    if (res.ok) {
      setFenStatus('FEN imported successfully.');
      setFenInput('');
    } else {
      setFenStatus(res.error ?? 'Invalid FEN.');
    }
  };

  return (
    <section className="panel" aria-label="Game Controls & Move History" data-testid="history-panel">
      <div className="panel-header">
        <h2>Match</h2>
        <span
          className={`status-pill ${snapshot.isGameOver ? 'status-pill--ended' : snapshot.isCheck ? 'status-pill--check' : ''}`}
          data-testid="game-status"
        >
          {formatStatusLabel(snapshot, engineThinking)}
        </span>
      </div>

      <div className="match-mode-grid">
        <div>
          <label className="field-label" htmlFor="game-mode-select">
            Mode
          </label>
          <select
            id="game-mode-select"
            className="select-input"
            value={gameMode}
            onChange={(e) => onModeChange(e.target.value as GameMode)}
            data-testid="game-mode-select"
          >
            <option value="human_vs_human">Human vs Human</option>
            <option value="human_vs_engine">Human vs Engine (Depth 3)</option>
          </select>
        </div>
        {gameMode === 'human_vs_engine' && (
          <div>
            <label className="field-label" htmlFor="human-color-select">
              Human Side
            </label>
            <select
              id="human-color-select"
              className="select-input"
              value={humanColor}
              onChange={(e) => onHumanColorChange(e.target.value as PieceColor)}
              data-testid="human-color-select"
            >
              <option value="w">White</option>
              <option value="b">Black</option>
            </select>
          </div>
        )}
      </div>

      <div className="button-row">
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={onUndo}
          disabled={snapshot.history.length === 0 || engineThinking}
          data-testid="undo-btn"
        >
          Undo
        </button>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={onRestart}
          data-testid="restart-btn"
        >
          Restart
        </button>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={onFlipBoard}
          data-testid="flip-board-btn"
        >
          Flip ({orientation})
        </button>
      </div>

      <div className="move-list" data-testid="move-list">
        {pairs.length === 0 ? (
          <div className="muted-text">No moves played yet.</div>
        ) : (
          <table className="move-table">
            <thead>
              <tr>
                <th>#</th>
                <th>White</th>
                <th>Black</th>
              </tr>
            </thead>
            <tbody>
              {pairs.map((row) => (
                <tr key={row.moveNumber}>
                  <td className="mono">{row.moveNumber}.</td>
                  <td className="mono">{row.white ?? ''}</td>
                  <td className="mono">{row.black ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="fen-pgn-box">
        <div className="fen-current">
          <span className="field-label">FEN</span>
          <input
            type="text"
            readOnly
            className="text-input mono"
            value={snapshot.fen}
            aria-label="Current FEN"
            data-testid="current-fen"
          />
        </div>
        <div className="fen-import-row">
          <input
            type="text"
            className="text-input mono"
            placeholder="Paste FEN to import…"
            value={fenInput}
            onChange={(e) => setFenInput(e.target.value)}
            data-testid="fen-import-input"
          />
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={handleImportFen}
            data-testid="fen-import-btn"
          >
            Load
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={handleCopyPgn}
            data-testid="export-pgn-btn"
          >
            {pgnCopied ? 'Copied PGN' : 'Copy PGN'}
          </button>
        </div>
        {fenStatus && <div className="muted-text">{fenStatus}</div>}
      </div>
    </section>
  );
}

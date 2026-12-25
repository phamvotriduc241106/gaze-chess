import type { PieceColor, PromotionPiece, SquareName } from '../chess/GameState';
import { ChessPieceSvg } from './ChessPieceSvg';

interface PromotionModalProps {
  from: SquareName;
  to: SquareName;
  color: PieceColor;
  onSelect: (piece: PromotionPiece) => void;
  onCancel: () => void;
}

const PROMOTION_OPTIONS: readonly { piece: PromotionPiece; label: string }[] = [
  { piece: 'q', label: 'Queen' },
  { piece: 'r', label: 'Rook' },
  { piece: 'b', label: 'Bishop' },
  { piece: 'n', label: 'Knight' },
];

export function PromotionModal({
  from,
  to,
  color,
  onSelect,
  onCancel,
}: PromotionModalProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="promotion-modal">
      <div className="modal-card">
        <h3>Pawn Promotion ({from} → {to})</h3>
        <p className="muted-text">Select promotion piece:</p>
        <div className="promotion-grid">
          {PROMOTION_OPTIONS.map((opt) => (
            <button
              key={opt.piece}
              type="button"
              className="promotion-choice"
              data-testid={`promote-${opt.piece}`}
              onClick={() => onSelect(opt.piece)}
            >
              <span className="promotion-icon">
                <ChessPieceSvg type={opt.piece} color={color} />
              </span>
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn--secondary" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

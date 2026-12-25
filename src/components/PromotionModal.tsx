import { useEffect, type RefObject } from 'react';
import type { PieceColor, PromotionPiece, SquareName } from '../chess/GameState';
import { ChessPieceSvg } from './ChessPieceSvg';

export type PromotionModalTarget = PromotionPiece | 'cancel';

interface PromotionModalProps {
  from: SquareName;
  to: SquareName;
  color: PieceColor;
  hoveredTarget: PromotionModalTarget | null;
  dwellProgress: number;
  buttonRefs: RefObject<Record<PromotionModalTarget, HTMLButtonElement | null>>;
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
  hoveredTarget,
  dwellProgress,
  buttonRefs,
  onSelect,
  onCancel,
}: PromotionModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const setRef = (key: PromotionModalTarget) => (el: HTMLButtonElement | null) => {
    if (buttonRefs.current) {
      buttonRefs.current[key] = el;
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="promotion-modal">
      <div className="modal-card">
        <h3>Pawn Promotion ({from} → {to})</h3>
        <p className="muted-text">Look at or click a piece to promote, or Cancel:</p>
        <div className="promotion-grid">
          {PROMOTION_OPTIONS.map((opt) => {
            const isHovered = hoveredTarget === opt.piece;
            return (
              <button
                key={opt.piece}
                ref={setRef(opt.piece)}
                type="button"
                className={[
                  'promotion-choice',
                  isHovered ? 'promotion-choice--hovered' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-testid={`promote-${opt.piece}`}
                onClick={() => onSelect(opt.piece)}
              >
                <span className="promotion-icon">
                  <ChessPieceSvg type={opt.piece} color={color} />
                </span>
                <span>{opt.label}</span>
                {isHovered && dwellProgress > 0 && (
                  <span
                    className="action-dwell-bar"
                    style={{ transform: `scaleX(${dwellProgress})` }}
                  />
                )}
              </button>
            );
          })}
        </div>
        <div className="modal-actions">
          <button
            ref={setRef('cancel')}
            type="button"
            className={[
              'btn btn--secondary promotion-cancel-btn',
              hoveredTarget === 'cancel' ? 'promotion-choice--hovered' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-testid="promote-cancel"
            onClick={onCancel}
          >
            <span>Cancel</span>
            {hoveredTarget === 'cancel' && dwellProgress > 0 && (
              <span
                className="action-dwell-bar"
                style={{ transform: `scaleX(${dwellProgress})` }}
              />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

import type { QuadrantId, SquareName } from '../chess/GameState';
import type { BlinkEventKind } from '../vision/BlinkDetector';
import { DwellDetector } from './DwellDetector';

export type SelectionPhase =
  | 'IDLE'
  | 'SOURCE_HOVER'
  | 'SOURCE_SELECTED'
  | 'DESTINATION_HOVER'
  | 'MOVE_PENDING'
  | 'CONFIRMATION'
  | 'MOVE_EXECUTED'
  | 'COOLDOWN';

export interface InteractionTimings {
  sourceSelectMs: number;
  destinationSelectMs: number;
  confirmMoveMs: number;
  cancelSelectionMs: number;
  cooldownMs: number;
}

export const DEFAULT_INTERACTION_TIMINGS: InteractionTimings = {
  sourceSelectMs: 650,
  destinationSelectMs: 900,
  confirmMoveMs: 600,
  cancelSelectionMs: 600,
  cooldownMs: 500,
};

export interface SelectionOptions {
  timings: InteractionTimings;
  /** Optional faster 2-stage mode without Confirm button (disabled by default) */
  fastTwoStageMode: boolean;
  /** Optional deliberate long-blink confirmation for pending move (disabled by default) */
  longBlinkConfirmEnabled: boolean;
  /** Hierarchical 4-quadrant -> 4x4 enlarged square mode */
  precisionAssistanceMode: boolean;
}

export const DEFAULT_SELECTION_OPTIONS: SelectionOptions = {
  timings: { ...DEFAULT_INTERACTION_TIMINGS },
  fastTwoStageMode: false,
  longBlinkConfirmEnabled: false,
  precisionAssistanceMode: false,
};

export interface SelectionFrameInput {
  timestampMs: number;
  trackingReliable: boolean;
  interruptionReset: boolean;
  paused: boolean;
  hoveredSquare: SquareName | null;
  hoveredQuadrant: QuadrantId | null;
  hoveredControl: 'confirm' | 'cancel' | null;
  blinkEvent: BlinkEventKind;
  /** Squares containing pieces of the active side that have >= 1 legal move */
  selectableSources: readonly SquareName[];
  /** Legal destination squares for the currently selected source square */
  legalDestinations: readonly SquareName[];
  /** In precision mode, quadrants containing at least one valid source or destination */
  selectableQuadrants: readonly QuadrantId[];
}

export interface PendingMovePreview {
  from: SquareName;
  to: SquareName;
}

export interface SelectionSnapshot {
  phase: SelectionPhase;
  selectedSource: SquareName | null;
  pendingMove: PendingMovePreview | null;
  activeQuadrant: QuadrantId | null;
  precisionStep: 'quadrant' | 'square';
  hoveredTargetId: string | null;
  dwellProgress: number;
  dwellTargetKind: 'source' | 'destination' | 'quadrant' | 'confirm' | 'cancel' | null;
  cooldownRemainingMs: number;
  lastExecutedMove: PendingMovePreview | null;
}

export interface SelectionStepOutput {
  snapshot: SelectionSnapshot;
  moveToExecute: PendingMovePreview | null;
  cancelled: boolean;
}

/**
 * Deterministic finite state machine driving eye-controlled chess move selection.
 * Transitions:
 *   IDLE -> SOURCE_HOVER -> SOURCE_SELECTED -> DESTINATION_HOVER
 *   -> MOVE_PENDING -> CONFIRMATION -> MOVE_EXECUTED -> COOLDOWN -> IDLE
 */
export class SelectionStateMachine {
  private options: SelectionOptions;
  private phase: SelectionPhase = 'IDLE';
  private selectedSource: SquareName | null = null;
  private pendingMove: PendingMovePreview | null = null;
  private activeQuadrant: QuadrantId | null = null;
  private precisionStep: 'quadrant' | 'square' = 'quadrant';
  private cooldownUntilMs: number | null = null;
  private lastExecutedMove: PendingMovePreview | null = null;
  private moveDispatchedForCurrentPending = false;

  private readonly dwell = new DwellDetector();

  constructor(options: Partial<SelectionOptions> = {}) {
    this.options = {
      ...DEFAULT_SELECTION_OPTIONS,
      ...options,
      timings: {
        ...DEFAULT_INTERACTION_TIMINGS,
        ...(options.timings ?? {}),
      },
    };
  }

  public getOptions(): SelectionOptions {
    return {
      ...this.options,
      timings: { ...this.options.timings },
    };
  }

  public updateOptions(next: Partial<SelectionOptions>): void {
    const prevPrecision = this.options.precisionAssistanceMode;
    this.options = {
      ...this.options,
      ...next,
      timings: {
        ...this.options.timings,
        ...(next.timings ?? {}),
      },
    };
    if (prevPrecision !== this.options.precisionAssistanceMode) {
      this.activeQuadrant = null;
      this.precisionStep = 'quadrant';
      this.dwell.reset();
    }
  }

  public reset(): void {
    this.phase = 'IDLE';
    this.selectedSource = null;
    this.pendingMove = null;
    this.activeQuadrant = null;
    this.precisionStep = 'quadrant';
    this.cooldownUntilMs = null;
    this.moveDispatchedForCurrentPending = false;
    this.dwell.reset();
  }

  public cancelSelection(): void {
    this.selectedSource = null;
    this.pendingMove = null;
    this.activeQuadrant = null;
    this.precisionStep = 'quadrant';
    this.moveDispatchedForCurrentPending = false;
    this.phase = 'IDLE';
    this.dwell.reset();
  }

  public selectQuadrantManually(quadrant: QuadrantId): void {
    if (this.phase === 'MOVE_PENDING' || this.phase === 'CONFIRMATION') {
      return;
    }
    this.activeQuadrant = quadrant;
    this.precisionStep = 'square';
    this.phase = this.selectedSource === null ? 'IDLE' : 'SOURCE_SELECTED';
    this.dwell.reset();
  }

  public getSnapshot(nowMs = 0): SelectionSnapshot {
    const cooldownRemainingMs =
      this.phase === 'COOLDOWN' && this.cooldownUntilMs !== null
        ? Math.max(0, this.cooldownUntilMs - nowMs)
        : 0;

    return {
      phase: this.phase,
      selectedSource: this.selectedSource,
      pendingMove: this.pendingMove ? { ...this.pendingMove } : null,
      activeQuadrant: this.activeQuadrant,
      precisionStep: this.precisionStep,
      hoveredTargetId: this.dwell.getCurrentTargetId(),
      dwellProgress: 0,
      dwellTargetKind: null,
      cooldownRemainingMs,
      lastExecutedMove: this.lastExecutedMove ? { ...this.lastExecutedMove } : null,
    };
  }

  private completeMoveExecution(timestampMs: number): PendingMovePreview | null {
    if (!this.pendingMove || this.moveDispatchedForCurrentPending) {
      return null;
    }
    const move = { ...this.pendingMove };
    this.moveDispatchedForCurrentPending = true;
    this.lastExecutedMove = move;
    this.phase = 'MOVE_EXECUTED';
    this.selectedSource = null;
    this.pendingMove = null;
    this.activeQuadrant = null;
    this.precisionStep = 'quadrant';
    this.dwell.reset();

    // Immediately transition to COOLDOWN for subsequent frames
    this.phase = 'COOLDOWN';
    this.cooldownUntilMs = timestampMs + this.options.timings.cooldownMs;
    return move;
  }

  public step(input: SelectionFrameInput): SelectionStepOutput {
    const {
      timestampMs,
      trackingReliable,
      interruptionReset,
      paused,
      hoveredSquare,
      hoveredQuadrant,
      hoveredControl,
      blinkEvent,
      selectableSources,
      legalDestinations,
      selectableQuadrants,
    } = input;

    // 1. Handle COOLDOWN expiry
    if (this.phase === 'COOLDOWN') {
      const remaining =
        this.cooldownUntilMs !== null ? Math.max(0, this.cooldownUntilMs - timestampMs) : 0;
      if (remaining > 0) {
        this.dwell.reset();
        return {
          snapshot: {
            phase: 'COOLDOWN',
            selectedSource: null,
            pendingMove: null,
            activeQuadrant: null,
            precisionStep: 'quadrant',
            hoveredTargetId: null,
            dwellProgress: 0,
            dwellTargetKind: null,
            cooldownRemainingMs: remaining,
            lastExecutedMove: this.lastExecutedMove,
          },
          moveToExecute: null,
          cancelled: false,
        };
      }
      this.cooldownUntilMs = null;
      this.moveDispatchedForCurrentPending = false;
      this.phase = 'IDLE';
    }

    // 2. Paused (e.g. tab hidden, calibration active, game over, engine turn)
    if (paused) {
      this.dwell.reset();
      if (this.phase === 'SOURCE_HOVER') this.phase = 'IDLE';
      if (this.phase === 'DESTINATION_HOVER') this.phase = 'SOURCE_SELECTED';
      if (this.phase === 'CONFIRMATION') this.phase = 'MOVE_PENDING';
      return {
        snapshot: this.getSnapshot(timestampMs),
        moveToExecute: null,
        cancelled: false,
      };
    }

    // 3. Tracking loss or interruption > 150 ms resets dwell accumulation (never loses selectedSource unless user cancels)
    if (!trackingReliable || interruptionReset) {
      this.dwell.reset();
      if (this.phase === 'SOURCE_HOVER') this.phase = 'IDLE';
      if (this.phase === 'DESTINATION_HOVER') this.phase = 'SOURCE_SELECTED';
      if (this.phase === 'CONFIRMATION') this.phase = 'MOVE_PENDING';
      return {
        snapshot: this.getSnapshot(timestampMs),
        moveToExecute: null,
        cancelled: false,
      };
    }

    // 4. Optional deliberate long-blink confirmation when MOVE_PENDING / CONFIRMATION
    // Ordinary blinks ('ordinary_blink') are explicitly ignored and never execute moves.
    if (
      (this.phase === 'MOVE_PENDING' || this.phase === 'CONFIRMATION') &&
      this.options.longBlinkConfirmEnabled &&
      blinkEvent === 'long_blink'
    ) {
      const executed = this.completeMoveExecution(timestampMs);
      return {
        snapshot: {
          ...this.getSnapshot(timestampMs),
          phase: executed ? 'MOVE_EXECUTED' : this.phase,
        },
        moveToExecute: executed,
        cancelled: false,
      };
    }

    // 5. Cancel control dwell (allowed whenever a source, quadrant, or pending move is active)
    const canCancel =
      this.selectedSource !== null ||
      this.pendingMove !== null ||
      this.activeQuadrant !== null;

    if (canCancel && hoveredControl === 'cancel') {
      const cancelDwell = this.dwell.update({
        targetId: 'control:cancel',
        thresholdMs: this.options.timings.cancelSelectionMs,
        timestampMs,
        trackingReliable,
        interruptionReset,
      });

      if (cancelDwell.justCompleted) {
        this.cancelSelection();
        return {
          snapshot: this.getSnapshot(timestampMs),
          moveToExecute: null,
          cancelled: true,
        };
      }

      return {
        snapshot: {
          ...this.getSnapshot(timestampMs),
          hoveredTargetId: cancelDwell.targetId,
          dwellProgress: cancelDwell.progress,
          dwellTargetKind: 'cancel',
        },
        moveToExecute: null,
        cancelled: false,
      };
    }

    // 6. MOVE_PENDING / CONFIRMATION state
    if (this.phase === 'MOVE_PENDING' || this.phase === 'CONFIRMATION') {
      if (hoveredControl === 'confirm') {
        this.phase = 'CONFIRMATION';
        const confirmDwell = this.dwell.update({
          targetId: `control:confirm:${this.pendingMove?.from ?? ''}-${this.pendingMove?.to ?? ''}`,
          thresholdMs: this.options.timings.confirmMoveMs,
          timestampMs,
          trackingReliable,
          interruptionReset,
        });

        if (confirmDwell.justCompleted) {
          const executed = this.completeMoveExecution(timestampMs);
          return {
            snapshot: {
              ...this.getSnapshot(timestampMs),
              phase: executed ? 'MOVE_EXECUTED' : this.phase,
            },
            moveToExecute: executed,
            cancelled: false,
          };
        }

        return {
          snapshot: {
            ...this.getSnapshot(timestampMs),
            hoveredTargetId: confirmDwell.targetId,
            dwellProgress: confirmDwell.progress,
            dwellTargetKind: 'confirm',
          },
          moveToExecute: null,
          cancelled: false,
        };
      }

      // Looking away from confirm/cancel resets confirm dwell back to MOVE_PENDING
      this.phase = 'MOVE_PENDING';
      this.dwell.reset();
      return {
        snapshot: this.getSnapshot(timestampMs),
        moveToExecute: null,
        cancelled: false,
      };
    }

    // 7. Precision-Assistance Mode: Quadrant selection step
    if (this.options.precisionAssistanceMode && this.precisionStep === 'quadrant') {
      if (hoveredQuadrant && selectableQuadrants.includes(hoveredQuadrant)) {
        const isSourceStage = this.selectedSource === null;
        this.phase = isSourceStage ? 'SOURCE_HOVER' : 'DESTINATION_HOVER';
        const thresholdMs = isSourceStage
          ? this.options.timings.sourceSelectMs
          : this.options.timings.destinationSelectMs;

        const qDwell = this.dwell.update({
          targetId: `quadrant:${hoveredQuadrant}:${isSourceStage ? 'src' : 'dst'}`,
          thresholdMs,
          timestampMs,
          trackingReliable,
          interruptionReset,
        });

        if (qDwell.justCompleted) {
          this.activeQuadrant = hoveredQuadrant;
          this.precisionStep = 'square';
          this.dwell.reset();
          this.phase = isSourceStage ? 'IDLE' : 'SOURCE_SELECTED';
        }

        return {
          snapshot: {
            ...this.getSnapshot(timestampMs),
            hoveredTargetId: qDwell.targetId,
            dwellProgress: qDwell.progress,
            dwellTargetKind: 'quadrant',
          },
          moveToExecute: null,
          cancelled: false,
        };
      }

      this.dwell.reset();
      this.phase = this.selectedSource === null ? 'IDLE' : 'SOURCE_SELECTED';
      return {
        snapshot: this.getSnapshot(timestampMs),
        moveToExecute: null,
        cancelled: false,
      };
    }

    // 8. Destination selection (SOURCE_SELECTED / DESTINATION_HOVER)
    if (this.selectedSource !== null) {
      if (hoveredSquare && legalDestinations.includes(hoveredSquare)) {
        this.phase = 'DESTINATION_HOVER';
        const dstDwell = this.dwell.update({
          targetId: `dst:${this.selectedSource}->${hoveredSquare}`,
          thresholdMs: this.options.timings.destinationSelectMs,
          timestampMs,
          trackingReliable,
          interruptionReset,
        });

        if (dstDwell.justCompleted) {
          this.pendingMove = {
            from: this.selectedSource,
            to: hoveredSquare,
          };
          this.moveDispatchedForCurrentPending = false;
          this.activeQuadrant = null;
          this.precisionStep = 'quadrant';
          this.dwell.reset();

          if (this.options.fastTwoStageMode) {
            const executed = this.completeMoveExecution(timestampMs);
            return {
              snapshot: {
                ...this.getSnapshot(timestampMs),
                phase: executed ? 'MOVE_EXECUTED' : this.phase,
              },
              moveToExecute: executed,
              cancelled: false,
            };
          }

          this.phase = 'MOVE_PENDING';
        }

        return {
          snapshot: {
            ...this.getSnapshot(timestampMs),
            hoveredTargetId: dstDwell.targetId,
            dwellProgress: dstDwell.progress,
            dwellTargetKind: 'destination',
          },
          moveToExecute: null,
          cancelled: false,
        };
      }

      this.phase = 'SOURCE_SELECTED';
      this.dwell.reset();
      return {
        snapshot: this.getSnapshot(timestampMs),
        moveToExecute: null,
        cancelled: false,
      };
    }

    // 9. Source selection (IDLE / SOURCE_HOVER)
    if (hoveredSquare && selectableSources.includes(hoveredSquare)) {
      this.phase = 'SOURCE_HOVER';
      const srcDwell = this.dwell.update({
        targetId: `src:${hoveredSquare}`,
        thresholdMs: this.options.timings.sourceSelectMs,
        timestampMs,
        trackingReliable,
        interruptionReset,
      });

      if (srcDwell.justCompleted) {
        this.selectedSource = hoveredSquare;
        this.activeQuadrant = null;
        this.precisionStep = 'quadrant';
        this.phase = 'SOURCE_SELECTED';
        this.dwell.reset();
      }

      return {
        snapshot: {
          ...this.getSnapshot(timestampMs),
          hoveredTargetId: srcDwell.targetId,
          dwellProgress: srcDwell.progress,
          dwellTargetKind: 'source',
        },
        moveToExecute: null,
        cancelled: false,
      };
    }

    this.phase = 'IDLE';
    this.dwell.reset();
    return {
      snapshot: this.getSnapshot(timestampMs),
      moveToExecute: null,
      cancelled: false,
    };
  }
}

import { describe, expect, it } from 'vitest';
import type { QuadrantId, SquareName } from '../../src/chess/GameState';
import { DwellDetector } from '../../src/interaction/DwellDetector';
import { hitTestGazeControls } from '../../src/interaction/GazeControls';
import {
  DEFAULT_INTERACTION_TIMINGS,
  SelectionStateMachine,
  type SelectionFrameInput,
} from '../../src/interaction/SelectionStateMachine';

function makeInput(
  overrides: Partial<SelectionFrameInput> = {},
): SelectionFrameInput {
  return {
    timestampMs: 0,
    trackingReliable: true,
    interruptionReset: false,
    paused: false,
    hoveredSquare: null,
    hoveredQuadrant: null,
    hoveredControl: null,
    blinkEvent: 'none',
    selectableSources: ['e2', 'd2', 'g1'],
    legalDestinations: ['e3', 'e4'],
    selectableQuadrants: ['NW', 'NE', 'SW', 'SE'],
    ...overrides,
  };
}

describe('SelectionStateMachine & DwellDetector', () => {
  it('executes full default state sequence IDLE -> SOURCE -> DEST -> CONFIRM -> COOLDOWN -> IDLE', () => {
    const fsm = new SelectionStateMachine();
    expect(fsm.getSnapshot().phase).toBe('IDLE');

    // 1. Source hover & selection (650 ms)
    let out = fsm.step(makeInput({ timestampMs: 1000, hoveredSquare: 'e2' }));
    expect(out.snapshot.phase).toBe('SOURCE_HOVER');
    out = fsm.step(makeInput({ timestampMs: 1650, hoveredSquare: 'e2' }));
    expect(out.snapshot.phase).toBe('SOURCE_SELECTED');
    expect(out.snapshot.selectedSource).toBe('e2');

    // 2. Destination hover & selection (900 ms)
    out = fsm.step(makeInput({ timestampMs: 1700, hoveredSquare: 'e4' }));
    expect(out.snapshot.phase).toBe('DESTINATION_HOVER');
    out = fsm.step(makeInput({ timestampMs: 2600, hoveredSquare: 'e4' }));
    expect(out.snapshot.phase).toBe('MOVE_PENDING');
    expect(out.snapshot.pendingMove).toEqual({ from: 'e2', to: 'e4' });

    // 3. Confirmation button dwell (600 ms)
    out = fsm.step(makeInput({ timestampMs: 2700, hoveredControl: 'confirm' }));
    expect(out.snapshot.phase).toBe('CONFIRMATION');
    out = fsm.step(makeInput({ timestampMs: 3300, hoveredControl: 'confirm' }));
    expect(out.snapshot.phase).toBe('MOVE_EXECUTED');
    expect(out.moveToExecute).toEqual({ from: 'e2', to: 'e4' });

    // 4. Subsequent frame enters COOLDOWN for 500 ms then returns to IDLE
    out = fsm.step(makeInput({ timestampMs: 3400, hoveredSquare: 'e2' }));
    expect(out.snapshot.phase).toBe('COOLDOWN');
    expect(out.moveToExecute).toBeNull();

    out = fsm.step(makeInput({ timestampMs: 3850, hoveredSquare: null }));
    expect(out.snapshot.phase).toBe('IDLE');
  });

  it('resets dwell timer when gaze moves rapidly between squares', () => {
    const fsm = new SelectionStateMachine();
    fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    const mid = fsm.step(makeInput({ timestampMs: 500, hoveredSquare: 'e2' }));
    expect(mid.snapshot.dwellProgress).toBeGreaterThan(0.5);

    const switched = fsm.step(makeInput({ timestampMs: 550, hoveredSquare: 'd2' }));
    expect(switched.snapshot.dwellProgress).toBe(0);
    expect(switched.snapshot.selectedSource).toBeNull();
  });

  it('resets dwell accumulation on tracking interruption > 150 ms', () => {
    const fsm = new SelectionStateMachine();
    fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 500, hoveredSquare: 'e2' }));

    const interrupted = fsm.step(
      makeInput({
        timestampMs: 700,
        hoveredSquare: 'e2',
        trackingReliable: false,
        interruptionReset: true,
      }),
    );
    expect(interrupted.snapshot.phase).toBe('IDLE');
    expect(interrupted.snapshot.dwellProgress).toBe(0);

    // Must restart full 650 ms dwell after recovery
    const resumed = fsm.step(makeInput({ timestampMs: 750, hoveredSquare: 'e2' }));
    expect(resumed.snapshot.selectedSource).toBeNull();
  });

  it('prevents duplicate move execution even if confirm gaze remains active', () => {
    const fsm = new SelectionStateMachine();
    fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 650, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 700, hoveredSquare: 'e4' }));
    fsm.step(makeInput({ timestampMs: 1600, hoveredSquare: 'e4' }));
    fsm.step(makeInput({ timestampMs: 1650, hoveredControl: 'confirm' }));

    const exec1 = fsm.step(makeInput({ timestampMs: 2250, hoveredControl: 'confirm' }));
    const exec2 = fsm.step(makeInput({ timestampMs: 2260, hoveredControl: 'confirm' }));
    const exec3 = fsm.step(makeInput({ timestampMs: 2500, hoveredControl: 'confirm' }));

    expect(exec1.moveToExecute).toEqual({ from: 'e2', to: 'e4' });
    expect(exec2.moveToExecute).toBeNull();
    expect(exec3.moveToExecute).toBeNull();
  });

  it('cancels active source or pending move via Cancel control dwell (600 ms)', () => {
    const fsm = new SelectionStateMachine();
    fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 650, hoveredSquare: 'e2' }));
    expect(fsm.getSnapshot().selectedSource).toBe('e2');

    fsm.step(makeInput({ timestampMs: 700, hoveredControl: 'cancel' }));
    const cancelled = fsm.step(makeInput({ timestampMs: 1300, hoveredControl: 'cancel' }));
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.snapshot.phase).toBe('IDLE');
    expect(cancelled.snapshot.selectedSource).toBeNull();
  });

  it('ignores non-selectable squares and illegal destinations', () => {
    const fsm = new SelectionStateMachine();
    const illegalSrc = fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e4' }));
    expect(illegalSrc.snapshot.phase).toBe('IDLE');

    fsm.step(makeInput({ timestampMs: 100, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 750, hoveredSquare: 'e2' }));

    const illegalDst = fsm.step(
      makeInput({ timestampMs: 1700, hoveredSquare: 'e5' }),
    );
    expect(illegalDst.snapshot.phase).toBe('SOURCE_SELECTED');
    expect(illegalDst.snapshot.pendingMove).toBeNull();
  });

  it('never executes a move on ordinary blinks', () => {
    const fsm = new SelectionStateMachine({ longBlinkConfirmEnabled: true });
    fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 650, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 700, hoveredSquare: 'e4' }));
    fsm.step(makeInput({ timestampMs: 1600, hoveredSquare: 'e4' }));

    const ordBlink = fsm.step(
      makeInput({ timestampMs: 1700, blinkEvent: 'ordinary_blink' }),
    );
    expect(ordBlink.moveToExecute).toBeNull();
    expect(ordBlink.snapshot.phase).toBe('MOVE_PENDING');
  });

  it('disables long-blink confirmation by default and enables it only when configured', () => {
    const defaultFsm = new SelectionStateMachine();
    expect(defaultFsm.getOptions().longBlinkConfirmEnabled).toBe(false);

    defaultFsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    defaultFsm.step(makeInput({ timestampMs: 650, hoveredSquare: 'e2' }));
    defaultFsm.step(makeInput({ timestampMs: 700, hoveredSquare: 'e4' }));
    defaultFsm.step(makeInput({ timestampMs: 1600, hoveredSquare: 'e4' }));

    const ignoredLong = defaultFsm.step(
      makeInput({ timestampMs: 1700, blinkEvent: 'long_blink' }),
    );
    expect(ignoredLong.moveToExecute).toBeNull();

    const enabledFsm = new SelectionStateMachine({ longBlinkConfirmEnabled: true });
    enabledFsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    enabledFsm.step(makeInput({ timestampMs: 650, hoveredSquare: 'e2' }));
    enabledFsm.step(makeInput({ timestampMs: 700, hoveredSquare: 'e4' }));
    enabledFsm.step(makeInput({ timestampMs: 1600, hoveredSquare: 'e4' }));

    const confirmedLong = enabledFsm.step(
      makeInput({ timestampMs: 1700, blinkEvent: 'long_blink' }),
    );
    expect(confirmedLong.moveToExecute).toEqual({ from: 'e2', to: 'e4' });
  });

  it('disables fast two-stage mode by default and executes directly when enabled', () => {
    const fsm = new SelectionStateMachine();
    expect(fsm.getOptions().fastTwoStageMode).toBe(false);

    fsm.updateOptions({ fastTwoStageMode: true });
    fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 650, hoveredSquare: 'e2' }));
    fsm.step(makeInput({ timestampMs: 700, hoveredSquare: 'e4' }));
    const fastExec = fsm.step(makeInput({ timestampMs: 1600, hoveredSquare: 'e4' }));
    expect(fastExec.moveToExecute).toEqual({ from: 'e2', to: 'e4' });
  });

  it('pauses move generation and resets hover dwell when tab is paused', () => {
    const fsm = new SelectionStateMachine();
    fsm.step(makeInput({ timestampMs: 0, hoveredSquare: 'e2' }));
    const paused = fsm.step(
      makeInput({ timestampMs: 700, hoveredSquare: 'e2', paused: true }),
    );
    expect(paused.snapshot.phase).toBe('IDLE');
    expect(paused.snapshot.selectedSource).toBeNull();
  });

  it('supports hierarchical Precision-Assistance quadrant -> 4x4 square selection', () => {
    const fsm = new SelectionStateMachine({ precisionAssistanceMode: true });
    const quadrants: QuadrantId[] = ['SE'];
    const sources: SquareName[] = ['e2'];
    const dests: SquareName[] = ['e4'];

    // Step 1: Select quadrant SE for source
    fsm.step(
      makeInput({
        timestampMs: 0,
        hoveredQuadrant: 'SE',
        selectableQuadrants: quadrants,
        selectableSources: sources,
      }),
    );
    let out = fsm.step(
      makeInput({
        timestampMs: 650,
        hoveredQuadrant: 'SE',
        selectableQuadrants: quadrants,
        selectableSources: sources,
      }),
    );
    expect(out.snapshot.precisionStep).toBe('square');
    expect(out.snapshot.activeQuadrant).toBe('SE');

    // Step 2: Select e2 in enlarged 4x4 grid
    fsm.step(
      makeInput({
        timestampMs: 700,
        hoveredSquare: 'e2',
        selectableSources: sources,
      }),
    );
    out = fsm.step(
      makeInput({
        timestampMs: 1350,
        hoveredSquare: 'e2',
        selectableSources: sources,
      }),
    );
    expect(out.snapshot.selectedSource).toBe('e2');
    expect(out.snapshot.precisionStep).toBe('quadrant');

    // Step 3: Select quadrant SE for destination
    fsm.step(
      makeInput({
        timestampMs: 1400,
        hoveredQuadrant: 'SE',
        selectableQuadrants: quadrants,
        legalDestinations: dests,
      }),
    );
    out = fsm.step(
      makeInput({
        timestampMs: 2300,
        hoveredQuadrant: 'SE',
        selectableQuadrants: quadrants,
        legalDestinations: dests,
      }),
    );
    expect(out.snapshot.precisionStep).toBe('square');

    // Step 4: Select e4 in enlarged 4x4 grid
    fsm.step(
      makeInput({
        timestampMs: 2350,
        hoveredSquare: 'e4',
        legalDestinations: dests,
      }),
    );
    out = fsm.step(
      makeInput({
        timestampMs: 3250,
        hoveredSquare: 'e4',
        legalDestinations: dests,
      }),
    );
    expect(out.snapshot.phase).toBe('MOVE_PENDING');
    expect(out.snapshot.pendingMove).toEqual({ from: 'e2', to: 'e4' });

    // Manual quadrant click preserves selected source
    fsm.reset();
    fsm.step(makeInput({ timestampMs: 0, hoveredQuadrant: 'SE', selectableQuadrants: quadrants, selectableSources: sources }));
    fsm.step(makeInput({ timestampMs: 650, hoveredQuadrant: 'SE', selectableQuadrants: quadrants, selectableSources: sources }));
    fsm.step(makeInput({ timestampMs: 700, hoveredSquare: 'e2', selectableSources: sources }));
    fsm.step(makeInput({ timestampMs: 1350, hoveredSquare: 'e2', selectableSources: sources }));
    fsm.selectQuadrantManually('NE');
    expect(fsm.getSnapshot().selectedSource).toBe('e2');
    expect(fsm.getSnapshot().activeQuadrant).toBe('NE');
    expect(fsm.getSnapshot().precisionStep).toBe('square');
  });

  it('verifies default interaction timing constants match specification', () => {
    expect(DEFAULT_INTERACTION_TIMINGS).toEqual({
      sourceSelectMs: 650,
      destinationSelectMs: 900,
      confirmMoveMs: 600,
      cancelSelectionMs: 600,
      cooldownMs: 500,
    });
  });

  it('DwellDetector fires justCompleted exactly once per dwell cycle', () => {
    const dwell = new DwellDetector();
    expect(
      dwell.update({ targetId: 'sq:e2', thresholdMs: 500, timestampMs: 0, trackingReliable: true })
        .justCompleted,
    ).toBe(false);
    expect(
      dwell.update({ targetId: 'sq:e2', thresholdMs: 500, timestampMs: 500, trackingReliable: true })
        .justCompleted,
    ).toBe(true);
    expect(
      dwell.update({ targetId: 'sq:e2', thresholdMs: 500, timestampMs: 600, trackingReliable: true })
        .justCompleted,
    ).toBe(false);
  });

  it('hitTestGazeControls distinguishes Confirm, Cancel, and out-of-bounds coordinates', () => {
    const bounds = {
      confirmRect: { left: 100, top: 700, width: 300, height: 64 },
      cancelRect: { left: 420, top: 700, width: 300, height: 64 },
    };
    expect(hitTestGazeControls(250, 732, bounds)).toBe('confirm');
    expect(hitTestGazeControls(570, 732, bounds)).toBe('cancel');
    expect(hitTestGazeControls(410, 732, bounds)).toBeNull();
  });
});

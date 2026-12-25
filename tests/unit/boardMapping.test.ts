import { describe, expect, it } from 'vitest';
import {
  getOrderedSquares,
  getQuadrantSquares,
  getSquareCenter,
  getValidationSquares,
  mapScreenToEnlargedSquare,
  mapScreenToQuadrant,
  mapScreenToSquare,
} from '../../src/chess/BoardMapping';
import type { BoardRect } from '../../src/chess/GameState';

const BOARD_640: BoardRect = { left: 100, top: 50, width: 640, height: 640 };

describe('BoardMapping', () => {
  it('maps white orientation corner and center squares accurately on 640x640 board', () => {
    expect(mapScreenToSquare(140, 90, BOARD_640, 'white')).toBe('a8');
    expect(mapScreenToSquare(700, 90, BOARD_640, 'white')).toBe('h8');
    expect(mapScreenToSquare(140, 650, BOARD_640, 'white')).toBe('a1');
    expect(mapScreenToSquare(700, 650, BOARD_640, 'white')).toBe('h1');

    // e2 center: col 4 -> 100 + 4.5*80 = 460; row 6 -> 50 + 6.5*80 = 570
    expect(mapScreenToSquare(460, 570, BOARD_640, 'white')).toBe('e2');
    // e4 center: col 4 -> 460; row 4 -> 50 + 4.5*80 = 410
    expect(mapScreenToSquare(460, 410, BOARD_640, 'white')).toBe('e4');
  });

  it('maps black orientation correctly by flipping both files and ranks', () => {
    expect(mapScreenToSquare(140, 90, BOARD_640, 'black')).toBe('h1');
    expect(mapScreenToSquare(700, 90, BOARD_640, 'black')).toBe('a1');
    expect(mapScreenToSquare(140, 650, BOARD_640, 'black')).toBe('h8');
    expect(mapScreenToSquare(700, 650, BOARD_640, 'black')).toBe('a8');
  });

  it('rejects coordinates outside the board boundary without clamping', () => {
    expect(mapScreenToSquare(99, 90, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(740, 90, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(140, 49, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(140, 690, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(Number.NaN, 100, BOARD_640, 'white')).toBeNull();
  });

  it('applies 10% interior square boundary margin to prevent accidental edge hits', () => {
    // a8 spans x=[100, 180), y=[50, 130). 10% margin is 8px -> active x=[108..172], y=[58..122]
    expect(mapScreenToSquare(104, 90, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(176, 90, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(140, 54, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(140, 126, BOARD_640, 'white')).toBeNull();
    expect(mapScreenToSquare(110, 60, BOARD_640, 'white')).toBe('a8');
  });

  it('supports resized 480x480 boards and arbitrary viewport offsets cleanly', () => {
    const board480: BoardRect = { left: 20, top: 30, width: 480, height: 480 };
    const e4Center = getSquareCenter('e4', board480, 'white');
    expect(mapScreenToSquare(e4Center.x, e4Center.y, board480, 'white')).toBe('e4');
  });

  it('round-trips all 64 squares through getSquareCenter and mapScreenToSquare in both orientations', () => {
    for (const orientation of ['white', 'black'] as const) {
      const squares = getOrderedSquares(orientation);
      expect(squares).toHaveLength(64);
      for (const sq of squares) {
        const center = getSquareCenter(sq, BOARD_640, orientation);
        expect(mapScreenToSquare(center.x, center.y, BOARD_640, orientation)).toBe(sq);
      }
    }
  });

  it('generates the exact 16 validation squares (a,c,f,h x 1,3,6,8)', () => {
    const val = getValidationSquares();
    expect(val).toHaveLength(16);
    expect(val).toEqual([
      'a1', 'c1', 'f1', 'h1',
      'a3', 'c3', 'f3', 'h3',
      'a6', 'c6', 'f6', 'h6',
      'a8', 'c8', 'f8', 'h8',
    ]);
  });

  it('maps quadrants and 160x160 enlarged precision squares accurately', () => {
    // SE quadrant in white orientation holds files e-h, ranks 4-1
    const q = mapScreenToQuadrant(580, 530, BOARD_640);
    expect(q).toBe('SE');

    const seSquares = getQuadrantSquares('SE', 'white');
    expect(seSquares).toHaveLength(16);
    expect(seSquares[0]).toBe('e4');
    expect(seSquares[15]).toBe('h1');

    // Top-left cell of SE zoomed 4x4 board (160x160 cell at x=[100..260], y=[50..210]) -> e4
    expect(
      mapScreenToEnlargedSquare(180, 130, BOARD_640, 'SE', 'white'),
    ).toBe('e4');
    // Bottom-right cell -> h1
    expect(
      mapScreenToEnlargedSquare(660, 610, BOARD_640, 'SE', 'white'),
    ).toBe('h1');
  });
});

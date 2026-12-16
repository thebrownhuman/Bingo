import { describe, expect, it } from 'vitest';
import { WIN_PATTERNS, WinPattern } from '../types';
import { goalOf, hasWonPattern, isPatternGame, isWinPattern, patternCells, patternOf, progressOn, storedPattern, winRule } from './win.pattern';
import { boardLines } from './board.util';

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);
const ID36 = Array.from({ length: 36 }, (_, i) => i + 1);

/** The pattern drawn as rows of # and . (the cells pinned exactly). */
function draw(pattern: WinPattern, size: 5 | 6): string[] {
  const cells = new Set(patternCells(pattern, size));
  return Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => (cells.has(r * size + c) ? '#' : '.')).join(''));
}

describe('pattern cells', () => {
  it('5x5 shapes', () => {
    expect(draw('corners', 5)).toEqual(['#...#', '.....', '.....', '.....', '#...#']);
    expect(draw('x', 5)).toEqual(['#...#', '.#.#.', '..#..', '.#.#.', '#...#']);
    expect(draw('plus', 5)).toEqual(['..#..', '..#..', '#####', '..#..', '..#..']);
    expect(draw('frame', 5)).toEqual(['#####', '#...#', '#...#', '#...#', '#####']);
    expect(patternCells('full', 5)).toHaveLength(25);
  });

  it('6x6 shapes: X has no centre, Plus is the two middle rows and columns', () => {
    expect(draw('corners', 6)).toEqual(['#....#', '......', '......', '......', '......', '#....#']);
    expect(draw('x', 6)).toEqual(['#....#', '.#..#.', '..##..', '..##..', '.#..#.', '#....#']);
    expect(draw('plus', 6)).toEqual(['..##..', '..##..', '######', '######', '..##..', '..##..']);
    expect(draw('frame', 6)).toEqual(['######', '#....#', '#....#', '#....#', '#....#', '######']);
    expect(patternCells('full', 6)).toHaveLength(36);
  });

  it('goals: every pattern cell, or the classic line count', () => {
    const goals = (size: 5 | 6) => WIN_PATTERNS.map((p) => goalOf(size, p));
    // classic, corners, x, plus, frame, full
    expect(goals(5)).toEqual([5, 4, 9, 9, 16, 25]);
    expect(goals(6)).toEqual([6, 4, 12, 20, 20, 36]);
  });

  it('classic rule is the board lines, unchanged', () => {
    expect(winRule(5).lines).toBe(boardLines(5));
    expect(winRule(6, 'classic').need).toBe(6);
  });
});

describe('progress and wins', () => {
  it('counts pattern cells marked; wins only on the whole pattern', () => {
    // Corners of the identity board: 1, 5, 21, 25.
    expect(progressOn(ID25, [1, 5, 21], 'corners')).toBe(3);
    expect(hasWonPattern(ID25, [1, 5, 21], 'corners')).toBe(false);
    expect(hasWonPattern(ID25, [1, 5, 21, 25], 'corners')).toBe(true);
    // A full row is a classic line, but nothing for corners beyond its two ends.
    expect(progressOn(ID25, [1, 2, 3, 4, 5], 'corners')).toBe(2);
    expect(progressOn(ID25, [1, 2, 3, 4, 5], 'classic')).toBe(1);
  });

  it('6x6 corners: 1, 6, 31, 36', () => {
    expect(hasWonPattern(ID36, [1, 6, 31, 36], 'corners')).toBe(true);
    expect(hasWonPattern(ID36, [1, 6, 31], 'corners')).toBe(false);
  });

  it('full house needs every number', () => {
    expect(hasWonPattern(ID25, ID25.slice(0, 24), 'full')).toBe(false);
    expect(hasWonPattern(ID25, ID25, 'full')).toBe(true);
  });

  it('classic is the default everywhere', () => {
    expect(progressOn(ID25, [1, 2, 3, 4, 5])).toBe(1);
    expect(goalOf(5)).toBe(5);
  });
});

describe('settings helpers', () => {
  it('reads missing or unknown as classic, stores classic as nothing', () => {
    expect(patternOf(undefined)).toBe('classic');
    expect(patternOf({})).toBe('classic');
    expect(patternOf({ pattern: 'frame' })).toBe('frame');
    expect(patternOf({ pattern: 'nope' as never })).toBe('classic');
    expect(isPatternGame({ pattern: 'x' })).toBe(true);
    expect(isPatternGame({})).toBe(false);
    expect(storedPattern('classic')).toEqual({});
    expect(storedPattern('plus')).toEqual({ pattern: 'plus' });
    expect(isWinPattern('full')).toBe(true);
    expect(isWinPattern('diamond')).toBe(false);
  });
});

import { completedLines } from './game-rules';
import { PublicPlayer } from './models';
import { RivalWatch, newLines, oneAway, rivalsClose } from './edge-effects';

/** 1..25 in reading order: row r holds 5r+1..5r+5. */
const LAYOUT = Array.from({ length: 25 }, (_, i) => i + 1);
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
/** Rows 1 and 2, columns 1 and 2: four lines, and 13 would finish the anti-diagonal (5, 9, 13, 17, 21). */
const FOUR_LINES = [...range(1, 10), 11, 16, 21, 12, 17, 22];

const player = (userId: string, linesCompleted: number, over: Partial<PublicPlayer> = {}): PublicPlayer => ({
  userId,
  displayName: userId.toUpperCase(),
  role: 'player',
  ready: true,
  connected: true,
  away: false,
  linesCompleted,
  quit: false,
  ...over,
});

describe('oneAway', () => {
  it('finds the one number that would give BINGO, its line and its cell', () => {
    expect(completedLines(LAYOUT, FOUR_LINES).length).toBe(4);
    expect(oneAway(LAYOUT, FOUR_LINES)).toEqual({ numbers: [13], cells: [4, 8, 12, 16, 20], keys: [12] });
  });

  it('lists every finishing number when several would do it', () => {
    const found = oneAway(LAYOUT, range(1, 20))!;
    expect(found.numbers).toEqual([21, 22, 23, 24, 25]);
    expect(found.keys).toEqual([20, 21, 22, 23, 24]);
  });

  it('works on a shuffled board', () => {
    const shuffled = [...LAYOUT].reverse(); // 25 at index 0
    const called = FOUR_LINES.map((n) => 26 - n);
    expect(oneAway(shuffled, called)!.numbers).toEqual([13]);
  });

  it('is null when two numbers short, when already won, and for an incomplete board', () => {
    expect(oneAway(LAYOUT, range(1, 10))).toBeNull();
    expect(oneAway(LAYOUT, [])).toBeNull();
    expect(oneAway(LAYOUT, range(1, 25))).toBeNull();
    expect(oneAway(LAYOUT, [...FOUR_LINES, 13])).toBeNull();
    expect(oneAway([1, 2, 3], FOUR_LINES)).toBeNull();
    expect(oneAway([...LAYOUT.slice(0, 24), null], FOUR_LINES)).toBeNull();
  });
});

describe('newLines', () => {
  it('returns only the lines that were not complete before', () => {
    const before = completedLines(LAYOUT, range(1, 5));
    const after = completedLines(LAYOUT, range(1, 10));
    expect(newLines(before, after).map((l) => l.cells)).toEqual([[5, 6, 7, 8, 9]]);
    expect(newLines(after, after)).toEqual([]);
  });
});

describe('rivals', () => {
  it('counts other players still in on exactly 4 lines', () => {
    const players = [player('me', 4), player('ben', 4), player('cy', 3), player('dee', 4, { quit: true })];
    expect(rivalsClose(players, 'me').map((p) => p.userId)).toEqual(['ben']);
  });

  it('tells each rival once per game, and again in the next game', () => {
    const watch = new RivalWatch();
    expect(watch.update('ROOM', [player('me', 1), player('ben', 3)], 'me')).toEqual([]);
    expect(watch.update('ROOM', [player('me', 1), player('ben', 4)], 'me').map((p) => p.userId)).toEqual(['ben']);
    expect(watch.update('ROOM', [player('me', 2), player('ben', 4)], 'me')).toEqual([]);
    expect(watch.update('ROOM', [player('me', 2), player('ben', 4), player('cy', 4)], 'me').map((p) => p.userId)).toEqual(['cy']);
    // Game over, then a new game in the same room.
    expect(watch.update(null, [player('me', 2), player('ben', 4)], 'me')).toEqual([]);
    expect(watch.update('ROOM', [player('me', 0), player('ben', 0)], 'me')).toEqual([]);
    expect(watch.update('ROOM', [player('me', 0), player('ben', 4)], 'me').map((p) => p.userId)).toEqual(['ben']);
  });

  it('does not announce someone already on 4 lines when the game is first seen (reload)', () => {
    const watch = new RivalWatch();
    expect(watch.update('ROOM', [player('me', 1), player('ben', 4)], 'me')).toEqual([]);
    expect(watch.update('ROOM', [player('me', 2), player('ben', 4)], 'me')).toEqual([]);
  });
});

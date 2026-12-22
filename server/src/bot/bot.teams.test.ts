import { describe, expect, it } from 'vitest';
import { BotView, Level, chooseCall, seededRng, shuffleWith, teammateLayouts, teammatesOf } from './bot.strategy';
import { countCompletedLines } from '../game/board.util';
import { TeamSeat, simulateTeamGame } from './bot.sim';

/**
 * Team-aware bots: a seat that sees its teammates' boards (`yourTeammates`)
 * plays for the team. A number that finishes a teammate's board wins, and a
 * teammate is no threat. Levels that model opponents (hard, lethal) do this;
 * easy and normal play their own board only.
 */

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);
/** On the identity board: rows 1-3 and column 4. 25 then finishes it (column 5 and a diagonal), 17 too (column 2). */
const CALLED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24];
const FINISHERS = [17, 25];
const LEFT = ID25.filter((n) => !CALLED.includes(n));

/** A board that no number left finishes. */
function quiet(seed: number): number[] {
  let s = seed;
  let board = shuffleWith([...ID25], seededRng(s));
  while (LEFT.some((n) => countCompletedLines(board, [...CALLED, n]) >= 5)) board = shuffleWith([...ID25], seededRng(++s));
  return board;
}
const ME = quiet(1);
const THEM = quiet(50);

const calls = CALLED.map((number, i) => ({ number, byUserId: ['me', 'opp', 'mate', 'opp2'][i % 4] }));
const lines = (layout: readonly number[]) => countCompletedLines([...layout], CALLED);

/** A 2v2 from my seat: my teammate holds the identity board (one call from winning). */
function view(opts: { aware: boolean; blind?: boolean; mateBoard?: number[] }): BotView {
  const boards: Record<string, number[]> = { me: ME, opp: THEM, mate: opts.mateBoard ?? ID25, opp2: quiet(90) };
  const team: Record<string, 'red' | 'blue'> = { me: 'red', mate: 'red', opp: 'blue', opp2: 'blue' };
  return {
    yourLayout: ME,
    calledNumbers: CALLED,
    calls,
    players: Object.keys(boards).map((userId) => ({
      userId,
      linesCompleted: opts.blind && team[userId] !== 'red' ? null : lines(boards[userId]),
      quit: false,
      ...(opts.aware ? { team: team[userId] } : {}),
    })),
    ...(opts.aware ? { yourTeammates: [{ userId: 'mate', layout: boards.mate }] } : {}),
  };
}

describe('team-aware bots', () => {
  for (const level of ['hard', 'lethal'] as Level[]) {
    it(`${level}: calls the number that finishes a teammate's board (it wins for the team)`, () => {
      for (let seed = 1; seed <= 5; seed++) expect(FINISHERS).toContain(chooseCall(view({ aware: true }), 'me', level, seededRng(seed)));
    });

    it(`${level}: in Blind teams too, with the other team's counts hidden`, () => {
      for (let seed = 1; seed <= 5; seed++) expect(FINISHERS).toContain(chooseCall(view({ aware: true, blind: true }), 'me', level, seededRng(seed)));
    });

    it(`${level}: without teams the same board is an opponent's, and its finishing numbers are avoided`, () => {
      for (let seed = 1; seed <= 5; seed++) expect(FINISHERS).not.toContain(chooseCall(view({ aware: false }), 'me', level, seededRng(seed)));
    });
  }

  it("ignores a 'teammate' board for a seat on the other team, or one that is not a full board of the bot's size", () => {
    const v = view({ aware: true });
    expect(teammatesOf(v, 'me')).toEqual(['mate']);
    expect(teammateLayouts(v, 'me')).toEqual([ID25]);
    const leaked: BotView = { ...v, yourTeammates: [{ userId: 'opp', layout: THEM }] };
    expect(teammateLayouts(leaked, 'me')).toEqual([]);
    const partial: BotView = { ...v, yourTeammates: [{ userId: 'mate', layout: [...ID25.slice(0, 24), null] }] };
    expect(teammateLayouts(partial, 'me')).toEqual([]);
    const wrongSize: BotView = { ...v, yourTeammates: [{ userId: 'mate', layout: Array.from({ length: 36 }, (_, i) => i + 1) }] };
    expect(teammateLayouts(wrongSize, 'me')).toEqual([]);
  });

  it('outside teams (no team labels) every level picks exactly as before', () => {
    // A seat with team labels but no teammate on its side plays its own board like before too.
    // The clock is pinned: on a busy machine Lethal's time budget would cut the two searches at different depths.
    const pinned = { now: () => 0 };
    for (const level of ['easy', 'normal', 'hard', 'lethal'] as Level[]) {
      for (let seed = 1; seed <= 6; seed++) {
        const plain = view({ aware: false });
        const labelled: BotView = { ...plain, players: plain.players.map((p, i) => ({ ...p, team: i === 0 ? 'red' : 'blue' })) };
        expect(chooseCall(labelled, 'me', level, seededRng(seed), pinned)).toBe(chooseCall(plain, 'me', level, seededRng(seed), pinned));
      }
    }
  });

  it('a teams sim game ends with one team (or a draw) on both sizes, Blind or not', () => {
    const rng = seededRng(4);
    for (const size of [5, 6] as const) {
      for (const blind of [false, true]) {
        const seats: TeamSeat[] = [
          { level: 'hard', team: 'red', aware: true },
          { level: 'lethal', team: 'blue', aware: false },
          { level: 'lethal', team: 'red', aware: true },
          { level: 'hard', team: 'blue', aware: false },
        ];
        const r = simulateTeamGame(seats, rng, { size, blind, lethal: { budgetMs: Infinity, maxSamples: 30 } });
        expect(r.red + r.blue).toBe(1);
        expect(r.calls).toBeGreaterThanOrEqual(size === 5 ? 16 : 24);
      }
    }
  });
});

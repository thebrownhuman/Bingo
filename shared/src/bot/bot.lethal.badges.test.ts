import { describe, expect, it } from 'vitest';
import { countCompletedLines } from '../game/board.util';
import type { BoardSize } from '../types';
import { chooseLethalCall } from './bot.lethal';
import { BotView, Level, chooseLayout, exploitLineSets, linesOn, seededRng, shuffleWith, uncalledNumbers } from './bot.strategy';

/** A clock that never moves, so the time budget never cuts sampling short. */
const frozen = { now: () => 0 };

const linesToWin = (size: BoardSize) => (size === 5 ? 5 : 6);

interface NearWin {
  view: BotView;
  /** The one number that finishes the other bot's board. */
  hole: number;
  botLayout: number[];
}

/**
 * Lethal ('me') against one other seat, which arranged an 'exploit' board
 * (1..k on a smallest line set, as every bot does) and is one number short
 * of it: every number of 1..k but `hole` is called. Lethal's own board is
 * random and can't win on the next call. Only the view is lethal's: the
 * other board stays hidden.
 */
function nearWin(seed: number, size: BoardSize, other: { level: Level } | null, extra: Partial<BotView> = {}, blind = false): NearWin | null {
  const rng = seededRng(seed);
  const k = exploitLineSets(size)[0].length;
  const botLayout = chooseLayout(rng, 'exploit', size);
  const mine = chooseLayout(rng, 'random', size);
  const hole = 1 + Math.floor(rng() * k);
  const early = Array.from({ length: k }, (_, i) => i + 1).filter((n) => n !== hole);
  const called = shuffleWith(early, rng);
  if (uncalledNumbers(called, size).some((n) => countCompletedLines(mine, [...called, n]) >= linesToWin(size))) return null;
  const calls = called.map((number, i) => ({ number, byUserId: i % 2 === 0 ? 'me' : 'b1' }));
  const view: BotView = {
    yourLayout: mine,
    calledNumbers: called,
    calls,
    players: [
      { userId: 'me', linesCompleted: linesOn(mine, called), quit: false, bot: { level: 'lethal' } },
      { userId: 'b1', linesCompleted: blind ? null : linesOn(botLayout, called), quit: false, bot: other },
    ],
    ...extra,
  };
  return { view, hole, botLayout };
}

function positions(size: BoardSize, other: { level: Level } | null, count: number, extra: Partial<BotView> = {}, blind = false): NearWin[] {
  const out: NearWin[] = [];
  for (let seed = 1; out.length < count; seed++) {
    const p = nearWin(seed, size, other, extra, blind);
    if (p) out.push(p);
  }
  return out;
}

describe('lethal models the board style a bot badge reveals', () => {
  for (const size of [5, 6] as BoardSize[]) {
    it(`never hands a hard bot its winning number on ${size}x${size}`, () => {
      for (const [i, p] of positions(size, { level: 'hard' }, 30).entries()) {
        // The hole really is that bot's winning number.
        expect(linesOn(p.botLayout, [...p.view.calledNumbers, p.hole])).toBeGreaterThanOrEqual(linesToWin(size));
        expect(chooseLethalCall(p.view, 'me', seededRng(i), frozen)).not.toBe(p.hole);
      }
    });
  }

  it('reads the line set from the badge alone, also in a Blind game where the counts are hidden', () => {
    for (const [i, p] of positions(5, { level: 'normal' }, 30, {}, true).entries()) {
      expect(chooseLethalCall(p.view, 'me', seededRng(i), frozen)).not.toBe(p.hole);
    }
  });

  it('without the badge (or with badges switched off) it has no such knowledge', () => {
    // A person's board is a random arrangement as far as anyone can tell, so the hole is
    // just another number: over many positions lethal sometimes calls it.
    let person = 0;
    let off = 0;
    for (const [i, p] of positions(5, null, 60).entries()) {
      if (chooseLethalCall(p.view, 'me', seededRng(i), frozen) === p.hole) person++;
    }
    for (const [i, p] of positions(5, { level: 'hard' }, 60).entries()) {
      if (chooseLethalCall(p.view, 'me', seededRng(i), { ...frozen, badges: false }) === p.hole) off++;
    }
    expect(person).toBeGreaterThan(0);
    expect(off).toBeGreaterThan(0);
  });

  it('an easy bot arranges its board the same way, so its hole is avoided too', () => {
    for (const [i, p] of positions(5, { level: 'easy' }, 20).entries()) {
      expect(chooseLethalCall(p.view, 'me', seededRng(i), frozen)).not.toBe(p.hole);
    }
  });

  it('a teammate bot is no rival: with its board on screen, its last number wins for the team', () => {
    for (const [i, p] of positions(5, { level: 'hard' }, 20).entries()) {
      const view: BotView = {
        ...p.view,
        players: p.view.players.map((pl) => ({ ...pl, team: 'red' as const })),
        yourTeammates: [{ userId: 'b1', layout: p.botLayout }],
      };
      expect(chooseLethalCall(view, 'me', seededRng(i), frozen)).toBe(p.hole);
    }
  });

  it('in a teams game it still avoids the other team bot’s winning number', () => {
    for (const [i, p] of positions(5, { level: 'hard' }, 20).entries()) {
      const view: BotView = {
        ...p.view,
        players: [...p.view.players.map((pl) => ({ ...pl, team: pl.userId === 'me' ? ('red' as const) : ('blue' as const) })), { userId: 'mate', linesCompleted: 0, quit: false, team: 'red' as const, bot: null }],
      };
      expect(chooseLethalCall(view, 'me', seededRng(i), frozen)).not.toBe(p.hole);
    }
  });

  it('always returns a legal number with badged seats, from the opening to the last call, on both sizes', () => {
    for (let trial = 0; trial < 80; trial++) {
      const size: BoardSize = trial % 2 === 0 ? 5 : 6;
      const rng = seededRng(500 + trial);
      const max = size * size;
      const all = Array.from({ length: max }, (_, i) => i + 1);
      const ids = ['me', 'o1', 'o2', 'o3'];
      const levels: (Level | null)[] = [null, 'easy', 'normal', 'hard', 'lethal'];
      const boards = ids.map((_, i) => chooseLayout(rng, i === 0 ? 'random' : 'exploit', size));
      const called = shuffleWith(all, rng).slice(0, trial % max);
      const view: BotView = {
        yourLayout: boards[0],
        calledNumbers: called,
        calls: called.map((number, i) => ({ number, byUserId: ids[i % ids.length] })),
        players: ids.map((userId, i) => {
          const level = i === 0 ? 'lethal' : levels[(trial + i) % levels.length];
          return { userId, linesCompleted: linesOn(boards[i], called), quit: false, bot: level ? { level } : null };
        }),
      };
      const n = chooseLethalCall(view, 'me', seededRng(trial), frozen);
      expect(uncalledNumbers(called, size)).toContain(n);
    }
  });
});

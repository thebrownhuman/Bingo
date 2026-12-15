import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn(), hasGodMode: () => false },
}));

import { DEFAULT_TIMING, configureTiming, gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { HINTS_LOCKED_ERROR, HINTS_SETTING_ERROR } from '../party/room.settings';
import { ROOM_SNAPSHOT_VERSION, parseRoomSnapshot, snapshotBody } from '../party/room.snapshot';
import { seededRng, shuffleWith } from '../bot/bot.rng';
import { countCompletedLines } from '../game/board.util';
import { PartyState } from '../types';
import { fairHint } from './fairHint';
import {
  HINT_NONE_LEFT_ERROR,
  HINT_NOT_YOUR_TURN_ERROR,
  HINT_NO_GAME_ERROR,
  HINT_OFF_ERROR,
  HINT_TURN_PASSED_ERROR,
  hintViewOf,
  requestHint,
  setHintRunner,
} from './hints';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const FIXED = { budgetMs: Infinity };

/** A started game, ann / bob / cat, ann's turn first, hints as given. */
function game(hints: 'off' | 'three' | 'unlimited', layouts: number[][] = [IDENTITY, [...IDENTITY].reverse(), IDENTITY]): PartyState {
  const party = gameEngine.createParty('ann', 'Ann', 'admin');
  gameEngine.joinParty(party.roomCode, 'bob', 'Bob', 'player');
  gameEngine.joinParty(party.roomCode, 'cat', 'Cat', 'player');
  if (hints !== 'off') gameEngine.updateSettings(party.roomCode, 'ann', { hints });
  ['ann', 'bob', 'cat'].forEach((id, i) => {
    gameEngine.setLayout(party.roomCode, id, layouts[i]);
    gameEngine.setReady(party.roomCode, id);
  });
  gameEngine.startGame(party.roomCode, 'ann');
  party.turnOrder = ['ann', 'bob', 'cat'];
  party.currentTurnIndex = 0;
  return party;
}

const turnOf = (party: PartyState) => party.turnOrder[party.currentTurnIndex];
/** The current player calls the lowest number left. */
function callLowest(party: PartyState): void {
  for (let n = 1; n <= 25; n++) {
    if (party.calledNumbers.includes(n)) continue;
    gameEngine.callNumber(party.roomCode, turnOf(party), n);
    return;
  }
}

beforeEach(() => setHintRunner(async (view, _opts, isStale) => (isStale() ? null : fairHint(view, FIXED))));

afterEach(() => {
  setHintRunner(null);
  gameEngine.stopAllTimers();
  partyStore.clear();
  configureTiming(DEFAULT_TIMING);
});

describe('fair hints: only what the asker can see', () => {
  it('changing any other board, with the same public info, gives the same hint', async () => {
    let compared = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const rng = seededRng(seed);
      const mine = shuffleWith(IDENTITY, rng);
      const bobs = shuffleWith(IDENTITY, rng);
      const cats = shuffleWith(IDENTITY, rng);
      const a = game('unlimited', [mine, bobs, cats]);
      const calls = 3 + (seed % 9);
      // Same calls in both games, while nobody wins.
      const order = shuffleWith(IDENTITY, rng);
      const made: number[] = [];
      for (const n of order) {
        if (made.length >= calls && turnOf(a) === 'ann') break;
        gameEngine.callNumber(a.roomCode, turnOf(a), n);
        if (a.status !== 'in_progress') break;
        made.push(n);
      }
      if (a.status !== 'in_progress') {
        partyStore.clear();
        continue;
      }
      // The others' boards, changed without touching their marks: swap two called numbers and two uncalled ones.
      const reshuffle = (board: number[]) => {
        const b = [...board];
        const calledCells = b.map((n, c) => (made.includes(n) ? c : -1)).filter((c) => c >= 0);
        const openCells = b.map((n, c) => (made.includes(n) ? -1 : c)).filter((c) => c >= 0);
        for (const cells of [calledCells, openCells]) {
          if (cells.length < 2) continue;
          const [x, y] = shuffleWith(cells, rng);
          [b[x], b[y]] = [b[y], b[x]];
        }
        return b;
      };
      const viewA = hintViewOf(a, 'ann');
      const hintA = await requestHint(a.roomCode, 'ann');
      const linesA = a.players.get('bob')!.linesCompleted;
      // The same people can't sit in two rooms: the second game comes after the first.
      partyStore.clear();
      const b = game('unlimited', [mine, reshuffle(bobs), reshuffle(cats)]);
      for (const n of made) gameEngine.callNumber(b.roomCode, turnOf(b), n);
      expect(b.players.get('bob')!.layout).not.toEqual(bobs);
      expect(b.players.get('bob')!.linesCompleted).toBe(linesA);
      // The view a hint is made from is equal, so the hint is too.
      const viewB = hintViewOf(b, 'ann');
      expect(viewB).toEqual(viewA);
      expect(JSON.stringify(viewA)).not.toContain(JSON.stringify(bobs));
      const hintB = await requestHint(b.roomCode, 'ann');
      partyStore.clear();
      expect(hintB).toEqual(hintA);
      expect(made).not.toContain(hintA.number);
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(8);
  });

  it('the view holds the asker’s board and nobody else’s', () => {
    const party = game('three');
    const view = hintViewOf(party, 'ann');
    expect(Object.keys(view).sort()).toEqual(['calls', 'holderId', 'layout', 'players']);
    expect(view.layout).toEqual(IDENTITY);
    // `bot` is the public bot badge every client shows (null for a person).
    for (const p of view.players) expect(Object.keys(p).sort()).toEqual(['bot', 'linesCompleted', 'quit', 'userId']);
    for (const c of view.calls) expect(Object.keys(c).sort()).toEqual(['byUserId', 'number']);
  });
});

describe('fair hints: limits', () => {
  it('3 per game: one per turn, the same turn again is free, then none left', async () => {
    const party = game('three');
    const first = await requestHint(party.roomCode, 'ann');
    expect(first.left).toBe(2);
    expect(await requestHint(party.roomCode, 'ann')).toEqual(first);
    expect(party.players.get('ann')!.hintsUsed).toBe(1);
    expect(gameEngine.toPublicState(party, 'bob').players.find((p) => p.userId === 'ann')!.hintsUsed).toBe(1);
    await expect(requestHint(party.roomCode, 'bob')).rejects.toThrow(HINT_NOT_YOUR_TURN_ERROR);
    let hinted = first.number;
    for (const left of [1, 0]) {
      // Ann follows her hint, then the others call.
      gameEngine.callNumber(party.roomCode, 'ann', hinted);
      callLowest(party);
      callLowest(party);
      expect(party.status).toBe('in_progress');
      const next = await requestHint(party.roomCode, 'ann');
      expect(next.left).toBe(left);
      hinted = next.number;
    }
    gameEngine.callNumber(party.roomCode, 'ann', hinted);
    callLowest(party);
    callLowest(party);
    expect(party.status).toBe('in_progress');
    await expect(requestHint(party.roomCode, 'ann')).rejects.toThrow(HINT_NONE_LEFT_ERROR);
    expect(party.players.get('ann')!.hintsUsed).toBe(3);
  });

  it('unlimited has no cap; off refuses; a locked room reads off', async () => {
    const free = game('unlimited');
    expect((await requestHint(free.roomCode, 'ann')).left).toBeNull();
    partyStore.clear();
    const off = game('off');
    await expect(requestHint(off.roomCode, 'ann')).rejects.toThrow(HINT_OFF_ERROR);
    partyStore.clear();
    const locked = game('three');
    locked.hintsLocked = true;
    expect(gameEngine.toPublicState(locked, 'ann').settings.hints).toBe('off');
    await expect(requestHint(locked.roomCode, 'ann')).rejects.toThrow(HINT_OFF_ERROR);
  });

  it('refuses outside a game in progress, and for a seat that quit', async () => {
    await expect(requestHint('NOPE', 'ann')).rejects.toThrow(HINT_NO_GAME_ERROR);
    const party = game('three');
    await expect(requestHint(party.roomCode, 'zed')).rejects.toThrow(HINT_NO_GAME_ERROR);
    gameEngine.quitGame(party.roomCode, 'ann');
    await expect(requestHint(party.roomCode, 'ann')).rejects.toThrow(HINT_NO_GAME_ERROR);
  });

  it('a hint that arrives after the turn moved on is refused and not charged', async () => {
    const party = game('three');
    setHintRunner(async (view) => {
      callLowest(party);
      return fairHint(view, FIXED);
    });
    await expect(requestHint(party.roomCode, 'ann')).rejects.toThrow(HINT_TURN_PASSED_ERROR);
    expect(party.players.get('ann')!.hintsUsed ?? 0).toBe(0);
  });

  it('falls back to the same pick in-process when the workers fail', async () => {
    const party = game('three');
    const expected = fairHint(hintViewOf(party, 'ann'));
    setHintRunner(async () => {
      throw new Error('worker died');
    });
    const hint = await requestHint(party.roomCode, 'ann');
    expect(hint.number).toBe(expected!.number);
    expect(hint.left).toBe(2);
  });

  it('every game starts with all hints again', async () => {
    const party = game('three');
    await requestHint(party.roomCode, 'ann');
    gameEngine.endGame(party.roomCode, 'ann');
    expect(party.players.get('ann')!.hintsUsed).toBeUndefined();
    expect(party.players.get('ann')!.hintCache).toBeUndefined();
  });
});

describe('hints setting', () => {
  it('is off by default, set by the host in setup, validated, and locked by a mode', () => {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    expect(party.settings.hints).toBe('off');
    gameEngine.updateSettings(party.roomCode, 'ann', { hints: 'unlimited' });
    expect(party.settings.hints).toBe('unlimited');
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { hints: 'lots' })).toThrow(HINTS_SETTING_ERROR);
    party.hintsLocked = true;
    expect(() => gameEngine.updateSettings(party.roomCode, 'ann', { hints: 'three' })).toThrow(HINTS_LOCKED_ERROR);
    gameEngine.updateSettings(party.roomCode, 'ann', { hints: 'off' });
    expect(party.settings.hints).toBe('off');
  });

  it('survives a restart: the setting, the lock and each player’s count', async () => {
    const party = game('three');
    await requestHint(party.roomCode, 'ann');
    party.hintsLocked = true;
    const file = JSON.parse(JSON.stringify({ version: ROOM_SNAPSHOT_VERSION, savedAt: 1_000, room: snapshotBody(party) }));
    const parsed = parseRoomSnapshot(file, party.roomCode, 2_000);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.party.settings.hints).toBe('three');
    expect(parsed.party.hintsLocked).toBe(true);
    expect(parsed.party.players.get('ann')!.hintsUsed).toBe(1);
    expect(parsed.party.players.get('bob')!.hintsUsed).toBeUndefined();
    // The cached hint is never written: after a restart, asking again would charge again.
    expect(parsed.party.players.get('ann')!.hintCache).toBeUndefined();
    const bad = JSON.parse(JSON.stringify(file));
    bad.room.players[0].hintsUsed = -1;
    expect(parseRoomSnapshot(bad, party.roomCode, 2_000).ok).toBe(false);
    const oldFile = JSON.parse(JSON.stringify(file));
    delete oldFile.room.settings.hints;
    const old = parseRoomSnapshot(oldFile, party.roomCode, 2_000);
    expect(old.ok && old.party.settings.hints).toBe('off');
  });
});

describe('fair hints in a teams game', () => {
  /** On the identity board: rows 1-3 and column 4. 25 then finishes it, 17 too. */
  const CALLED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 20, 22, 24];
  const LEFT = IDENTITY.filter((n) => !CALLED.includes(n));
  const quiet = (seed: number) => {
    let s = seed;
    let board = shuffleWith(IDENTITY, seededRng(s));
    while (LEFT.some((n) => countCompletedLines(board, [...CALLED, n]) >= 5)) board = shuffleWith(IDENTITY, seededRng(++s));
    return board;
  };

  /** A 2v2 (Ann and Cat Red, Bob and Dan Blue), Cat one call from winning, CALLED played. */
  function teamsGame(blind: boolean): PartyState {
    const party = gameEngine.createParty('ann', 'Ann', 'admin');
    for (const id of ['bob', 'cat', 'dan']) gameEngine.joinParty(party.roomCode, id, id, 'player');
    gameEngine.updateSettings(party.roomCode, 'ann', { teams: 'on' });
    if (blind) gameEngine.updateSettings(party.roomCode, 'ann', { blind: true });
    const boards: Record<string, number[]> = { ann: quiet(1), bob: quiet(40), cat: IDENTITY, dan: quiet(80) };
    for (const id of ['ann', 'bob', 'cat', 'dan']) {
      gameEngine.setLayout(party.roomCode, id, boards[id]);
      gameEngine.setReady(party.roomCode, id);
    }
    gameEngine.startGame(party.roomCode, 'ann');
    for (const n of CALLED) gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    expect(party.status).toBe('in_progress');
    return party;
  }

  for (const blind of [false, true]) {
    it(`${blind ? 'Blind + Teams' : 'Teams'}: the view adds teams and the asker's teammates' boards only${blind ? ', with the other team’s counts hidden' : ''}`, () => {
      const party = teamsGame(blind);
      const view = hintViewOf(party, 'ann');
      expect(Object.keys(view).sort()).toEqual(['calls', 'holderId', 'layout', 'players', 'teammates']);
      expect(view.teammates).toEqual([{ userId: 'cat', layout: IDENTITY }]);
      const byId = new Map(view.players.map((p) => [p.userId, p]));
      expect(['ann', 'bob', 'cat', 'dan'].map((id) => byId.get(id)!.team)).toEqual(['red', 'blue', 'red', 'blue']);
      expect(byId.get('cat')!.linesCompleted).toBe(4);
      expect(byId.get('bob')!.linesCompleted === null).toBe(blind);
      expect(byId.get('dan')!.linesCompleted === null).toBe(blind);
      expect(JSON.stringify(view)).not.toContain(JSON.stringify(party.players.get('bob')!.layout));
      expect(JSON.stringify(view)).not.toContain(JSON.stringify(party.players.get('dan')!.layout));
    });

    it(`${blind ? 'Blind + Teams' : 'Teams'}: the hint takes the number that finishes a teammate's board`, () => {
      const party = teamsGame(blind);
      expect([17, 25]).toContain(fairHint(hintViewOf(party, 'ann'), FIXED)!.number);
    });
  }

  it("changing an opponent's board, with the same public info, gives the same hint", () => {
    const party = teamsGame(false);
    const before = fairHint(hintViewOf(party, 'ann'), FIXED);
    party.players.get('bob')!.layout = [...party.players.get('bob')!.layout].reverse();
    expect(fairHint(hintViewOf(party, 'ann'), FIXED)).toEqual(before);
  });
});

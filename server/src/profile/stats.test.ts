import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameRecord, PartyState, PlayerState } from '../types';
import { applyRecord, DEFAULT_TIME_ZONE, emptyTotals, hourOf, normalizeTotals, totalsFromHistory } from './stats';
import { BADGES, awardBadges, earnedBadges, FEWEST_CALLS_TO_WIN, SPEEDSTER_CALLS } from './badges';
import { buildRecord, mostLinesBehind } from './game.result';
import { AVATAR_COLORS, AVATAR_EMOJIS, parseAvatarChoice, publicAvatar } from './avatar';
import { sniffPhotoType } from './avatar.photos';

/** That hour on 10 Jan 2026 in India, the default zone for Night owl and Early bird, whatever this machine's zone. */
const at = (hour: number) => new Date(`2026-01-10T${String(hour).padStart(2, '0')}:30:00+05:30`).toISOString();
const game = (won: boolean, extra: Partial<GameRecord> = {}): GameRecord => ({ roomCode: 'ABCD', playedAt: at(14), opponents: ['Ava'], won, ...extra });

/** Applies games oldest first, like they were played. */
function play(...games: GameRecord[]) {
  const totals = emptyTotals();
  for (const g of games) applyRecord(totals, g, 'me');
  return totals;
}

describe('running totals', () => {
  it('tracks the current and best win streak', () => {
    const t = play(game(true), game(true), game(true), game(false), game(true));
    expect(t.bestStreak).toBe(3);
    expect(t.currentStreak).toBe(1);
  });

  it('keeps the fewest calls of any win, ignoring losses and records without calls', () => {
    const t = play(game(true, { calls: 22 }), game(false, { calls: 16 }), game(true), game(true, { calls: 18 }));
    expect(t.fastestWin).toBe(18);
  });

  it('keeps the fastest win per board size: a 6x6 win never counts as a 5x5 one', () => {
    const t = play(game(true, { calls: 25, boardSize: 6 }), game(true, { calls: 20 }), game(true, { calls: 27, boardSize: 6 }));
    expect(t.fastestWin).toBe(20);
    expect(t.fastestWin6).toBe(25);
    expect(play(game(true, { calls: 26, boardSize: 6 })).fastestWin).toBeNull();
  });

  it('splits totals saved before the split: a 6x6 win stored as the fastest moves to 6x6', () => {
    const history = [game(true, { calls: 24, boardSize: 6 }), game(true, { calls: 21 }), game(true, { calls: 23 })];
    // One fastest over both sizes, from a 6x6 win: 5x5 rebuilt from the kept 5x5 wins.
    expect(normalizeTotals({ fastestWin: 24 }, history, 'me')).toMatchObject({ fastestWin: 21, fastestWin6: 24 });
    // From a 5x5 win (older than the kept history): kept as it is.
    expect(normalizeTotals({ fastestWin: 17 }, history, 'me')).toMatchObject({ fastestWin: 17, fastestWin6: 24 });
    // A 5x5 win with the same count as a 6x6 one: it stays 5x5.
    expect(normalizeTotals({ fastestWin: 24 }, [...history, game(true, { calls: 24 })], 'me')).toMatchObject({ fastestWin: 24, fastestWin6: 24 });
    // Only 6x6 wins: no 5x5 win at all.
    expect(normalizeTotals({ fastestWin: 25 }, [game(true, { calls: 25, boardSize: 6 })], 'me')).toMatchObject({ fastestWin: null, fastestWin6: 25 });
    // Saved after the split: as stored.
    expect(normalizeTotals({ fastestWin: 24, fastestWin6: null }, history, 'me')).toMatchObject({ fastestWin: 24, fastestWin6: null });
  });

  it('counts co-wins, comebacks (2+ lines behind), big games and time of day', () => {
    const t = play(
      game(true, { coWin: true, trailedBy: 1 }),
      game(true, { trailedBy: 2 }),
      game(false, { trailedBy: 4 }),
      game(false, { seats: 6 }),
      game(false, { playedAt: at(2) }),
      game(false, { playedAt: at(6) })
    );
    expect(t.coWins).toBe(1);
    expect(t.comebacks).toBe(1);
    expect(t.bigGames).toBe(1);
    expect(t.nightGames).toBe(1);
    expect(t.earlyGames).toBe(1);
  });

  it('keeps head-to-head by account id; a co-win between the two counts for neither', () => {
    const t = play(
      game(true, { opponentIds: ['ava'], winnerIds: ['me'] }),
      game(false, { opponentIds: ['ava', 'bo'], winnerIds: ['ava'] }),
      game(true, { opponentIds: ['ava'], winnerIds: ['me', 'ava'], coWin: true }),
      game(false, { opponentIds: ['bo'], winnerIds: [] })
    );
    expect(t.h2h.ava).toEqual([1, 1, 3]);
    expect(t.h2h.bo).toEqual([0, 0, 2]);
    expect(t.opponents.sort()).toEqual(['ava', 'bo']);
  });

  it('counts old records (names only) toward Social by name, and gives them no head-to-head', () => {
    const t = play(game(true, { opponents: ['Ava', 'Bo'] }), game(false, { opponents: ['Ava'] }));
    expect(t.opponents.sort()).toEqual(['name:Ava', 'name:Bo']);
    expect(t.h2h).toEqual({});
  });

  it('rebuilds totals from history (newest first) for files written before totals', () => {
    const history = [game(true, { calls: 20 }), game(true), game(false)];
    const t = totalsFromHistory(history, 'me');
    expect(t.currentStreak).toBe(2);
    expect(t.bestStreak).toBe(2);
    expect(t.fastestWin).toBe(20);
  });

  it('cleans up malformed stored totals', () => {
    const t = normalizeTotals({ coWins: -3, bestStreak: 'x', fastestWin: 0, h2h: { a: [1, 2], b: [1, 2, 3] }, opponents: ['a', 7] }, [], 'me');
    expect(t).toMatchObject({ coWins: 0, bestStreak: 0, fastestWin: null, opponents: ['a'] });
    expect(t.h2h).toEqual({ b: [1, 2, 3] });
  });
});

describe('badges', () => {
  const facts = (over: Partial<Parameters<typeof earnedBadges>[0]> = {}) => ({ gamesPlayed: 0, gamesWon: 0, totals: emptyTotals(), botRecord: {}, ...over });

  it('has 15-20 badges with unique ids, a name, an icon and how to earn them', () => {
    expect(BADGES.length).toBeGreaterThanOrEqual(15);
    expect(BADGES.length).toBeLessThanOrEqual(20);
    expect(new Set(BADGES.map((b) => b.id)).size).toBe(BADGES.length);
    for (const b of BADGES) expect(b.name && b.icon && b.how).toBeTruthy();
  });

  it('never mentions God mode', () => {
    expect(JSON.stringify(BADGES.map(({ id, name, how }) => ({ id, name, how })))).not.toMatch(/god|swap/i);
  });

  it('a new account has none', () => {
    expect(earnedBadges(facts())).toEqual([]);
  });

  it('Speedster is 17 calls or fewer; Perfect card only the fewest possible, 16', () => {
    const with17 = { ...emptyTotals(), fastestWin: 17 };
    const with16 = { ...emptyTotals(), fastestWin: FEWEST_CALLS_TO_WIN[5] };
    const with18 = { ...emptyTotals(), fastestWin: 18 };
    expect(earnedBadges(facts({ gamesWon: 1, totals: with18 }))).not.toContain('speedster');
    expect(earnedBadges(facts({ gamesWon: 1, totals: with17 }))).toContain('speedster');
    expect(earnedBadges(facts({ gamesWon: 1, totals: with17 }))).not.toContain('perfect-card');
    expect(earnedBadges(facts({ gamesWon: 1, totals: with16 }))).toEqual(expect.arrayContaining(['speedster', 'perfect-card']));
  });

  it('on 6x6: Speedster is 26 calls or fewer; Perfect card only the fewest possible there, 24', () => {
    expect(SPEEDSTER_CALLS).toEqual({ 5: 17, 6: 26 });
    expect(FEWEST_CALLS_TO_WIN).toEqual({ 5: 16, 6: 24 });
    const on6 = (calls: number) => earnedBadges(facts({ gamesWon: 1, totals: { ...emptyTotals(), fastestWin6: calls } }));
    expect(on6(27)).not.toContain('speedster');
    expect(on6(26)).toContain('speedster');
    expect(on6(25)).not.toContain('perfect-card');
    expect(on6(24)).toEqual(expect.arrayContaining(['speedster', 'perfect-card']));
    // A slow 5x5 win does not hide a fast 6x6 one, nor the other way round.
    expect(earnedBadges(facts({ gamesWon: 2, totals: { ...emptyTotals(), fastestWin: 22, fastestWin6: 24 } }))).toContain('perfect-card');
    expect(earnedBadges(facts({ gamesWon: 2, totals: { ...emptyTotals(), fastestWin: 17, fastestWin6: 30 } }))).toContain('speedster');
    // 6x6 counts are never read against the 5x5 thresholds: 24 calls on 6x6 is a Perfect card, on 5x5 it is nothing.
    expect(earnedBadges(facts({ gamesWon: 1, totals: { ...emptyTotals(), fastestWin: 24 } }))).toEqual(['first-bingo']);
  });

  it('streaks, milestones, social and rivals', () => {
    const totals = { ...emptyTotals(), bestStreak: 5, opponents: ['a', 'b', 'c', 'd', 'e'], h2h: { a: [6, 4, 10] as [number, number, number] } };
    const ids = earnedBadges(facts({ gamesPlayed: 100, gamesWon: 7, totals }));
    expect(ids).toEqual(expect.arrayContaining(['first-bingo', 'hat-trick', 'unstoppable', 'social', 'rivals', 'regular', 'veteran', 'century']));
  });

  it('bot badges come only from the record against bots, per level', () => {
    expect(earnedBadges(facts({ botRecord: { easy: [3, 0] } }))).toEqual([]);
    expect(earnedBadges(facts({ botRecord: { easy: [3, 1], lethal: [1, 1] } }))).toEqual(['bot-easy', 'bot-lethal']);
  });

  it('awards each badge once and reports only new ones', () => {
    const held: Record<string, number> = {};
    expect(awardBadges(held, facts({ gamesWon: 1, gamesPlayed: 1 }), 5)).toEqual(['first-bingo']);
    expect(awardBadges(held, facts({ gamesWon: 2, gamesPlayed: 2 }), 9)).toEqual([]);
    expect(held).toEqual({ 'first-bingo': 5 });
  });
});

/** A 2-seat game: `me` has 1..25 row-major, `ava` has them column-major. */
function party(calls: number[], winners: string[] = [], extra: Partial<PlayerState>[] = [], avaLayout?: number[]): PartyState {
  const rowMajor = Array.from({ length: 25 }, (_, i) => i + 1);
  const colMajor = avaLayout ?? Array.from({ length: 25 }, (_, i) => (i % 5) * 5 + Math.floor(i / 5) + 1);
  const seat = (userId: string, layout: number[], more: Partial<PlayerState> = {}) =>
    [userId, { userId, displayName: userId.toUpperCase(), layout, guest: false, bot: null, quit: false, ...more } as PlayerState] as const;
  const seats = [seat('me', rowMajor), seat('ava', colMajor), ...extra.map((e, i) => seat(e.userId ?? `x${i}`, rowMajor, e))];
  return {
    roomCode: 'ROOM',
    players: new Map(seats),
    calledNumbers: calls,
    calls: calls.map((number, i) => ({ number, byUserId: i % 2 === 0 ? 'me' : 'ava', auto: false })),
    winnerUserIds: winners,
  } as unknown as PartyState;
}

describe('game records', () => {
  it('builds the full record for a win', () => {
    // 1..5 is my first row; for ava it is her first column.
    const p = party([1, 2, 3, 4, 5], ['me']);
    const r = buildRecord(p, p.players.get('me')!, true, false, 'now');
    expect(r).toMatchObject({ won: true, calls: 5, coWin: false, winners: ['ME'], winnerIds: ['me'], lines: 1, opponentIds: ['ava'], turns: 3, seats: 2, opponents: ['AVA'] });
    expect(r.quit).toBeUndefined();
  });

  it('marks a 6x6 game, and only a 6x6 game, with its board size', () => {
    const five = party([1, 2, 3, 4, 5], ['me']);
    expect(buildRecord(five, five.players.get('me')!, true, false, 'now').boardSize).toBeUndefined();
    const id36 = Array.from({ length: 36 }, (_, i) => i + 1);
    const six = { ...party([1, 2, 3, 4, 5, 6], ['me']), settings: { turnSeconds: 30, botSpeed: 'normal', boardSize: 6 } } as unknown as PartyState;
    six.players.get('me')!.layout = id36;
    const r = buildRecord(six, six.players.get('me')!, true, false, 'now');
    expect(r.boardSize).toBe(6);
    expect(r.lines).toBe(1);
  });

  it('marks a Speed game, and only a Speed game, with speed: true', () => {
    const normal = party([1, 2, 3, 4, 5], ['me']);
    expect('speed' in buildRecord(normal, normal.players.get('me')!, true, false, 'now')).toBe(false);
    const fast = { ...party([1, 2, 3, 4, 5], ['me']), settings: { turnSeconds: 30, botSpeed: 'normal', hints: 'off', speed: true } } as unknown as PartyState;
    const r = buildRecord(fast, fast.players.get('me')!, true, false, 'now');
    expect(r.speed).toBe(true);
    expect(r.boardSize).toBeUndefined();
    expect(r).toMatchObject({ won: true, calls: 5, lines: 1 });
  });

  it('leaves guests and bots out of the ids, and marks a co-win', () => {
    const p = party([1, 2, 3, 4, 5], ['me', 'ava'], [{ userId: 'guest-1', guest: true }, { userId: 'bot-1', bot: { level: 'hard' } as PlayerState['bot'] }]);
    const r = buildRecord(p, p.players.get('me')!, true, false, 'now');
    expect(r.coWin).toBe(true);
    expect(r.opponentIds).toEqual(['ava']);
    expect(r.seats).toBe(4);
  });

  it('finds the most lines a player fell behind during the game', () => {
    // Ava's first two rows are scattered on my board: two cells per row and
    // column, nothing on a diagonal, so those ten calls give her 2 lines, me 0.
    const top = [1, 7, 14, 20, 23, 2, 8, 15, 16, 24];
    const ava = [...top, ...Array.from({ length: 25 }, (_, i) => i + 1).filter((n) => !top.includes(n))];
    const p = party(top, [], [], ava);
    expect(mostLinesBehind(p, p.players.get('me')!)).toBe(2);
    expect(mostLinesBehind(p, p.players.get('ava')!)).toBe(0);
  });
});

describe('avatars', () => {
  it('only takes listed emojis and colours', () => {
    expect(parseAvatarChoice({ emoji: AVATAR_EMOJIS[0], color: AVATAR_COLORS[0] })).toEqual({ emoji: AVATAR_EMOJIS[0], color: AVATAR_COLORS[0] });
    expect(parseAvatarChoice({ emoji: 'x', color: AVATAR_COLORS[0] })).toBeNull();
    expect(parseAvatarChoice({ emoji: AVATAR_EMOJIS[0], color: 'red; background:url(x)' })).toBeNull();
    expect(parseAvatarChoice(null)).toBeNull();
  });

  it('builds the public avatar, with an extensionless photo URL', () => {
    const token = 'a'.repeat(32);
    expect(publicAvatar('u1', { emoji: '🦊', color: 'coral', photo: token })).toEqual({ emoji: '🦊', color: 'coral', photoUrl: `/api/avatars/u1/${token}` });
    expect(publicAvatar('u1', { emoji: '', color: '', photo: token })?.photoUrl).toBe(`/api/avatars/u1/${token}`);
    expect(publicAvatar('u1', { emoji: '🦊', color: 'coral', photo: '../x' })?.photoUrl).toBeNull();
    expect(publicAvatar('u1', undefined)).toBeNull();
  });

  it('sniffs image types by magic bytes only', () => {
    expect(sniffPhotoType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffPhotoType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffPhotoType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffPhotoType(Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
    expect(sniffPhotoType(Buffer.from('<svg/>'))).toBeNull();
  });
});

describe('the hour a game ended', () => {
  const previous = process.env.BINGO_TIME_ZONE;
  afterEach(() => {
    if (previous === undefined) delete process.env.BINGO_TIME_ZONE;
    else process.env.BINGO_TIME_ZONE = previous;
  });
  // 20:00 UTC: 01:30 next day in India, 15:00 in New York.
  const t = Date.UTC(2026, 0, 10, 20, 0);

  it('is read in India by default, not in the server clock (the container runs in UTC)', () => {
    delete process.env.BINGO_TIME_ZONE;
    expect(DEFAULT_TIME_ZONE).toBe('Asia/Kolkata');
    expect(hourOf(t)).toBe(1);
    // So a game ending then counts for Night owl.
    const totals = emptyTotals();
    applyRecord(totals, game(false, { playedAt: new Date(t).toISOString() }), 'me');
    expect(totals.nightGames).toBe(1);
  });

  it('follows BINGO_TIME_ZONE when set, and ignores an unknown zone', () => {
    process.env.BINGO_TIME_ZONE = 'America/New_York';
    expect(hourOf(t)).toBe(15);
    process.env.BINGO_TIME_ZONE = 'UTC';
    expect(hourOf(t)).toBe(20);
    process.env.BINGO_TIME_ZONE = 'Not/AZone';
    expect(hourOf(t)).toBe(1);
    process.env.BINGO_TIME_ZONE = '  ';
    expect(hourOf(t)).toBe(1);
  });
});

describe('old player files', () => {
  const previous = process.env.BINGO_PLAYERS_DIR;
  afterEach(() => {
    if (previous === undefined) delete process.env.BINGO_PLAYERS_DIR;
    else process.env.BINGO_PLAYERS_DIR = previous;
  });

  it('load with totals and badges rebuilt from their history, and keep working', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-old-'));
    process.env.BINGO_PLAYERS_DIR = dir;
    const oldGames = [
      { roomCode: 'C', playedAt: at(14), opponents: ['Ava', 'Bo'], won: true },
      { roomCode: 'B', playedAt: at(13), opponents: ['Cy'], won: true },
      { roomCode: 'A', playedAt: at(12), opponents: ['Ava'], won: true },
    ];
    // A file from before profiles: no totals, badges, avatar or createdAt.
    fs.writeFileSync(
      path.join(dir, 'oldie.json'),
      JSON.stringify({ id: 'id-old', username: 'oldie', passwordHash: 'h', displayName: 'Oldie', role: 'player', tokenVersion: 0, games: oldGames, gamesPlayed: 12, gamesWon: 3 })
    );
    // An even older one: no totals of any kind, and a broken avatar.
    fs.writeFileSync(
      path.join(dir, 'ancient.json'),
      JSON.stringify({ id: 'id-anc', username: 'ancient', passwordHash: 'h', displayName: 'Ancient', role: 'player', tokenVersion: 0, games: [], avatar: { emoji: '<x>', color: 'coral' } })
    );
    try {
      vi.resetModules();
      const { userStore } = await import('../db/userStore');
      const old = userStore.byUsername('oldie')!;
      expect(old.gamesPlayed).toBe(12);
      expect(old.totals).toMatchObject({ currentStreak: 3, bestStreak: 3, fastestWin: null });
      expect(old.totals!.opponents.sort()).toEqual(['name:Ava', 'name:Bo', 'name:Cy']);
      // Earned before badges existed: marked 0.
      expect(old.badges).toEqual({ 'first-bingo': 0, 'hat-trick': 0, regular: 0 });
      expect(old.botRecord).toEqual({});
      expect(old.createdAt).toBeUndefined();
      expect(userStore.byUsername('ancient')!.avatar).toBeUndefined();

      const fresh = userStore.recordGame('id-old', { roomCode: 'D', playedAt: at(3), opponents: ['Ava'], won: true, calls: 17, opponentIds: ['id-ava'], winnerIds: ['id-old'] });
      expect(fresh.sort()).toEqual(['night-owl', 'speedster']);
      expect(userStore.byId('id-old')!.totals!.h2h['id-ava']).toEqual([1, 0, 1]);
      expect(userStore.recordPractice('id-old', ['lethal', 'lethal', 'easy'], true)).toEqual(['bot-easy', 'bot-lethal']);
      const after = userStore.byId('id-old')!;
      expect(after.botRecord).toEqual({ lethal: [1, 1], easy: [1, 1] });
      // Practice stays out of history.
      expect(after.gamesPlayed).toBe(13);
      await userStore.flush();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

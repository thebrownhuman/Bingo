import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameRecord, User } from '../types';

/**
 * The friends leaderboard against the real file-backed store (temp dir) and,
 * for the route, the real HTTP server.
 */

type App = typeof import('../app');
type Store = typeof import('../db/userStore').userStore;
type Service = typeof import('./leaderboard.service');
type Auth = typeof import('../auth/auth.service').authService;
type Guests = typeof import('../guest/guest.token').guestTokens;

let dir: string;
let app: App;
let userStore: Store;
let service: Service;
let authService: Auth;
let guestTokens: Guests;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-leaderboard-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  app = await import('../app');
  ({ userStore } = await import('../db/userStore'));
  service = await import('./leaderboard.service');
  ({ authService } = await import('../auth/auth.service'));
  ({ guestTokens } = await import('../guest/guest.token'));
  server = await app.startServer(0);
  base = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await userStore.flush();
  // Every test starts on an empty board.
  for (const user of userStore.all()) userStore.remove(user.id);
  service.leaderboardService.reset();
});

afterAll(async () => {
  await server.close();
  delete process.env.BINGO_PLAYERS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;
let seq = 0;

async function addUser(displayName: string, role: User['role'] = 'player'): Promise<User> {
  seq += 1;
  const username = `lb${seq}`;
  return userStore.upsert({
    id: `id-${username}`,
    username,
    passwordHash: 'x',
    displayName,
    role,
    tokenVersion: 0,
    mustChangePassword: false,
    games: [],
  });
}

/** Records `results` ('W' or 'L') for a player, oldest first, each `daysAgo` apart from the newest. */
function play(user: User, results: string, { daysAgo = 0 }: { daysAgo?: number } = {}): void {
  [...results].forEach((r, i) => {
    const record: GameRecord = {
      roomCode: 'ABCD',
      playedAt: new Date(Date.now() - daysAgo * DAY + i).toISOString(),
      opponents: ['Someone'],
      won: r === 'W',
    };
    userStore.recordGame(user.id, record);
  });
}

const board = (period: 'all' | 'month' | 'week', viewer: User) => service.leaderboardService.get(period, viewer.id);
const names = (rows: { displayName: string }[]) => rows.map((r) => r.displayName);

describe('ranking', () => {
  it('orders by wins, then win rate, then games played', async () => {
    const a = await addUser('Asha'); // 3 wins of 3
    const b = await addUser('Bo'); // 2 of 2: fewer wins than Asha
    const c = await addUser('Cy'); // 2 of 4
    const d = await addUser('Di'); // 2 of 3: better rate than Cy
    const e = await addUser('Eli'); // 2 of 6 (also 2 wins, lowest rate)
    play(a, 'WWW');
    play(b, 'WW');
    play(c, 'LWLW');
    play(d, 'LWW');
    play(e, 'LLLLWW');
    const { rows } = await board('all', a);
    expect(names(rows)).toEqual(['Asha', 'Bo', 'Di', 'Cy', 'Eli']);
    expect(rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(rows[2]).toMatchObject({ games: 3, wins: 2, winRate: 0.6667 });
  });

  it('puts a higher win rate ahead on equal wins, and more games ahead on an equal rate', async () => {
    const lowRate = await addUser('LowRate');
    const highRate = await addUser('HighRate');
    const busy = await addUser('Busy');
    const idle = await addUser('Idle');
    play(lowRate, 'WLL'); // 1 of 3
    play(highRate, 'WL'); // 1 of 2
    play(busy, 'WLWL'); // 2 of 4
    play(idle, 'WL'); // 1 of 2, fewer games than Busy but fewer wins too
    const { rows } = await board('all', busy);
    expect(names(rows)).toEqual(['Busy', 'HighRate', 'Idle', 'LowRate']);

    const same = await addUser('Same'); // 1 of 2, tie with HighRate and Idle
    play(same, 'LW');
    const again = await board('all', busy);
    expect(again.rows.filter((r) => r.winRate === 0.5 && r.wins === 1).map((r) => r.rank)).toEqual([2, 2, 2]);
    expect(names(again.rows.filter((r) => r.rank === 2))).toEqual(['HighRate', 'Idle', 'Same']);
    expect(again.rows.at(-1)).toMatchObject({ displayName: 'LowRate', rank: 5 });
  });

  it('gives players with the same wins, rate and games the same rank, and skips the next one', async () => {
    const a = await addUser('Ann');
    const b = await addUser('Ben');
    const c = await addUser('Cat');
    play(a, 'WL');
    play(b, 'LW');
    play(c, 'L');
    const { rows } = await board('all', a);
    expect(rows.map((r) => [r.displayName, r.rank])).toEqual([
      ['Ann', 1],
      ['Ben', 1],
      ['Cat', 3],
    ]);
  });

  it('ranks on the exact win rate, even when the rates round to the same number', async () => {
    const viewer = await addUser('Viewer');
    // 5000/10001 = 0.49995… and 5000/10000 = 0.5 both show as 0.5; more games must not win the tie-break.
    const summary = (userId: string, gamesPlayed: number) => ({ userId, displayName: userId, gamesPlayed, gamesWon: 5000, results: [], recent: [] });
    vi.spyOn(userStore, 'summaries').mockImplementation(function* () {
      yield summary('More games', 10_001);
      yield summary('Better rate', 10_000);
    });
    const rows = (await board('all', viewer)).rows;
    expect(rows.map((r) => [r.displayName, r.rank, r.winRate])).toEqual([
      ['Better rate', 1, 0.5],
      ['More games', 2, 0.5],
    ]);
  });

  it('reports the current win streak, counting back from the newest game', async () => {
    const a = await addUser('Streaky');
    const b = await addUser('Cold');
    play(a, 'LWWW');
    play(b, 'WWL');
    const { rows } = await board('all', a);
    expect(rows.find((r) => r.displayName === 'Streaky')?.streak).toBe(3);
    expect(rows.find((r) => r.displayName === 'Cold')?.streak).toBe(0);
  });

  it('counts a co-win as a win for each winner', async () => {
    const a = await addUser('Pat');
    const b = await addUser('Quinn');
    play(a, 'W');
    play(b, 'W');
    const { rows } = await board('all', a);
    expect(rows.map((r) => [r.wins, r.rank])).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });
});

describe('periods', () => {
  it('week and month only count games inside their window; all counts every game', async () => {
    const a = await addUser('Old');
    const b = await addUser('Recent');
    const c = await addUser('Mid');
    play(a, 'WWWW', { daysAgo: 90 });
    play(b, 'W', { daysAgo: 1 });
    play(c, 'WW', { daysAgo: 20 });
    expect(names((await board('all', a)).rows)).toEqual(['Old', 'Mid', 'Recent']);
    expect(names((await board('month', a)).rows)).toEqual(['Mid', 'Recent']);
    expect(names((await board('week', a)).rows)).toEqual(['Recent']);
  });

  it('hides accounts with no game in the period, and the viewer then has no row', async () => {
    const a = await addUser('Veteran');
    const b = await addUser('Newbie'); // never played
    play(a, 'W', { daysAgo: 60 });
    const week = await board('week', b);
    expect(week.rows).toEqual([]);
    expect(week.me).toBeNull();
    expect(names((await board('all', b)).rows)).toEqual(['Veteran']);
  });

  it('counts only the games in the window for a mix of old and new', async () => {
    const a = await addUser('Mixed');
    play(a, 'WL', { daysAgo: 40 });
    play(a, 'WWL', { daysAgo: 2 });
    const week = (await board('week', a)).rows[0];
    expect(week).toMatchObject({ games: 3, wins: 2, streak: 0 });
    const all = (await board('all', a)).rows[0];
    expect(all).toMatchObject({ games: 5, wins: 3 });
  });

  it('counts every game of the week and month past the history cap', async () => {
    const a = await addUser('Marathon');
    const b = await addUser('Steady');
    const limit = (await import('../db/userStore')).GAME_HISTORY_LIMIT;
    // 60 wins older than the newest 200 games, still inside the week.
    play(a, 'W'.repeat(60) + 'L'.repeat(limit), { daysAgo: 2 });
    play(b, 'W'.repeat(50));
    for (const period of ['week', 'month'] as const) {
      const rows = (await board(period, a)).rows;
      expect(names(rows)).toEqual(['Marathon', 'Steady']);
      expect(rows[0]).toMatchObject({ games: limit + 60, wins: 60, streak: 0 });
    }
  });

  it('keeps counting totals past the history cap for all time', async () => {
    const a = await addUser('Marathon');
    const total = (await import('../db/userStore')).GAME_HISTORY_LIMIT + 25;
    play(a, 'W'.repeat(total));
    const row = (await board('all', a)).rows[0];
    expect(row).toMatchObject({ games: total, wins: total });
  });
});

describe('what a row exposes', () => {
  it('has the display name, stats, avatar and the id for opening a profile, and marks the viewer', async () => {
    const admin = await addUser('Boss', 'admin');
    const other = await addUser('Pal');
    play(admin, 'W');
    play(other, 'L');
    const res = await board('all', other);
    // The account id is the same one every room's state already shows; it opens the profile.
    expect(res.rows.map((r) => Object.keys(r).sort())).toEqual([
      ['avatar', 'displayName', 'games', 'rank', 'streak', 'userId', 'winRate', 'wins', 'you'],
      ['avatar', 'displayName', 'games', 'rank', 'streak', 'userId', 'winRate', 'wins', 'you'],
    ]);
    expect(res.rows.map((r) => [r.displayName, r.you])).toEqual([
      ['Boss', false],
      ['Pal', true],
    ]);
    expect(res.me).toMatchObject({ displayName: 'Pal', you: true, rank: 2 });
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/admin|username|role|password|god/i);
  });

  it('caps the rows but still returns the viewer’s own row', async () => {
    const viewer = await addUser('Last');
    play(viewer, 'L');
    const spy = vi.spyOn(userStore, 'summaries').mockImplementation(function* () {
      for (let i = 0; i < service.LEADERBOARD_MAX_ROWS + 20; i++) {
        yield { userId: `u${i}`, displayName: `P${String(i).padStart(3, '0')}`, gamesPlayed: 1, gamesWon: 1, results: [{ at: Date.now(), won: true }] };
      }
      yield { userId: viewer.id, displayName: 'Last', gamesPlayed: 1, gamesWon: 0, results: [{ at: Date.now(), won: false }] };
    });
    const res = await board('all', viewer);
    expect(res.rows).toHaveLength(service.LEADERBOARD_MAX_ROWS);
    expect(res.me).toMatchObject({ displayName: 'Last', you: true, rank: service.LEADERBOARD_MAX_ROWS + 21 });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('caching', () => {
  it('serves the same ranking until a game finishes', async () => {
    const a = await addUser('Cached');
    play(a, 'W');
    const spy = vi.spyOn(userStore, 'summaries');
    const first = await board('all', a);
    const second = await board('all', a);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(second.generatedAt).toBe(first.generatedAt);
  });

  it('keeps a cache per period', async () => {
    const a = await addUser('PerPeriod');
    play(a, 'W');
    const spy = vi.spyOn(userStore, 'summaries');
    await board('all', a);
    await board('week', a);
    await board('month', a);
    await board('week', a);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('is rebuilt after a game is recorded', async () => {
    const a = await addUser('Fresh');
    play(a, 'W');
    expect((await board('all', a)).rows[0]).toMatchObject({ games: 1, wins: 1 });
    play(a, 'W');
    expect((await board('all', a)).rows[0]).toMatchObject({ games: 2, wins: 2 });
  });

  it('is rebuilt after a rename and after an account is removed', async () => {
    const a = await addUser('Before');
    const b = await addUser('Leaver');
    play(a, 'W');
    play(b, 'L');
    expect(names((await board('all', a)).rows)).toEqual(['Before', 'Leaver']);
    await userStore.upsert({ ...(userStore.byId(a.id) as User), displayName: 'After' });
    expect(names((await board('all', a)).rows)).toEqual(['After', 'Leaver']);
    userStore.remove(b.id);
    expect(names((await board('all', a)).rows)).toEqual(['After']);
  });

  it('does not let a request after a game end join a ranking that started before it', async () => {
    const a = await addUser('Racer');
    play(a, 'W');
    const before = board('all', a);
    play(a, 'W');
    const after = await board('all', a);
    expect(after.rows[0].games).toBe(2);
    expect((await before).rows[0].games).toBeLessThanOrEqual(2);
  });

  it('re-ranks a week board once it is a minute old, since the window slides', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const a = await addUser('Sliding');
    play(a, 'W', { daysAgo: 6.99 });
    expect((await board('week', a)).rows).toHaveLength(1);
    vi.setSystemTime(Date.now() + service.LEADERBOARD_WINDOW_TTL_MS - 1000);
    expect((await board('week', a)).rows).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1.5 * DAY);
    expect((await board('week', a)).rows).toHaveLength(0);
  });

  it('keeps the all-time board for as long as nothing changes, however old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const a = await addUser('Forever');
    play(a, 'W');
    const first = await board('all', a);
    vi.setSystemTime(Date.now() + 5 * DAY);
    expect((await board('all', a)).generatedAt).toBe(first.generatedAt);
  });
});

describe('load', () => {
  it('gives the event loop turns while ranking many accounts', async () => {
    const viewer = await addUser('Viewer');
    const results = Array.from({ length: 200 }, (_, i) => ({ at: Date.now() - i, won: i % 3 === 0 }));
    vi.spyOn(userStore, 'summaries').mockImplementation(function* () {
      for (let i = 0; i < 20_000; i++) {
        yield { userId: `u${i}`, displayName: `P${i}`, gamesPlayed: 200, gamesWon: 67, results, recent: results };
      }
    });
    let turns = 0;
    const timer = setInterval(() => (turns += 1), 0);
    const res = await board('week', viewer);
    clearInterval(timer);
    expect(res.rows).toHaveLength(service.LEADERBOARD_MAX_ROWS);
    expect(turns).toBeGreaterThan(0);
  }, 30_000);
});

describe('GET /api/leaderboard', () => {
  const get = async (query: string, token?: string) => {
    const res = await fetch(`${base}/api/leaderboard${query}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  };

  it('answers an account with its ranking and own row, never cached by the browser', async () => {
    const me = await addUser('Me');
    const rival = await addUser('Rival');
    play(me, 'WW');
    play(rival, 'WL');
    const reply = await get('?period=week', authService.issueToken(rival));
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    expect(reply.body.period).toBe('week');
    expect(names(reply.body.rows)).toEqual(['Me', 'Rival']);
    expect(reply.body.me).toMatchObject({ displayName: 'Rival', rank: 2, you: true });
  });

  it('defaults to all time', async () => {
    const me = await addUser('Default');
    play(me, 'W', { daysAgo: 100 });
    const reply = await get('', authService.issueToken(me));
    expect(reply.body.period).toBe('all');
    expect(reply.body.rows).toHaveLength(1);
  });

  it('refuses an unknown period', async () => {
    const me = await addUser('Picky');
    for (const q of ['?period=year', '?period=', '?period[]=all']) {
      expect((await get(q, authService.issueToken(me))).status).toBe(400);
    }
  });

  it('refuses a guest pass with 403, and no token with 401', async () => {
    const me = await addUser('Host');
    play(me, 'W');
    const guest = guestTokens.issue({ guestId: 'guest-abc123', displayName: 'Visitor', roomCode: 'ABCD', roomCreatedAt: Date.now() }).token;
    const refused = await get('', guest);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('guest_forbidden');
    expect(refused.body.rows).toBeUndefined();
    expect((await get('')).status).toBe(401);
    expect((await get('', 'not-a-token')).status).toBe(401);
  });

  it('refuses an account that still has to change its password', async () => {
    const me = await addUser('Forced');
    const forced = await userStore.upsert({ ...me, mustChangePassword: true });
    const token = authService.issueToken(forced);
    const reply = await get('', token);
    expect(reply.status).toBe(403);
    expect(reply.body.error.code).toBe('password_change_required');
  });
});

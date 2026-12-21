import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GameRecord, User } from '../types';

/**
 * Seasons against the real file-backed stores (temp dirs) and, for the routes,
 * the real HTTP server: counting rules, ranking, the rollover freeze (once,
 * across restarts, back-filled), badges and key validation.
 */

type App = typeof import('../app');
type Store = typeof import('../db/userStore').userStore;
type Service = typeof import('./season.service');
type SeasonStore = typeof import('./season.store').seasonStore;
type Auth = typeof import('../auth/auth.service').authService;
type Guests = typeof import('../guest/guest.token').guestTokens;
type Time = typeof import('./season.time');

let dir: string;
let seasonFile: string;
let app: App;
let userStore: Store;
let svc: Service;
let seasonStore: SeasonStore;
let authService: Auth;
let guestTokens: Guests;
let time: Time;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-seasons-'));
  seasonFile = path.join(dir, 'seasons.json');
  process.env.BINGO_PLAYERS_DIR = path.join(dir, 'players');
  process.env.BINGO_SEASONS_FILE = seasonFile;
  vi.resetModules();
  app = await import('../app');
  ({ userStore } = await import('../db/userStore'));
  svc = await import('./season.service');
  ({ seasonStore } = await import('./season.store'));
  ({ authService } = await import('../auth/auth.service'));
  ({ guestTokens } = await import('../guest/guest.token'));
  time = await import('./season.time');
  server = await app.startServer(0);
  base = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  await userStore.flush();
  for (const user of userStore.all()) userStore.remove(user.id);
  await seasonStore.flush();
  seasonStore.resetForTests(seasonFile);
  fs.rmSync(seasonFile, { force: true });
  svc.seasonService.resetForTests();
});

afterAll(async () => {
  await server.close();
  delete process.env.BINGO_PLAYERS_DIR;
  delete process.env.BINGO_SEASONS_FILE;
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
async function addUser(displayName: string): Promise<User> {
  seq += 1;
  const username = `se${seq}`;
  return userStore.upsert({
    id: `id-${username}`,
    username,
    passwordHash: 'x',
    displayName,
    role: 'player',
    tokenVersion: 0,
    mustChangePassword: false,
    games: [],
  });
}

const ist = (s: string): number => Date.parse(`${s}+05:30`);

/** Records `results` ('W' or 'L') at `at` (epoch ms, one second apart), in a game of `seats` seats. */
function play(user: User, results: string, at: number, seats = 2): void {
  [...results].forEach((r, i) => {
    const record: GameRecord = {
      roomCode: 'ABCD',
      playedAt: new Date(at + i * 1000).toISOString(),
      opponents: Array.from({ length: seats - 1 }, (_, n) => `Opp${n}`),
      won: r === 'W',
      seats,
    };
    userStore.recordGame(user.id, record);
  });
}

const NOV = ist('2026-11-10T12:00:00');
const OCT = ist('2026-10-10T12:00:00');
const DEC_NOW = ist('2026-12-16T12:00:00');
const names = (rows: { displayName: string }[]) => rows.map((r) => r.displayName);

describe('what counts', () => {
  it('counts only games finished inside the IST month', async () => {
    const ava = await addUser('Ava');
    play(ava, 'W', ist('2026-10-31T23:59:58')); // last second of October
    play(ava, 'WW', ist('2026-11-01T00:00:00')); // first second of November
    play(ava, 'L', ist('2026-11-30T23:59:59'));
    play(ava, 'W', ist('2026-12-01T00:00:00'));
    const nov = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(nov.rows).toHaveLength(1);
    expect(nov.rows[0]).toMatchObject({ games: 3, wins: 2 });
    const oct = await svc.seasonService.get('2026-10', ava.id, DEC_NOW);
    expect(oct.rows[0]).toMatchObject({ games: 1, wins: 1 });
  });

  it('leaves out bot-only games: a practice game records nothing in the history', async () => {
    const ava = await addUser('Ava');
    userStore.recordPractice(ava.id, ['normal'], true, NOV);
    userStore.recordPractice(ava.id, ['hard', 'lethal'], true, NOV);
    // One real game a month earlier, so November is a season that can be asked for at all.
    play(ava, 'W', OCT);
    const nov = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(nov.rows).toEqual([]);
    expect(nov.me).toBeNull();
  });

  it('leaves out a game with fewer than two people at the table', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV, 1);
    play(ava, 'L', NOV + 60_000, 2);
    const nov = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(nov.rows[0]).toMatchObject({ games: 1, wins: 0 });
  });

  it('counts a pattern game like any finished game, wins and streak included', async () => {
    const ava = await addUser('Ava');
    const ben = await addUser('Ben');
    play(ava, 'W', NOV);
    for (const [i, pattern] of (['corners', 'x', 'frame'] as const).entries()) {
      userStore.recordGame(ava.id, { roomCode: `PAT${i}`, playedAt: new Date(NOV + 60_000 * (i + 1)).toISOString(), opponents: ['Ben'], won: true, seats: 2, pattern });
      userStore.recordGame(ben.id, { roomCode: `PAT${i}`, playedAt: new Date(NOV + 60_000 * (i + 1)).toISOString(), opponents: ['Ava'], won: false, seats: 2, pattern });
    }
    const nov = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(nov.rows.find((r) => r.displayName === 'Ava')).toMatchObject({ games: 4, wins: 4, streak: 4, rank: 1 });
    expect(nov.rows.find((r) => r.displayName === 'Ben')).toMatchObject({ games: 3, wins: 0 });
  });

  it('reads a record from before seat counts as its opponents plus one', async () => {
    const ava = await addUser('Ava');
    userStore.recordGame(ava.id, { roomCode: 'OLD1', playedAt: new Date(NOV).toISOString(), opponents: ['Ben'], won: true });
    userStore.recordGame(ava.id, { roomCode: 'OLD2', playedAt: new Date(NOV + 1000).toISOString(), opponents: [], won: true });
    const nov = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(nov.rows[0]).toMatchObject({ games: 1, wins: 1 });
  });

  it('gives guests no row: they have no account, so their games are never recorded', async () => {
    const ava = await addUser('Ava');
    // The guest sat in the game; only Ava's record exists, and it counts for Ava alone.
    userStore.recordGame(ava.id, { roomCode: 'G1', playedAt: new Date(NOV).toISOString(), opponents: ['Guest Gita'], won: true, seats: 2 });
    const nov = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(names(nov.rows)).toEqual(['Ava']);
  });
});

describe('ranking', () => {
  it('ranks by wins, then win rate, then games; fewer than 3 games is not ranked yet', async () => {
    const [ava, ben, cy, dee, eli] = [await addUser('Ava'), await addUser('Ben'), await addUser('Cy'), await addUser('Dee'), await addUser('Eli')];
    play(ava, 'WWLL', NOV); // 2 wins, 50%
    play(ben, 'WWL', NOV); // 2 wins, 67%: above Ava on win rate
    play(cy, 'WWWLLL', NOV); // 3 wins
    play(dee, 'WW', NOV); // 2 wins in 2 games: too few games to rank
    play(eli, 'LLL', NOV); // 0 wins, ranked (3 games)
    const { rows } = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(names(rows)).toEqual(['Cy', 'Ben', 'Ava', 'Eli', 'Dee']);
    expect(rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 0]);
    expect(rows[1].winRate).toBeCloseTo(0.6667, 4);
  });

  it('shares a rank on a full tie', async () => {
    const [ava, ben, cy] = [await addUser('Ava'), await addUser('Ben'), await addUser('Cy')];
    play(ava, 'WWL', NOV);
    play(ben, 'WWL', NOV);
    play(cy, 'WLL', NOV);
    const { rows } = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(rows.map((r) => [r.displayName, r.rank])).toEqual([['Ava', 1], ['Ben', 1], ['Cy', 3]]);
  });

  it('marks the viewer and sends their row even when it is not in the list', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    const { rows, me } = await svc.seasonService.get('2026-11', ava.id, DEC_NOW);
    expect(rows[0].you).toBe(true);
    expect(me?.displayName).toBe('Ava');
    const ben = await addUser('Ben');
    expect((await svc.seasonService.get('2026-11', ben.id, DEC_NOW)).me).toBeNull();
  });

  it('counts a streak back from the newest game of the season', async () => {
    const ava = await addUser('Ava');
    play(ava, 'LWWW', NOV);
    expect((await svc.seasonService.get('2026-11', ava.id, DEC_NOW)).rows[0].streak).toBe(3);
  });
});

describe('rollover', () => {
  it('freezes a finished season once, with its podium, and leaves the running one alone', async () => {
    const [ava, ben, cy, dee] = [await addUser('Ava'), await addUser('Ben'), await addUser('Cy'), await addUser('Dee')];
    play(ava, 'WWWW', NOV);
    play(ben, 'WWWL', NOV);
    play(cy, 'WWLL', NOV);
    play(dee, 'WLLL', NOV);
    play(ava, 'W', DEC_NOW - 86_400_000);
    const frozen = await svc.seasonService.sweep(DEC_NOW);
    expect(frozen).toContain('2026-11');
    expect(frozen).not.toContain('2026-12');
    const nov = seasonStore.get('2026-11')!;
    expect(names(nov.rows)).toEqual(['Ava', 'Ben', 'Cy', 'Dee']);
    expect(nov.podium).toEqual([
      { userId: ava.id, place: 1 },
      { userId: ben.id, place: 2 },
      { userId: cy.id, place: 3 },
    ]);
    expect(seasonStore.has('2026-12')).toBe(false);
    // On disk, not just in memory.
    const onDisk = JSON.parse(fs.readFileSync(seasonFile, 'utf-8'));
    expect(onDisk.seasons.map((s: { key: string }) => s.key)).toContain('2026-11');
  });

  it('is idempotent: a second sweep freezes nothing and changes nothing', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    await svc.seasonService.sweep(DEC_NOW);
    const first = fs.readFileSync(seasonFile, 'utf-8');
    expect(await svc.seasonService.sweep(DEC_NOW)).toEqual([]);
    expect(await svc.seasonService.sweep(DEC_NOW + 1000)).toEqual([]);
    expect(fs.readFileSync(seasonFile, 'utf-8')).toBe(first);
  });

  it('never rewrites a frozen season, even when games are recorded into it later', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    await svc.seasonService.sweep(DEC_NOW);
    play(ava, 'WWWWW', NOV + 3_600_000);
    await svc.seasonService.sweep(DEC_NOW + 1000);
    expect(seasonStore.get('2026-11')!.rows[0]).toMatchObject({ games: 3, wins: 3 });
    expect((await svc.seasonService.get('2026-11', ava.id, DEC_NOW)).rows[0]).toMatchObject({ games: 3, wins: 3 });
  });

  it('waits a minute past midnight, so a game being recorded at the stroke still lands in the month', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', ist('2026-11-30T23:59:50'));
    const midnight = ist('2026-12-01T00:00:00');
    expect(await svc.seasonService.sweep(midnight + 1000)).toEqual([]);
    play(ava, 'W', ist('2026-11-30T23:59:59'));
    expect(await svc.seasonService.sweep(midnight + svc.FREEZE_GRACE_MS)).toEqual(['2026-11']);
    expect(seasonStore.get('2026-11')!.rows[0].games).toBe(4);
  });

  it('survives a restart: a season frozen before is not frozen again, and its file is read back', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    await svc.seasonService.sweep(DEC_NOW);
    await seasonStore.flush();
    // The server goes down and comes back: memory is gone, the file stays.
    seasonStore.resetForTests(seasonFile);
    svc.seasonService.resetForTests();
    expect(seasonStore.has('2026-11')).toBe(true);
    expect(await svc.seasonService.sweep(DEC_NOW + 1000)).toEqual([]);
    expect(seasonStore.get('2026-11')!.rows[0]).toMatchObject({ displayName: 'Ava', wins: 3 });
  });

  it('back-fills every season that ended while the server was down', async () => {
    const [ava, ben] = [await addUser('Ava'), await addUser('Ben')];
    play(ava, 'WWW', ist('2026-08-15T12:00:00'));
    play(ben, 'WWW', ist('2026-10-15T12:00:00'));
    // No sweep in August, September or October: the server was off. Now it is mid-December.
    const frozen = await svc.seasonService.sweep(DEC_NOW);
    expect(frozen).toEqual(['2026-08', '2026-09', '2026-10', '2026-11']);
    expect(names(seasonStore.get('2026-08')!.rows)).toEqual(['Ava']);
    expect(seasonStore.get('2026-09')!.rows).toEqual([]);
    expect(names(seasonStore.get('2026-10')!.rows)).toEqual(['Ben']);
    expect(seasonStore.get('2026-10')!.podium).toEqual([{ userId: ben.id, place: 1 }]);
    expect(seasonStore.has('2026-12')).toBe(false);
    // Only seasons that had games are offered.
    expect((await svc.seasonService.list(DEC_NOW)).seasons.map((s) => s.key)).toEqual(['2026-10', '2026-08']);
  });

  it('a corrupt file is moved aside, not written over, and the seasons are rebuilt from history', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    await svc.seasonService.sweep(DEC_NOW);
    await seasonStore.flush();
    fs.writeFileSync(seasonFile, '{ not json');
    seasonStore.resetForTests(seasonFile);
    svc.seasonService.resetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await svc.seasonService.sweep(DEC_NOW)).toEqual(['2026-11']);
    expect(fs.readdirSync(dir).some((f) => f.startsWith('seasons.json.corrupt-'))).toBe(true);
    vi.restoreAllMocks();
  });
});

describe('season badges', () => {
  const badgesOf = (u: User) => userStore.byId(u.id)!.badges ?? {};

  it('hands the podium gold, silver and bronze, dated at the season end', async () => {
    const [ava, ben, cy, dee] = [await addUser('Ava'), await addUser('Ben'), await addUser('Cy'), await addUser('Dee')];
    play(ava, 'WWWW', NOV);
    play(ben, 'WWWL', NOV);
    play(cy, 'WWLL', NOV);
    play(dee, 'WLLL', NOV);
    await svc.seasonService.sweep(DEC_NOW);
    expect(badgesOf(ava)['season-2026-11-1']).toBe(time.seasonEnd('2026-11'));
    expect(badgesOf(ben)['season-2026-11-2']).toBe(time.seasonEnd('2026-11'));
    expect(badgesOf(cy)['season-2026-11-3']).toBe(time.seasonEnd('2026-11'));
    expect(Object.keys(badgesOf(dee)).filter((id) => id.startsWith('season-'))).toEqual([]);
  });

  it('awards each badge once: later sweeps and restarts keep the first date', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    await svc.seasonService.sweep(DEC_NOW);
    const first = badgesOf(ava)['season-2026-11-1'];
    await svc.seasonService.sweep(DEC_NOW + 5000);
    seasonStore.resetForTests(seasonFile);
    svc.seasonService.resetForTests();
    await svc.seasonService.sweep(DEC_NOW + 9000);
    expect(badgesOf(ava)['season-2026-11-1']).toBe(first);
    expect(Object.keys(badgesOf(ava)).filter((id) => id.startsWith('season-'))).toEqual(['season-2026-11-1']);
    expect(userStore.grantBadge(ava.id, 'season-2026-11-1', 5)).toBe(false);
    expect(badgesOf(ava)['season-2026-11-1']).toBe(first);
  });

  it('repairs a crash between the freeze and the badges: the next boot hands them out', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    // The season got frozen, but the badge never reached the account.
    await seasonStore.freeze({ key: '2026-11', frozenAt: DEC_NOW, rows: [{ rank: 1, userId: ava.id, displayName: 'Ava', games: 3, wins: 3, streak: 3 }], podium: [{ userId: ava.id, place: 1 }] });
    expect(badgesOf(ava)['season-2026-11-1']).toBeUndefined();
    await svc.seasonService.sweep(DEC_NOW);
    expect(badgesOf(ava)['season-2026-11-1']).toBe(time.seasonEnd('2026-11'));
  });

  it('gives nobody a badge for a win-less place or for too few games, and shared places share the badge', async () => {
    const [ava, ben, cy] = [await addUser('Ava'), await addUser('Ben'), await addUser('Cy')];
    play(ava, 'WW', NOV); // not ranked: 2 games
    play(ben, 'LLL', NOV); // ranked, no wins
    play(cy, 'LLL', NOV);
    await svc.seasonService.sweep(DEC_NOW);
    expect(seasonStore.get('2026-11')!.podium).toEqual([]);

    const [dan, eve] = [await addUser('Dan'), await addUser('Eve')];
    play(dan, 'WWL', OCT);
    play(eve, 'WWL', OCT);
    await svc.seasonService.sweep(DEC_NOW + 1000);
    expect(seasonStore.get('2026-10')!.podium).toEqual([
      { userId: dan.id, place: 1 },
      { userId: eve.id, place: 1 },
    ]);
  });

  it('shows on the profile with its name and icon, newest season first', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', NOV);
    play(ava, 'WWW', OCT);
    await svc.seasonService.sweep(DEC_NOW);
    const { buildProfile } = await import('../profile/profile.routes');
    const profile = buildProfile(userStore.byId(ava.id)!, ava.id);
    const season = profile.badges.filter((b) => b.id.startsWith('season-'));
    expect(season.map((b) => [b.id, b.name, b.icon])).toEqual([
      ['season-2026-11-1', 'Season champion Nov 2026', '🥇'],
      ['season-2026-10-1', 'Season champion Oct 2026', '🥇'],
    ]);
    expect(season[0].earnedAt).toBe(time.seasonEnd('2026-11'));
  });
});

describe('the routes', () => {
  async function login(user: User): Promise<string> {
    return authService.issueToken(user);
  }
  const get = (p: string, token?: string) => fetch(`${base}/api/leaderboard${p}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

  /** The current IST month's key, and one `n` months back. */
  const keyBack = (n: number): string => {
    let key = time.seasonKeyOf(Date.now());
    for (let i = 0; i < n; i++) {
      const [y, m] = key.split('-').map(Number);
      key = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    }
    return key;
  };
  const midMonth = (key: string): number => time.seasonStart(key) + 10 * 86_400_000;

  it('needs an account: no token is 401, a guest pass 403', async () => {
    expect((await get('/seasons')).status).toBe(401);
    expect((await get(`/seasons/${keyBack(0)}`)).status).toBe(401);
    const guest = guestTokens.issue({ guestId: 'guest-abc123', displayName: 'Visitor', roomCode: 'ABCD', roomCreatedAt: Date.now() }).token;
    expect((await get('/seasons', guest)).status).toBe(403);
    expect((await get(`/seasons/${keyBack(0)}`, guest)).status).toBe(403);
  });

  it('lists the running season and the past ones that had games', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', midMonth(keyBack(2)));
    const token = await login(ava);
    const res = await get('/seasons', token);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ current: keyBack(0), minGames: 3, seasons: [{ key: keyBack(2), label: time.seasonLabel(keyBack(2)) }] });
  });

  it('serves the running season live and a past one frozen', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', midMonth(keyBack(1)));
    play(ava, 'WW', Date.now() - 1000);
    const token = await login(ava);
    const now = (await (await get(`/seasons/${keyBack(0)}`, token)).json()) as { current: boolean; rows: { wins: number; you: boolean }[] };
    expect(now.current).toBe(true);
    expect(now.rows[0]).toMatchObject({ wins: 2, you: true });
    const past = (await (await get(`/seasons/${keyBack(1)}`, token)).json()) as { current: boolean; key: string; rows: { wins: number; rank: number }[] };
    expect(past).toMatchObject({ current: false, key: keyBack(1) });
    expect(past.rows[0]).toMatchObject({ wins: 3, rank: 1 });
  });

  it('turns bad season keys away', async () => {
    const ava = await addUser('Ava');
    play(ava, 'WWW', midMonth(keyBack(2)));
    const token = await login(ava);
    for (const bad of ['2026-13', '2026-00', '26-11', '2026-1', 'latest', '2026-11-01', '%20', '..%2F..', '99999-01']) {
      const res = await get(`/seasons/${bad}`, token);
      expect(res.status, bad).toBe(400);
      expect((await res.json()).error.message).toMatch(/2026-11/);
    }
    const [y, m] = keyBack(0).split('-').map(Number);
    const future = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    const futureRes = await get(`/seasons/${future}`, token);
    expect(futureRes.status).toBe(400);
    expect((await futureRes.json()).error.message).toMatch(/not started/);
    const tooEarly = await get(`/seasons/${keyBack(3)}`, token);
    expect(tooEarly.status).toBe(404);
    // The first game's own month and the running one are fine.
    expect((await get(`/seasons/${keyBack(2)}`, token)).status).toBe(200);
    expect((await get(`/seasons/${keyBack(0)}`, token)).status).toBe(200);
  });

  it('answers any past month as empty-but-valid once games exist, and none before the first game', async () => {
    const token = await login(await addUser('Ava'));
    // No games at all yet: only the running season exists.
    expect((await get(`/seasons/${keyBack(1)}`, token)).status).toBe(404);
    expect((await get(`/seasons/${keyBack(0)}`, token)).status).toBe(200);
  });
});

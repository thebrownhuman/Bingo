import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';

/**
 * Profiles and avatar photos against the real HTTP server and file-backed
 * store, in temp dirs: auth, upload checks (type by magic bytes, size cap,
 * rate limit), serving, and the profile itself.
 */

type App = typeof import('../app');
let app: App;
let userStore: typeof import('../db/userStore').userStore;
let avatarPhotos: typeof import('./avatar.photos').avatarPhotos;
let guestTokens: typeof import('../guest/guest.token').guestTokens;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;
let playersDir: string;
let avatarsDir: string;

beforeAll(async () => {
  playersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-profile-players-'));
  avatarsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-profile-avatars-'));
  process.env.BINGO_PLAYERS_DIR = playersDir;
  process.env.BINGO_AVATARS_DIR = avatarsDir;
  vi.resetModules();
  app = await import('../app');
  ({ userStore } = await import('../db/userStore'));
  ({ avatarPhotos } = await import('./avatar.photos'));
  ({ guestTokens } = await import('../guest/guest.token'));
  server = await app.startServer(0, { allowedOrigins: [] });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  await server.close();
  delete process.env.BINGO_PLAYERS_DIR;
  delete process.env.BINGO_AVATARS_DIR;
  fs.rmSync(playersDir, { recursive: true, force: true });
  fs.rmSync(avatarsDir, { recursive: true, force: true });
});

beforeEach(() => avatarPhotos.resetLimits());

let seq = 0;
async function account(extra: Partial<User> = {}): Promise<{ user: User; token: string }> {
  seq += 1;
  const username = `prof${seq}`;
  const user: User = {
    id: `id-${username}`,
    username,
    passwordHash: bcrypt.hashSync('pw-123456', 4),
    displayName: `Player ${seq}`,
    role: 'player',
    tokenVersion: 0,
    mustChangePassword: false,
    games: [],
    ...extra,
  };
  await userStore.upsert(user);
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'pw-123456' }),
  });
  const body = (await res.json()) as { token: string };
  return { user, token: body.token };
}

const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(32, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);

async function upload(token: string | null, bytes: Buffer, type = 'image/webp') {
  const res = await fetch(`${base}/api/profile/me/photo`, {
    method: 'POST',
    headers: { 'Content-Type': type, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: bytes,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function api(method: string, url: string, token: string | null, body?: unknown) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe('photo upload', () => {
  it('refuses without a token, and refuses a guest pass', async () => {
    expect((await upload(null, WEBP)).status).toBe(401);
    const { token } = guestTokens.issue({ guestId: 'guest-abc', displayName: 'Gus', roomCode: 'ABCD', roomCreatedAt: Date.now() });
    const reply = await upload(token, WEBP);
    expect(reply.status).toBe(403);
    expect(reply.body.error.code).toBe('guest_forbidden');
  });

  it('accepts webp, jpeg and png by their bytes, and serves the current one with safe headers', async () => {
    const { user, token } = await account();
    for (const [bytes, type] of [
      [PNG, 'image/png'],
      [JPEG, 'image/jpeg'],
      [WEBP, 'image/webp'],
    ] as const) {
      const reply = await upload(token, bytes, 'application/octet-stream');
      expect(reply.status).toBe(200);
      const url: string = reply.body.avatar.photoUrl;
      expect(url).toMatch(new RegExp(`^/api/avatars/${user.id}/[a-f0-9]{32}$`));
      const served = await fetch(`${base}${url}`);
      expect(served.status).toBe(200);
      expect(served.headers.get('content-type')).toBe(type);
      expect(served.headers.get('x-content-type-options')).toBe('nosniff');
      expect(served.headers.get('cache-control')).toContain('max-age=31536000');
      expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true);
    }
    // Only the last photo is kept; earlier tokens are gone.
    await new Promise((r) => setTimeout(r, 50));
    expect(fs.readdirSync(avatarsDir).filter((f) => f.startsWith(user.id))).toHaveLength(1);
  });

  it('refuses a file that is not an image, whatever its name or type says (spoofed extension)', async () => {
    const { token } = await account();
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const reply = await upload(token, html, 'image/webp');
    expect(reply.status).toBe(415);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect((await upload(token, svg, 'image/svg+xml')).status).toBe(415);
    const gif = Buffer.from('GIF89a......');
    expect((await upload(token, gif, 'image/gif')).status).toBe(415);
    expect((await upload(token, Buffer.alloc(0), 'image/png')).status).toBe(415);
  });

  it('refuses a file over the size cap', async () => {
    const { token } = await account();
    const big = Buffer.concat([WEBP, Buffer.alloc(210 * 1024, 1)]);
    const reply = await upload(token, big);
    expect(reply.status).toBe(413);
    expect(reply.body.error.message).toMatch(/too big/);
  });

  it('rate-limits uploads per account', async () => {
    const { token } = await account();
    const other = await account();
    for (let i = 0; i < 10; i++) expect((await upload(token, PNG)).status).toBe(200);
    expect((await upload(token, PNG)).status).toBe(429);
    expect((await upload(other.token, PNG)).status).toBe(200);
  });

  it('serves no photo for a made-up or old token, or a path-like id', async () => {
    const { user, token } = await account();
    const first = (await upload(token, PNG)).body.avatar.photoUrl;
    await upload(token, JPEG);
    expect((await fetch(`${base}${first}`)).status).toBe(404);
    expect((await fetch(`${base}/api/avatars/${user.id}/${'a'.repeat(32)}`)).status).toBe(404);
    expect((await fetch(`${base}/api/avatars/..%2F..%2Fetc/${'a'.repeat(32)}`)).status).toBe(404);
  });

  it('remove photo falls back to the emoji, and the default look after that', async () => {
    const { token } = await account();
    expect((await api('PUT', '/api/profile/me/avatar', token, { emoji: '🦊', color: 'coral' })).body.avatar).toEqual({ emoji: '🦊', color: 'coral', photoUrl: null });
    const photo = (await upload(token, PNG)).body.avatar;
    expect(photo.emoji).toBe('🦊');
    expect(photo.photoUrl).toBeTruthy();
    expect((await api('DELETE', '/api/profile/me/photo', token)).body.avatar).toEqual({ emoji: '🦊', color: 'coral', photoUrl: null });
    expect((await api('DELETE', '/api/profile/me/avatar', token)).body.avatar).toBeNull();
  });
});

describe('emoji avatar', () => {
  it('only takes emojis and colours from the lists', async () => {
    const { token } = await account();
    expect((await api('PUT', '/api/profile/me/avatar', token, { emoji: '<b>', color: 'coral' })).status).toBe(400);
    expect((await api('PUT', '/api/profile/me/avatar', token, { emoji: '🦊', color: '#fff' })).status).toBe(400);
    expect((await api('PUT', '/api/profile/me/avatar', null, { emoji: '🦊', color: 'coral' })).status).toBe(401);
  });

  it('shows on the leaderboard', async () => {
    const { user, token } = await account({ gamesPlayed: 1, gamesWon: 1, games: [{ roomCode: 'ABCD', playedAt: new Date().toISOString(), opponents: ['X'], won: true }] });
    await api('PUT', '/api/profile/me/avatar', token, { emoji: '🐼', color: 'mint' });
    const board = await api('GET', '/api/leaderboard?period=all', token);
    const row = board.body.rows.find((r: { userId: string }) => r.userId === user.id);
    expect(row.avatar).toEqual({ emoji: '🐼', color: 'mint', photoUrl: null });
  });
});

describe('GET /api/profile/:userId', () => {
  it('needs an account: no token is 401, a guest pass is 403', async () => {
    const { user } = await account();
    expect((await api('GET', `/api/profile/${user.id}`, null)).status).toBe(401);
    const { token } = guestTokens.issue({ guestId: 'guest-xyz', displayName: 'Gus', roomCode: 'ABCD', roomCreatedAt: Date.now() });
    expect((await api('GET', `/api/profile/${user.id}`, token)).status).toBe(403);
  });

  it('shows stats, badges with how to earn them, recent games and head-to-head from the viewer side', async () => {
    const viewer = await account();
    const { user } = await account();
    userStore.recordGame(user.id, {
      roomCode: 'ABCD',
      playedAt: new Date().toISOString(),
      opponents: [viewer.user.displayName],
      won: true,
      calls: 16,
      coWin: false,
      winners: [user.displayName],
      winnerIds: [user.id],
      lines: 5,
      opponentIds: [viewer.user.id],
      turns: 8,
      trailedBy: 0,
      seats: 2,
    });
    const reply = await api('GET', `/api/profile/${user.id}`, viewer.token);
    expect(reply.status).toBe(200);
    const p = reply.body;
    expect(p.you).toBe(false);
    expect(p.stats).toMatchObject({ games: 1, wins: 1, winRate: 1, currentStreak: 1, bestStreak: 1, fastestWin: 16, fastestWin6: null });
    expect(p.stats.bots.lethal).toEqual({ games: 0, wins: 0 });
    const earned = p.badges.filter((b: { earnedAt: number | null }) => b.earnedAt !== null).map((b: { id: string }) => b.id);
    expect(earned).toEqual(expect.arrayContaining(['first-bingo', 'speedster', 'perfect-card']));
    const locked = p.badges.find((b: { id: string }) => b.id === 'century');
    expect(locked.earnedAt).toBeNull();
    expect(locked.how).toMatch(/100 games/);
    expect(p.recent[0]).toMatchObject({ won: true, calls: 16, lines: 5 });
    // Stored as the owner's 1-0 against the viewer: the viewer sees 0-1.
    expect(p.versus).toEqual({ wins: 0, losses: 1, games: 1 });
    expect(p.rivals[0]).toMatchObject({ userId: viewer.user.id, wins: 1, losses: 0, games: 1 });
    expect(JSON.stringify(p)).not.toMatch(/god/i);
    expect(p).not.toHaveProperty('passwordHash');
  });

  it('`me` is your own profile, with no versus line', async () => {
    const { user, token } = await account();
    const p = (await api('GET', '/api/profile/me', token)).body;
    expect(p.userId).toBe(user.id);
    expect(p.you).toBe(true);
    expect(p.versus).toBeNull();
    expect(typeof p.memberSince).toBe('number');
  });

  it('404s an unknown id', async () => {
    const { token } = await account();
    expect((await api('GET', '/api/profile/nobody-here', token)).status).toBe(404);
  });
});

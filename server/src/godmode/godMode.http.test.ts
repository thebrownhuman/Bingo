import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';

/**
 * The grant/revoke route and the stored flag, against the real HTTP server
 * and the real file-backed user store (in a temp dir).
 */

type App = typeof import('../app');
type Store = typeof import('../db/userStore').userStore;

let dir: string;
let app: App;
let userStore: Store;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-godmode-'));
  process.env.BINGO_PLAYERS_DIR = dir;
  vi.resetModules();
  app = await import('../app');
  ({ userStore } = await import('../db/userStore'));
  server = await app.startServer(0);
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  await server.close();
  delete process.env.BINGO_PLAYERS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
async function createUser(prefix: string, role: User['role'] = 'player'): Promise<User> {
  seq += 1;
  const username = `${prefix}${seq}`;
  const user: User = {
    id: `id-${username}`,
    username,
    passwordHash: bcrypt.hashSync('pass-word-123', 4),
    displayName: username.toUpperCase(),
    role,
    tokenVersion: 0,
    mustChangePassword: false,
    games: [],
  };
  await userStore.upsert(user);
  return user;
}

async function request(method: string, url: string, { token, body }: { token?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function tokenOf(user: User): Promise<string> {
  const login = await request('POST', '/api/auth/login', { body: { username: user.username, password: 'pass-word-123' } });
  expect(login.status).toBe(200);
  return login.body.token;
}

const grant = (token: string | undefined, userId: unknown, on: unknown) => request('POST', '/api/admin/users/god-mode', { token, body: { userId, on } });

describe('POST /api/admin/users/god-mode', () => {
  it('an admin grants and revokes it for a player; the flag is stored and listed for admins', async () => {
    const admin = await createUser('boss', 'admin');
    const pat = await createUser('pat');
    const token = await tokenOf(admin);

    expect(userStore.hasGodMode(pat.id)).toBe(false);
    expect(await grant(token, pat.id, true)).toEqual({ status: 200, body: { ok: true, godMode: true } });
    expect(userStore.hasGodMode(pat.id)).toBe(true);
    expect(userStore.byId(pat.id)!.godMode).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, `${pat.username}.json`), 'utf-8')).godMode).toBe(true);
    const listed = (await request('GET', '/api/admin/users', { token })).body.users;
    expect(listed.find((u: any) => u.id === pat.id).godMode).toBe(true);
    expect(listed.find((u: any) => u.id === admin.id).godMode).toBe(false);

    expect(await grant(token, pat.id, false)).toEqual({ status: 200, body: { ok: true, godMode: false } });
    expect(userStore.hasGodMode(pat.id)).toBe(false);
    // Revoked leaves the file as it was before any grant: no flag at all.
    expect('godMode' in JSON.parse(fs.readFileSync(path.join(dir, `${pat.username}.json`), 'utf-8'))).toBe(false);
  });

  it('tells the socket layer after each saved change, and not after a refusal', async () => {
    const { onGodModeGranted } = await import('./godModeGrants');
    const heard: Array<[string, boolean]> = [];
    const stop = onGodModeGranted((userId, on) => heard.push([userId, on]));
    try {
      const admin = await createUser('adm', 'admin');
      const pat = await createUser('pat');
      const token = await tokenOf(admin);
      await grant(token, pat.id, true);
      await grant(token, pat.id, false);
      await grant(token, admin.id, false);
      await grant(token, 'nobody', true);
      expect(heard).toEqual([
        [pat.id, true],
        [pat.id, false],
      ]);
    } finally {
      stop();
    }
  });

  it('a super admin can grant it too', async () => {
    const root = await createUser('root', 'super_admin');
    const pat = await createUser('pat');
    expect((await grant(await tokenOf(root), pat.id, true)).status).toBe(200);
    expect(userStore.hasGodMode(pat.id)).toBe(true);
  });

  it('refuses players and anonymous callers, and changes nothing', async () => {
    const pat = await createUser('pat');
    const sam = await createUser('sam');
    const patToken = await tokenOf(pat);

    expect((await grant(patToken, sam.id, true)).status).toBe(403);
    expect((await grant(patToken, pat.id, true)).status).toBe(403);
    expect((await grant(undefined, pat.id, true)).status).toBe(401);
    expect(userStore.hasGodMode(pat.id)).toBe(false);
    expect(userStore.hasGodMode(sam.id)).toBe(false);
  });

  it('only targets an existing player account: never a guest, a bot, an unknown id or an admin', async () => {
    const admin = await createUser('boss', 'admin');
    const other = await createUser('chief', 'admin');
    const token = await tokenOf(admin);

    for (const id of ['guest-abc123', 'bot-1', 'nobody']) expect((await grant(token, id, true)).status).toBe(404);
    expect(await grant(token, other.id, false)).toEqual({ status: 403, body: { error: { message: 'Admin accounts always have this.' } } });
    for (const body of [{ userId: '', on: true }, { userId: other.id }, { userId: other.id, on: 'yes' }, { on: true }]) {
      expect((await request('POST', '/api/admin/users/god-mode', { token, body })).status).toBe(400);
    }
  });

  it('a password change saved meanwhile survives the grant', async () => {
    const admin = await createUser('boss', 'admin');
    const pat = await createUser('pat');
    const token = await tokenOf(admin);
    const changed = { ...userStore.byId(pat.id)!, passwordHash: 'changed-hash' };
    // Lands first (queued before the grant reads), bumping tokenVersion.
    const save = userStore.upsert(changed, { revokeSessions: true });
    const granted = grant(token, pat.id, true);
    await save;
    expect((await granted).status).toBe(200);
    const stored = userStore.byId(pat.id)!;
    expect(stored.passwordHash).toBe('changed-hash');
    expect(stored.godMode).toBe(true);
  });
});

describe('userStore.hasGodMode', () => {
  it('is true for admin-tier accounts without any grant, and false for unknown ids', async () => {
    const admin = await createUser('boss', 'admin');
    const root = await createUser('root', 'super_admin');
    expect(userStore.hasGodMode(admin.id)).toBe(true);
    expect(userStore.hasGodMode(root.id)).toBe(true);
    expect(userStore.hasGodMode('guest-xyz')).toBe(false);
    expect(userStore.hasGodMode('bot-3')).toBe(false);
  });

  it('only an explicit true counts, and a false is not written to the file', async () => {
    const pat = await createUser('pat');
    await userStore.upsert({ ...userStore.byId(pat.id)!, godMode: false });
    expect(userStore.hasGodMode(pat.id)).toBe(false);
    expect('godMode' in JSON.parse(fs.readFileSync(path.join(dir, `${pat.username}.json`), 'utf-8'))).toBe(false);
  });
});

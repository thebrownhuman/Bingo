import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../types';

/**
 * Push routes, storage and sending against the real HTTP server with temp
 * dirs. `web-push` is mocked: nothing leaves the machine.
 */

const webpushMock = vi.hoisted(() => ({
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn(async () => ({ statusCode: 201 })),
}));
vi.mock('web-push', () => ({ default: webpushMock, ...webpushMock }));

type App = typeof import('../app');
type Store = typeof import('../db/userStore').userStore;
type PushStore = typeof import('./push.store').pushStore;
type PushService = typeof import('./push.service').pushService;
type Auth = typeof import('../auth/auth.service').authService;

let playersDir: string;
let pushDir: string;
let app: App;
let userStore: Store;
let pushStore: PushStore;
let pushService: PushService;
let authService: Auth;
let MAX_DEVICES: number;
let server: Awaited<ReturnType<App['startServer']>>;
let base: string;

const VAPID_ENV = {
  VAPID_PUBLIC_KEY: Buffer.alloc(65, 4).toString('base64url'),
  VAPID_PRIVATE_KEY: Buffer.alloc(32, 7).toString('base64url'),
  VAPID_SUBJECT: 'mailto:admin@example.invalid',
};

beforeAll(async () => {
  playersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-push-players-'));
  pushDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-push-subs-'));
  process.env.BINGO_PLAYERS_DIR = playersDir;
  process.env.BINGO_PUSH_DIR = pushDir;
  Object.assign(process.env, VAPID_ENV);
  vi.resetModules();
  app = await import('../app');
  ({ userStore } = await import('../db/userStore'));
  ({ pushStore, MAX_DEVICES_PER_USER: MAX_DEVICES } = await import('./push.store'));
  ({ pushService } = await import('./push.service'));
  ({ authService } = await import('../auth/auth.service'));
  server = await app.startServer(0);
  base = `http://127.0.0.1:${server.port}`;
});

beforeEach(() => {
  pushService.configure(VAPID_ENV);
  webpushMock.sendNotification.mockReset();
  webpushMock.sendNotification.mockResolvedValue({ statusCode: 201 });
  // Every test uses fresh accounts, so the per-account route limit never carries over.
});

afterEach(async () => {
  await pushStore.flush();
});

afterAll(async () => {
  await server.close();
  for (const key of ['BINGO_PLAYERS_DIR', 'BINGO_PUSH_DIR', ...Object.keys(VAPID_ENV)]) delete process.env[key];
  fs.rmSync(playersDir, { recursive: true, force: true });
  fs.rmSync(pushDir, { recursive: true, force: true });
});

let seq = 0;
async function createUser(): Promise<{ user: User; token: string }> {
  seq += 1;
  const username = `pushy${seq}`;
  const user: User = {
    id: `id-${username}`,
    username,
    passwordHash: 'x',
    displayName: username.toUpperCase(),
    role: 'player',
    tokenVersion: 0,
    mustChangePassword: false,
    games: [],
  };
  const saved = await userStore.upsert(user);
  return { user: saved, token: authService.issueToken(saved) };
}

function subscription(n: number, host = 'fcm.googleapis.com') {
  return {
    endpoint: `https://${host}/fcm/send/device-${n}`,
    expirationTime: null,
    keys: { p256dh: Buffer.alloc(65, n % 250).toString('base64url'), auth: Buffer.alloc(16, n % 250).toString('base64url') },
  };
}

async function request(method: string, url: string, { token, body }: { token?: string; body?: unknown } = {}) {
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

const tick = () => new Promise((r) => setTimeout(r, 20));

describe('GET /api/push/key', () => {
  it('gives the public key while push is configured', async () => {
    const reply = await request('GET', '/api/push/key');
    expect(reply).toEqual({ status: 200, body: { enabled: true, publicKey: VAPID_ENV.VAPID_PUBLIC_KEY } });
  });

  it('says disabled when any VAPID setting is missing, and subscribe answers 404', async () => {
    expect(pushService.configure({ ...VAPID_ENV, VAPID_PRIVATE_KEY: '' })).toBe(false);
    expect((await request('GET', '/api/push/key')).body).toEqual({ enabled: false });
    const { token } = await createUser();
    expect((await request('POST', '/api/push/subscribe', { token, body: subscription(1) })).status).toBe(404);
  });

  it('turns off without throwing when web-push rejects the keys', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    webpushMock.setVapidDetails.mockImplementationOnce(() => {
      throw new Error('bad key');
    });
    expect(pushService.configure(VAPID_ENV)).toBe(false);
    expect(pushService.enabled).toBe(false);
    error.mockRestore();
  });

  it('is off with no env at all', () => {
    expect(pushService.configure({})).toBe(false);
    expect(pushService.publicKey).toBeNull();
  });
});

describe('POST /api/push/subscribe and /unsubscribe', () => {
  it('needs a signed-in account', async () => {
    expect((await request('POST', '/api/push/subscribe', { body: subscription(1) })).status).toBe(401);
  });

  it('refuses a guest pass', async () => {
    const { guestTokens } = await import('../guest/guest.token');
    const { token } = guestTokens.issue({ guestId: 'guest-abc', displayName: 'Gus', roomCode: 'ZZZZ', roomCreatedAt: 1 });
    const reply = await request('POST', '/api/push/subscribe', { token, body: subscription(1) });
    expect(reply.status).toBe(403);
    expect(reply.body.error.code).toBe('guest_forbidden');
  });

  it.each([
    ['http endpoint', { ...subscription(1), endpoint: 'http://fcm.googleapis.com/fcm/send/x' }],
    ['unknown push host', subscription(1, 'evil.example.com')],
    ['internal host', { ...subscription(1), endpoint: 'https://localhost/x' }],
    ['short p256dh', { ...subscription(1), keys: { p256dh: Buffer.alloc(30).toString('base64url'), auth: Buffer.alloc(16).toString('base64url') } }],
    ['long auth', { ...subscription(1), keys: { p256dh: Buffer.alloc(65).toString('base64url'), auth: Buffer.alloc(40).toString('base64url') } }],
    ['no keys', { endpoint: subscription(1).endpoint }],
    ['bad expiration', { ...subscription(1), expirationTime: 'soon' }],
    ['not an object', 'nope'],
  ])('rejects %s with 400', async (_label, body) => {
    const { token } = await createUser();
    const reply = await request('POST', '/api/push/subscribe', { token, body: { subscription: body } });
    expect(reply.status).toBe(400);
  });

  it('stores the device on disk, and unsubscribe removes it', async () => {
    const { user, token } = await createUser();
    expect((await request('POST', '/api/push/subscribe', { token, body: { subscription: subscription(1, 'updates.push.services.mozilla.com') } })).status).toBe(204);
    await pushStore.flush();
    const file = path.join(pushDir, `${user.id}.json`);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toHaveLength(1);
    expect(pushStore.list(user.id)[0].endpoint).toContain('mozilla.com');

    const endpoint = pushStore.list(user.id)[0].endpoint;
    expect((await request('POST', '/api/push/unsubscribe', { token, body: { endpoint } })).status).toBe(204);
    await pushStore.flush();
    expect(pushStore.list(user.id)).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it(`keeps at most 5 devices per account, dropping the oldest`, async () => {
    const { user, token } = await createUser();
    for (let n = 1; n <= MAX_DEVICES + 2; n++) {
      expect((await request('POST', '/api/push/subscribe', { token, body: subscription(100 + n) })).status).toBe(204);
    }
    const endpoints = pushStore.list(user.id).map((s) => s.endpoint);
    expect(endpoints).toHaveLength(MAX_DEVICES);
    expect(endpoints[0]).toContain('device-103');
    expect(endpoints[MAX_DEVICES - 1]).toContain(`device-${100 + MAX_DEVICES + 2}`);
  });

  it('subscribing the same endpoint again does not add a device, and moving it to another account removes it from the first', async () => {
    const a = await createUser();
    const b = await createUser();
    await request('POST', '/api/push/subscribe', { token: a.token, body: subscription(7) });
    await request('POST', '/api/push/subscribe', { token: a.token, body: subscription(7) });
    expect(pushStore.list(a.user.id)).toHaveLength(1);
    await request('POST', '/api/push/subscribe', { token: b.token, body: subscription(7) });
    expect(pushStore.list(a.user.id)).toHaveLength(0);
    expect(pushStore.list(b.user.id)).toHaveLength(1);
  });

  it('rate-limits subscribe and unsubscribe per account with 429', async () => {
    const { token } = await createUser();
    let last = 0;
    for (let n = 0; n < 31; n++) {
      last = (await request('POST', '/api/push/unsubscribe', { token, body: { endpoint: 'https://fcm.googleapis.com/x' } })).status;
    }
    expect(last).toBe(429);
  });

  it('survives a reload from disk', async () => {
    const { user, token } = await createUser();
    await request('POST', '/api/push/subscribe', { token, body: subscription(42) });
    await pushStore.flush();
    pushStore.resetForTests();
    expect(pushStore.list(user.id).map((s) => s.endpoint)).toEqual([subscription(42).endpoint]);
  });
});

describe('sending', () => {
  const alert = { title: 'Your turn', body: 'go', tag: 'bingo-room-AB12', url: '/bingo/room/AB12', ttl: 60 };

  it('sends to every device with the Angular service worker payload, and does nothing while off', async () => {
    const { user, token } = await createUser();
    await request('POST', '/api/push/subscribe', { token, body: subscription(1) });
    await request('POST', '/api/push/subscribe', { token, body: subscription(2) });
    pushService.sendToUser(user.id, alert);
    await tick();
    expect(webpushMock.sendNotification).toHaveBeenCalledTimes(2);
    const [target, payload, options] = webpushMock.sendNotification.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>];
    expect(target).toMatchObject({ endpoint: subscription(1).endpoint });
    expect(options).toMatchObject({ TTL: 60 });
    expect(JSON.parse(payload)).toEqual({
      notification: expect.objectContaining({
        title: 'Your turn',
        tag: 'bingo-room-AB12',
        data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/bingo/room/AB12' } } },
      }),
    });

    webpushMock.sendNotification.mockClear();
    pushService.configure({});
    pushService.sendToUser(user.id, alert);
    await tick();
    expect(webpushMock.sendNotification).not.toHaveBeenCalled();
  });

  it.each([404, 410])('deletes a subscription the push service answers %i for', async (statusCode) => {
    const { user, token } = await createUser();
    await request('POST', '/api/push/subscribe', { token, body: subscription(1) });
    await request('POST', '/api/push/subscribe', { token, body: subscription(2) });
    webpushMock.sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith('device-1')) throw Object.assign(new Error('gone'), { statusCode });
      return { statusCode: 201 };
    });
    pushService.sendToUser(user.id, alert);
    await tick();
    await pushStore.flush();
    expect(pushStore.list(user.id).map((s) => s.endpoint)).toEqual([subscription(2).endpoint]);
  });

  it('keeps the subscription and logs on other failures, never throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { user, token } = await createUser();
    await request('POST', '/api/push/subscribe', { token, body: subscription(1) });
    webpushMock.sendNotification.mockRejectedValue(Object.assign(new Error('busy'), { statusCode: 500 }));
    expect(() => pushService.sendToUser(user.id, alert)).not.toThrow();
    await tick();
    expect(pushStore.list(user.id)).toHaveLength(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('sends nothing to ids that are not accounts (bots, guests)', async () => {
    pushService.sendToUser('bot-123', alert);
    pushService.sendToUser('guest-123', alert);
    await tick();
    expect(webpushMock.sendNotification).not.toHaveBeenCalled();
  });
});

describe('dropping subscriptions', () => {
  it('forgets every device when the account is signed out everywhere (password reset, account delete)', async () => {
    const { user, token } = await createUser();
    await request('POST', '/api/push/subscribe', { token, body: subscription(1) });
    await request('POST', '/api/push/subscribe', { token, body: subscription(2) });
    const { notifySessionsRevoked } = await import('../auth/sessionRevocation');
    notifySessionsRevoked(user.id);
    await tick();
    await pushStore.flush();
    expect(pushStore.list(user.id)).toEqual([]);
    expect(fs.existsSync(path.join(pushDir, `${user.id}.json`))).toBe(false);
  });
});

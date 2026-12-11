import fs from 'node:fs';
import {
  ADMIN_FOR_PROJECT,
  ADMIN_NEW_PASSWORD,
  ADMIN_STATE_FILE,
  API_URL,
  PLAYER_PASSWORD,
  PLAYER_TEMP_PASSWORD,
  SEED_ADMIN_PASSWORD,
  SEED_ADMIN_USERNAME,
} from './env';

/**
 * Direct calls to the API server, for test setup only. Everything a player
 * does in a test goes through the UI.
 *
 * This is the one place that knows how accounts get a working password.
 * The server makes an account change its password first (`mustChangePassword`)
 * after the seed and after an admin creates or resets it. The harness clears
 * it on the seeded accounts (scripts/start-server.cjs); for accounts made
 * here the change happens here, so tests get an account that can sign in and
 * play straight away. tests/forced-password.spec.ts covers the change itself
 * in the browser.
 */

export interface TestUser {
  id: string;
  username: string;
  password: string;
  displayName: string;
}

interface LoginResult {
  token: string;
  user: { userId: string; username: string; displayName: string; role: string; mustChangePassword?: boolean };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) throw new ApiError(res.status, `${method} ${path} -> ${res.status}: ${json.error?.message ?? 'no message'}`);
  return json as T;
}

export function login(username: string, password: string): Promise<LoginResult> {
  return call<LoginResult>('POST', '/api/auth/login', { username, password });
}

/** Signs in and, if the server asks for it, changes the password first. Returns the password that now works and a usable token. */
export async function loginReady(
  username: string,
  password: string,
  newPassword: string,
): Promise<{ password: string; token: string; userId: string }> {
  const result = await login(username, password);
  if (!result.user.mustChangePassword) return { password, token: result.token, userId: result.user.userId };
  const changed = await call<{ token: string }>(
    'POST',
    '/api/auth/change-password',
    { currentPassword: password, newPassword },
    result.token,
  );
  return { password: newPassword, token: changed.token, userId: result.user.userId };
}

export interface AdminState {
  username: string;
  password: string;
  token: string;
}

/**
 * Run once per test run (global setup): makes every e2e admin account usable
 * (following a forced password change) and saves their passwords and tokens.
 */
export async function prepareAdmins(): Promise<void> {
  const states: Record<string, AdminState> = {};
  for (const username of new Set(Object.values(ADMIN_FOR_PROJECT))) {
    const ready = await loginReady(username, SEED_ADMIN_PASSWORD, ADMIN_NEW_PASSWORD);
    states[username] = { username, password: ready.password, token: ready.token };
  }
  fs.writeFileSync(ADMIN_STATE_FILE, JSON.stringify(states, null, 2));
}

/** A prepared admin account; by default the one setup calls use. */
export function adminState(username = SEED_ADMIN_USERNAME): AdminState {
  const states = JSON.parse(fs.readFileSync(ADMIN_STATE_FILE, 'utf8')) as Record<string, AdminState>;
  return states[username];
}

let counter = 0;
/** Unique per worker process and per call, and a valid username (3-32 of [a-z0-9_.-]). */
function uniqueUsername(displayName: string): string {
  const slug = displayName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'player';
  counter += 1;
  return `${slug}-${process.pid.toString(36)}${Date.now().toString(36).slice(-5)}${counter}`;
}

/** Creates a player account through the admin API and returns one that can sign in and play. */
export async function createPlayer(displayName: string): Promise<TestUser> {
  const username = uniqueUsername(displayName);
  const { token } = adminState();
  const created = await call<{ user: { id: string } }>(
    'POST',
    '/api/admin/users',
    { username, password: PLAYER_TEMP_PASSWORD, displayName },
    token,
  );
  const ready = await loginReady(username, PLAYER_TEMP_PASSWORD, PLAYER_PASSWORD);
  return { id: created.user.id, username, password: ready.password, displayName };
}

/** Admin API: sets a new password; the player must change it at next sign-in. */
export async function resetPassword(userId: string, newPassword: string): Promise<void> {
  await call('POST', '/api/admin/users/password', { userId, newPassword }, adminState().token);
}

/** The HTTP status and error code a GET answers with for `token`. */
export async function getStatus(path: string, token: string): Promise<{ status: number; code?: string }> {
  const res = await fetch(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
  return { status: res.status, code: json.error?.code };
}

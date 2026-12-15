import { Injectable, signal } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthUser } from './models';
import { serverUrl } from './server.config';
import { getOrCreateDeviceId, safeLocalStorage } from './socket-utils';

const STORAGE_KEY = 'bingo-party-auth';
/** Older builds stored the plaintext password here for "remember me" — wiped on startup. */
const LEGACY_REMEMBER_KEY = 'bingo-party-remember';

interface StoredAuth {
  token: string;
  user: AuthUser;
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  readonly current = signal<StoredAuth | null>(this.readStorage());

  constructor(private http: HttpClient) {
    localStorage.removeItem(LEGACY_REMEMBER_KEY);
  }

  /** The session token, or null once it has expired (the server would reject it anyway). */
  get token(): string | null {
    const token = this.current()?.token ?? null;
    return token && !isExpired(token) ? token : null;
  }

  get user(): AuthUser | null {
    return this.current()?.user ?? null;
  }

  /** Signed in with a guest pass (see `joinAsGuest`), not an account. */
  get isGuest(): boolean {
    return this.current()?.user?.guest === true;
  }

  /** The room a guest pass is for, or null for an account (or nobody). */
  get guestRoomCode(): string | null {
    const user = this.current()?.user;
    return user?.guest === true && typeof user.roomCode === 'string' ? user.roomCode : null;
  }

  /** The signed-in account has to change its password before anything else (see the change-password route). */
  get mustChangePassword(): boolean {
    return this.current()?.user?.mustChangePassword === true;
  }

  /** The server refused a call with "Password change required.": remember it, so the guards keep this session on the change screen. */
  markPasswordChangeRequired(): void {
    const current = this.current();
    if (!current || current.user.mustChangePassword === true) return;
    this.store({ ...current, user: { ...current.user, mustChangePassword: true } });
  }

  /** `remember` asks the server for a long-lived (30-day) token instead of the default 12h one. */
  async login(username: string, password: string, remember = false): Promise<void> {
    const result = await firstValueFrom(
      this.http.post<StoredAuth>(`${serverUrl()}/api/auth/login`, { username, password, remember })
    );
    this.store(result);
  }

  /**
   * Keeps a session the server issued for another way in (passkey, Google):
   * the same token and account shape as a password sign-in. Refuses anything
   * that isn't an account session.
   */
  adoptSession(result: { token?: unknown; user?: AuthUser } | null | undefined): void {
    if (!result || typeof result.token !== 'string' || !result.user || result.user.guest === true || typeof result.user.userId !== 'string') {
      throw new Error('Unexpected sign-in reply.');
    }
    this.store({ token: result.token, user: result.user });
  }

  /**
   * Gets a guest pass for one room (invite links only): no account, no
   * password, just a display name. The server checks the room is open and
   * the name is free; the pass works for that room only, for a few hours.
   * This browser's device id goes along, so a guest the host removed can't
   * come back on a fresh pass (a private window or another browser can).
   */
  async joinAsGuest(roomCode: string, displayName: string, avatar?: { emoji: string; color: string }): Promise<void> {
    const deviceId = getOrCreateDeviceId(safeLocalStorage());
    const body = avatar ? { roomCode, displayName, deviceId, avatar } : { roomCode, displayName, deviceId };
    const result = await firstValueFrom(this.http.post<StoredAuth>(`${serverUrl()}/api/guest/join`, body));
    if (!result?.token || result.user?.guest !== true) throw new Error('Unexpected guest pass reply.');
    this.store({ token: result.token, user: result.user });
  }

  /**
   * Today's daily challenge as a guest (never ranked): the server makes the
   * room and a guest pass for it. Resolves with the room code.
   */
  async startDailyAsGuest(displayName: string): Promise<string> {
    const deviceId = getOrCreateDeviceId(safeLocalStorage());
    const result = await firstValueFrom(
      this.http.post<StoredAuth & { roomCode: string }>(`${serverUrl()}/api/daily/guest`, { displayName, deviceId })
    );
    if (!result?.token || result.user?.guest !== true || typeof result.roomCode !== 'string') throw new Error('Unexpected guest pass reply.');
    this.store({ token: result.token, user: result.user });
    return result.roomCode;
  }

  logout(): void {
    // Best effort, in the background: this device stops getting this account's
    // push alerts. Loaded on demand, so the first bundle stays small.
    if (this.current() && !this.isGuest) {
      const token = this.token;
      import('./push-forget').then((m) => m.forgetPushDevice(token)).catch(() => undefined);
    }
    this.current.set(null);
    localStorage.removeItem(STORAGE_KEY);
  }

  /**
   * Changes the password. The server signs out every other session of the
   * account and returns a fresh token for this one, which replaces the old
   * (now revoked) token here, along with the account (its forced-change flag
   * now cleared). `socketId` names this tab's live socket so the server keeps
   * it connected. Resolves with the new token.
   */
  async changePassword(currentPassword: string, newPassword: string, socketId?: string): Promise<string | null> {
    const headers = new HttpHeaders({ Authorization: `Bearer ${this.token}` });
    const result = await firstValueFrom(
      this.http.post<{ ok: boolean; token?: string; user?: AuthUser }>(
        `${serverUrl()}/api/auth/change-password`,
        { currentPassword, newPassword, socketId },
        { headers }
      )
    );
    const current = this.current();
    if (!result?.token || !current) return null;
    // Older servers send no user; a successful change still means no forced change is pending.
    const user = { ...current.user, ...(result.user ?? {}), mustChangePassword: result.user?.mustChangePassword === true };
    this.store({ token: result.token, user });
    return result.token;
  }

  private store(auth: StoredAuth): void {
    this.current.set(auth);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
  }

  private readStorage(): StoredAuth | null {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    try {
      const stored = JSON.parse(raw) as StoredAuth;
      if (!stored?.token || isExpired(stored.token)) {
        localStorage.removeItem(STORAGE_KEY);
        return null;
      }
      return stored;
    } catch {
      return null;
    }
  }
}

/**
 * Reads the JWT's `exp` claim (no signature check — that's the server's job)
 * so an expired session goes to the login screen instead of failing later.
 */
function isExpired(token: string): boolean {
  try {
    const payload = token.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const exp = (JSON.parse(json) as { exp?: number }).exp;
    return typeof exp === 'number' && exp * 1000 <= Date.now();
  } catch {
    return true;
  }
}

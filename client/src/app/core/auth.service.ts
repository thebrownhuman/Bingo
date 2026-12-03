import { Injectable, signal } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthUser } from './models';
import { serverUrl } from './server.config';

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

  /** `remember` asks the server for a long-lived (30-day) token instead of the default 12h one. */
  async login(username: string, password: string, remember = false): Promise<void> {
    const result = await firstValueFrom(
      this.http.post<StoredAuth>(`${serverUrl()}/api/auth/login`, { username, password, remember })
    );
    this.current.set(result);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(result));
  }

  logout(): void {
    this.current.set(null);
    localStorage.removeItem(STORAGE_KEY);
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const headers = new HttpHeaders({ Authorization: `Bearer ${this.token}` });
    await firstValueFrom(
      this.http.post(`${serverUrl()}/api/auth/change-password`, { currentPassword, newPassword }, { headers })
    );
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

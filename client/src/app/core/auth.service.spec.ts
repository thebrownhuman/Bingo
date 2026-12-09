import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthService } from './auth.service';
import { AuthUser } from './models';

const STORAGE_KEY = 'bingo-party-auth';

/** An unsigned JWT-shaped token that expires in an hour (the client only reads `exp`). */
function fakeToken(tag: string): string {
  const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, tag }));
  return `h.${payload}.s`;
}

const USER: AuthUser = { userId: 'u1', username: 'priya', displayName: 'Priya', role: 'player' };

describe('AuthService (forced password change)', () => {
  let auth: AuthService;
  let backend: HttpTestingController;

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    auth = TestBed.inject(AuthService);
    backend = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    backend.verify();
    localStorage.removeItem(STORAGE_KEY);
  });

  async function signIn(user: AuthUser): Promise<void> {
    const done = auth.login('priya', 'given-password-1');
    backend.expectOne((r) => r.url.endsWith('/api/auth/login')).flush({ token: fakeToken('first'), user });
    await done;
  }

  const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY)!) as { token: string; user: AuthUser };

  it('reads the flag from the login response; a session without it does not need a change', async () => {
    await signIn(USER);
    expect(auth.mustChangePassword).toBeFalse();
    await signIn({ ...USER, mustChangePassword: true });
    expect(auth.mustChangePassword).toBeTrue();
  });

  it('markPasswordChangeRequired sets and stores the flag, and is a no-op when signed out', async () => {
    auth.markPasswordChangeRequired();
    expect(auth.current()).toBeNull();
    await signIn(USER);
    auth.markPasswordChangeRequired();
    expect(auth.mustChangePassword).toBeTrue();
    expect(stored().user.mustChangePassword).toBeTrue();
  });

  it('a successful change stores the new token and the cleared flag', async () => {
    await signIn({ ...USER, mustChangePassword: true });
    const done = auth.changePassword('given-password-1', 'my-own-password-1');
    const req = backend.expectOne((r) => r.url.endsWith('/api/auth/change-password'));
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${fakeToken('first')}`);
    const fresh = fakeToken('second');
    req.flush({ ok: true, token: fresh, user: { ...USER, mustChangePassword: false } });
    expect(await done).toBe(fresh);
    expect(auth.mustChangePassword).toBeFalse();
    expect(auth.token).toBe(fresh);
    expect(stored()).toEqual({ token: fresh, user: { ...USER, mustChangePassword: false } });
  });

  it('clears the flag even when an older server sends no user back', async () => {
    await signIn({ ...USER, mustChangePassword: true });
    const done = auth.changePassword('given-password-1', 'my-own-password-1');
    backend.expectOne((r) => r.url.endsWith('/api/auth/change-password')).flush({ ok: true, token: fakeToken('second') });
    await done;
    expect(auth.mustChangePassword).toBeFalse();
    expect(auth.user?.displayName).toBe('Priya');
  });
});

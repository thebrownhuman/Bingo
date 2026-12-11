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

describe('AuthService (guest passes)', () => {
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

  const GUEST: AuthUser = {
    userId: 'guest-1',
    username: '',
    displayName: 'Visitor',
    role: 'player',
    mustChangePassword: false,
    guest: true,
    roomCode: '7K4P',
  };

  it('joinAsGuest posts the room and name, then stores the guest pass', async () => {
    const done = auth.joinAsGuest('7K4P', 'Visitor');
    const req = backend.expectOne((r) => r.url.endsWith('/api/guest/join'));
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ roomCode: '7K4P', displayName: 'Visitor', deviceId: localStorage.getItem('bingo-device-id')! });
    expect(req.request.body.deviceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({ token: fakeToken('guest'), expiresAt: Date.now() + 3600_000, user: GUEST });
    await done;
    expect(auth.isGuest).toBeTrue();
    expect(auth.guestRoomCode).toBe('7K4P');
    expect(auth.token).toBeTruthy();
  });

  it('a reply that is not a guest pass is refused and nothing is stored', async () => {
    const done = auth.joinAsGuest('7K4P', 'Visitor');
    backend.expectOne((r) => r.url.endsWith('/api/guest/join')).flush({ token: fakeToken('x'), user: USER });
    await expectAsync(done).toBeRejected();
    expect(auth.current()).toBeNull();
  });

  it('an account session is not a guest and has no guest room', async () => {
    const done = auth.login('priya', 'pw');
    backend.expectOne((r) => r.url.endsWith('/api/auth/login')).flush({ token: fakeToken('a'), user: { ...USER, roomCode: '7K4P' } });
    await done;
    expect(auth.isGuest).toBeFalse();
    expect(auth.guestRoomCode).toBeNull();
  });
});

describe('AuthService (logout forgets push alerts)', () => {
  let auth: AuthService;
  let backend: HttpTestingController;
  let getRegistration: jasmine.Spy;

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    auth = TestBed.inject(AuthService);
    backend = TestBed.inject(HttpTestingController);
    // No registration: the helper looks, finds no subscription and stops.
    getRegistration = spyOn(navigator.serviceWorker, 'getRegistration').and.resolveTo(undefined);
  });

  afterEach(() => {
    backend.verify();
    localStorage.removeItem(STORAGE_KEY);
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 50 && !getRegistration.calls.any(); i++) await new Promise((r) => setTimeout(r, 10));
  }

  it('an account sign-out clears the session at once and, in the background, looks for this device\'s subscription', async () => {
    const done = auth.login('priya', 'pw');
    backend.expectOne((r) => r.url.endsWith('/api/auth/login')).flush({ token: fakeToken('a'), user: USER });
    await done;
    auth.logout();
    expect(auth.current()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    await settle();
    expect(getRegistration).toHaveBeenCalled();
  });

  it('a guest sign-out (never subscribed) and signing out twice do not', async () => {
    const done = auth.joinAsGuest('7K4P', 'Visitor');
    backend
      .expectOne((r) => r.url.endsWith('/api/guest/join'))
      .flush({ token: fakeToken('g'), user: { ...USER, userId: 'guest-1', guest: true, roomCode: '7K4P' } });
    await done;
    auth.logout();
    auth.logout();
    await settle();
    expect(getRegistration).not.toHaveBeenCalled();
  });
});

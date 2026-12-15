import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService } from './auth.service';
import { BROWSER_WINDOW } from './browser-window';
import { SignInService, isWebAuthnCancel } from './sign-in.service';

interface FakeWindow {
  location: { hash: string; pathname: string; search: string; assign: jasmine.Spy };
  history: { state: unknown; replaceState: jasmine.Spy };
  sessionStorage: Storage;
  PublicKeyCredential?: unknown;
  isSecureContext: boolean;
}

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  };
}

describe('SignInService', () => {
  let win: FakeWindow;
  let http: HttpTestingController;
  let service: SignInService;
  let adopt: jasmine.Spy;

  beforeEach(() => {
    win = {
      location: { hash: '', pathname: '/bingo/login', search: '?redirect=%2Fjoin%2FAB12', assign: jasmine.createSpy('assign') },
      history: { state: null, replaceState: jasmine.createSpy('replaceState') },
      sessionStorage: fakeStorage(),
      PublicKeyCredential: function PublicKeyCredential() {},
      isSecureContext: true,
    };
    adopt = jasmine.createSpy('adoptSession');
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: BROWSER_WINDOW, useValue: win },
        { provide: AuthService, useValue: { token: 'tok', adoptSession: adopt } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(SignInService);
  });

  afterEach(() => http.verify());

  it('knows when this browser can do passkeys', () => {
    expect(service.passkeysSupported).toBeTrue();
    win.isSecureContext = false;
    expect(service.passkeysSupported).toBeFalse();
    win.isSecureContext = true;
    delete win.PublicKeyCredential;
    expect(service.passkeysSupported).toBeFalse();
  });

  it('asks the server for its methods once, and treats an unreachable server as none', async () => {
    const first = service.methods();
    http.expectOne((r) => r.url.endsWith('/api/sign-in/methods')).flush({ passkeys: true, google: 'yes' });
    expect(await first).toEqual({ passkeys: true, google: false });
    expect(await service.methods()).toEqual({ passkeys: true, google: false });
    http.expectNone((r) => r.url.endsWith('/api/sign-in/methods'));
  });

  it('falls back to no extra methods when the request fails, and asks again next time', async () => {
    const first = service.methods();
    http.expectOne((r) => r.url.endsWith('/api/sign-in/methods')).error(new ProgressEvent('error'));
    expect(await first).toEqual({ passkeys: false, google: false });
    void service.methods();
    http.expectOne((r) => r.url.endsWith('/api/sign-in/methods')).flush({ passkeys: false, google: false });
  });

  describe('Google', () => {
    it('keeps the browser key and redirect for this tab, then goes to Google', async () => {
      const going = service.startGoogleSignIn(true, '/join/AB12');
      const req = http.expectOne((r) => r.url.endsWith('/api/sign-in/google/start'));
      expect(req.request.body).toEqual({ remember: true });
      req.flush({ url: 'https://accounts.google.com/o/oauth2/v2/auth?state=s', browserKey: 'bk' });
      await going;
      expect(win.location.assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=s');
      expect(JSON.parse(win.sessionStorage.getItem('bingo-google-flow')!)).toEqual({ browserKey: 'bk', redirect: '/join/AB12' });
    });

    it('never follows a start reply to anywhere but Google', async () => {
      const going = service.startGoogleSignIn(false, null);
      http.expectOne((r) => r.url.endsWith('/api/sign-in/google/start')).flush({ url: 'https://evil.example/auth', browserKey: 'bk' });
      await expectAsync(going).toBeRejected();
      expect(win.location.assign).not.toHaveBeenCalled();
      expect(win.sessionStorage.getItem('bingo-google-flow')).toBeNull();
    });

    it('links with the session token', async () => {
      const going = service.startGoogleLink();
      const req = http.expectOne((r) => r.url.endsWith('/api/sign-in/google/link/start'));
      expect(req.request.headers.get('Authorization')).toBe('Bearer tok');
      req.flush({ url: 'https://accounts.google.com/o/oauth2/v2/auth', browserKey: 'bk' });
      await going;
      expect(win.location.assign).toHaveBeenCalled();
    });

    it('reads a ticket or an error from the fragment, and clears it from the address bar', () => {
      expect(service.takeGoogleReturn()).toBeNull();
      win.location.hash = '#google=abc_DEF-123';
      expect(service.takeGoogleReturn()).toEqual({ ticket: 'abc_DEF-123' });
      expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/bingo/login?redirect=%2Fjoin%2FAB12');
      win.location.hash = '#google-error=cancelled';
      expect(service.takeGoogleReturn()).toEqual({ error: 'cancelled' });
      win.location.hash = '#google=<script>';
      expect(service.takeGoogleReturn()).toEqual({ error: 'expired' });
    });

    it('completes a sign-in with the ticket and this tab’s browser key, once', async () => {
      win.sessionStorage.setItem('bingo-google-flow', JSON.stringify({ browserKey: 'bk', redirect: '/join/AB12' }));
      const done = service.completeGoogleSignIn('ticket');
      const req = http.expectOne((r) => r.url.endsWith('/api/sign-in/google/complete'));
      expect(req.request.body).toEqual({ ticket: 'ticket', browserKey: 'bk' });
      const reply = { token: 't', user: { userId: 'u', username: 'ava', displayName: 'Ava', role: 'player' } };
      req.flush(reply);
      expect(await done).toBe('/join/AB12');
      expect(adopt).toHaveBeenCalledWith(reply);
      expect(win.sessionStorage.getItem('bingo-google-flow')).toBeNull();
    });

    it('sends an empty browser key when this tab never started a flow (the server then refuses)', async () => {
      const done = service.completeGoogleSignIn('ticket');
      const req = http.expectOne((r) => r.url.endsWith('/api/sign-in/google/complete'));
      expect(req.request.body).toEqual({ ticket: 'ticket', browserKey: '' });
      req.flush({ error: { code: 'google_expired', message: 'x' } }, { status: 400, statusText: 'Bad Request' });
      await expectAsync(done).toBeRejected();
      expect(adopt).not.toHaveBeenCalled();
    });
  });

  it('removes a passkey by its (encoded) id, with the session token', async () => {
    const done = service.removePasskey('a/b');
    const req = http.expectOne((r) => r.url.endsWith('/api/sign-in/passkeys/a%2Fb'));
    expect(req.request.method).toBe('DELETE');
    expect(req.request.headers.get('Authorization')).toBe('Bearer tok');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await done;
  });

  it('tells a cancelled browser prompt from a real failure', () => {
    expect(isWebAuthnCancel({ name: 'NotAllowedError' })).toBeTrue();
    expect(isWebAuthnCancel({ name: 'WebAuthnError', cause: { name: 'NotAllowedError' } })).toBeTrue();
    expect(isWebAuthnCancel({ name: 'AbortError' })).toBeTrue();
    expect(isWebAuthnCancel({ status: 401 })).toBeFalse();
    expect(isWebAuthnCancel(null)).toBeFalse();
  });
});

describe('AuthService.adoptSession', () => {
  beforeEach(() => localStorage.removeItem('bingo-party-auth'));
  afterEach(() => localStorage.removeItem('bingo-party-auth'));

  it('refuses anything that is not an account session', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const auth = TestBed.inject(AuthService);
    expect(() => auth.adoptSession(null)).toThrow();
    expect(() => auth.adoptSession({ token: 5 } as never)).toThrow();
    expect(() => auth.adoptSession({ token: 't', user: { userId: 'g', guest: true } as never })).toThrow();
    expect(auth.token).toBeNull();
  });
});

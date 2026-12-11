import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, convertToParamMap, provideRouter, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { authGuard, guestGuard, joinGuard, passwordChangeGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { FlashService } from './flash.service';
import { SocketService } from './socket.service';

describe('route guards (join links)', () => {
  let token: string | null;
  let mustChange: boolean;
  /** The room of a guest pass, or null for an account session. */
  let guestRoom: string | null;
  let logout: jasmine.Spy;
  let disconnect: jasmine.Spy;

  beforeEach(() => {
    token = null;
    mustChange = false;
    guestRoom = null;
    logout = jasmine.createSpy('logout').and.callFake(() => {
      token = null;
      guestRoom = null;
    });
    disconnect = jasmine.createSpy('disconnect');
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthService,
          useValue: {
            get token() { return token; },
            get mustChangePassword() { return mustChange; },
            get isGuest() { return guestRoom !== null; },
            get guestRoomCode() { return guestRoom; },
            logout,
          },
        },
        { provide: SocketService, useValue: { disconnect } },
      ],
    });
  });

  const run = (guard: typeof authGuard, route: Partial<ActivatedRouteSnapshot>, url = '/') =>
    TestBed.runInInjectionContext(() => guard(route as ActivatedRouteSnapshot, { url } as RouterStateSnapshot));
  const serialize = (result: unknown) => TestBed.inject(Router).serializeUrl(result as UrlTree);

  it('keeps a join link through the login redirect', () => {
    expect(serialize(run(authGuard, {}, '/join/7K4P'))).toBe('/login?redirect=%2Fjoin%2F7K4P');
    expect(serialize(run(authGuard, {}, '/lobby'))).toBe('/login');
  });

  it('sends a signed-in visitor on to the pending redirect', () => {
    token = 't';
    expect(serialize(run(guestGuard, { queryParamMap: convertToParamMap({ redirect: '/join/7K4P' }) }))).toBe('/join/7K4P');
    expect(serialize(run(guestGuard, { queryParamMap: convertToParamMap({ redirect: 'https://evil.example' }) }))).toBe('/lobby');
  });

  it('joinGuard routes a signed-in account to the room and bad codes to the lobby', () => {
    token = 't';
    expect(serialize(run(joinGuard, { paramMap: convertToParamMap({ code: '7k4p' }) }))).toBe('/room/7K4P');
    expect(serialize(run(joinGuard, { paramMap: convertToParamMap({ code: 'nope!' }) }))).toBe('/lobby');
    expect(TestBed.inject(FlashService).consume()).toContain('valid room code');
  });

  it('joinGuard shows the join screen (sign in or guest) to a signed-out visitor', () => {
    expect(run(joinGuard, { paramMap: convertToParamMap({ code: '7k4p' }) })).toBeTrue();
    expect(serialize(run(joinGuard, { paramMap: convertToParamMap({ code: 'nope!' }) }))).toBe('/lobby');
  });

  it('joinGuard sends an account that must change its password to the change screen first', () => {
    token = 't';
    mustChange = true;
    expect(serialize(run(joinGuard, { paramMap: convertToParamMap({ code: '7k4p' }) }))).toBe('/change-password?redirect=%2Fjoin%2F7K4P');
  });

  describe('guest sessions', () => {
    beforeEach(() => {
      token = 'guest-pass';
      guestRoom = '7K4P';
    });

    it('authGuard lets a guest into their own room only', () => {
      expect(run(authGuard, {}, '/room/7K4P')).toBeTrue();
      expect(logout).not.toHaveBeenCalled();
    });

    it('authGuard ends the guest pass anywhere else and sends them to their join screen', () => {
      expect(serialize(run(authGuard, {}, '/lobby'))).toBe('/join/7K4P');
      expect(logout).toHaveBeenCalled();
      expect(disconnect).toHaveBeenCalled();
    });

    it('authGuard ends the guest pass on another room too', () => {
      expect(serialize(run(authGuard, {}, '/room/ZZZZ'))).toBe('/join/7K4P');
      expect(logout).toHaveBeenCalled();
    });

    it('joinGuard sends a guest on to their own room', () => {
      expect(serialize(run(joinGuard, { paramMap: convertToParamMap({ code: '7k4p' }) }))).toBe('/room/7K4P');
      expect(logout).not.toHaveBeenCalled();
    });

    it("joinGuard drops a guest pass for another room and shows that room's join screen", () => {
      expect(run(joinGuard, { paramMap: convertToParamMap({ code: 'ZZZZ' }) })).toBeTrue();
      expect(logout).toHaveBeenCalled();
      expect(disconnect).toHaveBeenCalled();
    });

    it('guestGuard drops the guest pass and shows the sign-in screen', () => {
      expect(run(guestGuard, { queryParamMap: convertToParamMap({}) })).toBeTrue();
      expect(logout).toHaveBeenCalled();
    });
  });

  describe('forced password change', () => {
    beforeEach(() => {
      token = 't';
      mustChange = true;
    });

    it('authGuard keeps the session on the change screen, carrying a join link along', () => {
      expect(serialize(run(authGuard, {}, '/lobby'))).toBe('/change-password');
      expect(serialize(run(authGuard, {}, '/room/ABCD'))).toBe('/change-password?redirect=%2Froom%2FABCD');
      expect(serialize(run(authGuard, {}, '/join/7K4P'))).toBe('/change-password?redirect=%2Fjoin%2F7K4P');
    });

    it('guestGuard sends it to the change screen instead of the lobby', () => {
      expect(serialize(run(guestGuard, { queryParamMap: convertToParamMap({}) }))).toBe('/change-password');
      expect(serialize(run(guestGuard, { queryParamMap: convertToParamMap({ redirect: '/join/7K4P' }) }))).toBe(
        '/change-password?redirect=%2Fjoin%2F7K4P',
      );
    });

    it('passwordChangeGuard lets it in', () => {
      expect(run(passwordChangeGuard, { queryParamMap: convertToParamMap({}) })).toBeTrue();
    });

    it('once changed, every guard lets it through and the change screen sends it on', () => {
      mustChange = false;
      expect(run(authGuard, {}, '/lobby')).toBeTrue();
      expect(serialize(run(passwordChangeGuard, { queryParamMap: convertToParamMap({}) }))).toBe('/lobby');
      expect(serialize(run(passwordChangeGuard, { queryParamMap: convertToParamMap({ redirect: '/join/7K4P' }) }))).toBe('/join/7K4P');
      expect(serialize(run(passwordChangeGuard, { queryParamMap: convertToParamMap({ redirect: 'https://evil.example' }) }))).toBe('/lobby');
    });

    it('passwordChangeGuard sends a signed-out visitor to login', () => {
      token = null;
      expect(serialize(run(passwordChangeGuard, { queryParamMap: convertToParamMap({}) }))).toBe('/login');
    });
  });
});

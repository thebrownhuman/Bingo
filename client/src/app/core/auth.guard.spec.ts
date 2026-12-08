import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, convertToParamMap, provideRouter, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { authGuard, guestGuard, joinGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { FlashService } from './flash.service';

describe('route guards (join links)', () => {
  let token: string | null;

  beforeEach(() => {
    token = null;
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthService, useValue: { get token() { return token; } } }],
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

  it('joinGuard routes valid codes to the room and bad ones to the lobby', () => {
    expect(serialize(run(joinGuard, { paramMap: convertToParamMap({ code: '7k4p' }) }))).toBe('/room/7K4P');
    expect(serialize(run(joinGuard, { paramMap: convertToParamMap({ code: 'nope!' }) }))).toBe('/lobby');
    expect(TestBed.inject(FlashService).consume()).toContain('valid room code');
  });
});

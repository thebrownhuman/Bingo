import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { AuthService } from './auth.service';
import { FlashService } from './flash.service';
import { parseJoinCode, safeRedirect } from './invite';

/** The forced change-password screen (see `passwordChangeGuard`). */
export const CHANGE_PASSWORD_PATH = '/change-password';

/** `path`, carrying `redirect` (e.g. a join link) along as `?redirect=` unless it is just the lobby. */
function withRedirect(router: Router, path: string, redirect: string | null): UrlTree {
  return redirect && redirect !== '/lobby'
    ? router.createUrlTree([path], { queryParams: { redirect } })
    : router.createUrlTree([path]);
}

/**
 * Signed-out visitors go to login, carrying where they were headed (e.g. a
 * join link) as `?redirect=`. A session that must change its password goes
 * to the change screen the same way, and nowhere else until it has.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.token) return withRedirect(router, '/login', safeRedirect(state.url));
  if (auth.mustChangePassword) return withRedirect(router, CHANGE_PASSWORD_PATH, safeRedirect(state.url));
  return true;
};

/** Keeps an already-logged-in session out of the login screen — session
 * persists across reloads/restarts until the user explicitly signs out.
 * A pending `?redirect=` (join link) is honored instead of the lobby. */
export const guestGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.token) return true;
  const redirect = safeRedirect(route.queryParamMap.get('redirect'));
  if (auth.mustChangePassword) return withRedirect(router, CHANGE_PASSWORD_PATH, redirect);
  return router.parseUrl(redirect ?? '/lobby');
};

/**
 * The forced change-password screen: only for a signed-in session that must
 * change its password. Signed out goes to login; once changed, on to the
 * pending `?redirect=` or the lobby.
 */
export const passwordChangeGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.token) return router.createUrlTree(['/login']);
  if (auth.mustChangePassword) return true;
  return router.parseUrl(safeRedirect(route.queryParamMap.get('redirect')) ?? '/lobby');
};

/**
 * `/join/:code` (the invite link / QR target): a valid code goes straight to
 * that room, whose page joins the party; anything else lands on the lobby
 * with an explanation.
 */
export const joinGuard: CanActivateFn = (route) => {
  const router = inject(Router);
  const code = parseJoinCode(route.paramMap.get('code'));
  if (code) return router.createUrlTree(['/room', code]);
  inject(FlashService).set("That invite link doesn't have a valid room code.");
  return router.createUrlTree(['/lobby']);
};

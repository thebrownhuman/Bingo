import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { FlashService } from './flash.service';
import { parseJoinCode, safeRedirect } from './invite';

/** Signed-out visitors go to login, carrying where they were headed (e.g. a join link) as `?redirect=`. */
export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (auth.token) return true;
  const redirect = safeRedirect(state.url);
  return redirect && redirect !== '/lobby'
    ? router.createUrlTree(['/login'], { queryParams: { redirect } })
    : router.createUrlTree(['/login']);
};

/** Keeps an already-logged-in session out of the login screen — session
 * persists across reloads/restarts until the user explicitly signs out.
 * A pending `?redirect=` (join link) is honored instead of the lobby. */
export const guestGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.token) return true;
  const redirect = safeRedirect(route.queryParamMap.get('redirect'));
  return router.parseUrl(redirect ?? '/lobby');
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

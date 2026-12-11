import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { AuthService } from './auth.service';
import { FlashService } from './flash.service';
import { parseJoinCode, safeRedirect } from './invite';
import { SocketService } from './socket.service';

/** The forced change-password screen (see `passwordChangeGuard`). */
export const CHANGE_PASSWORD_PATH = '/change-password';

/** `path`, carrying `redirect` (e.g. a join link) along as `?redirect=` unless it is just the lobby. */
function withRedirect(router: Router, path: string, redirect: string | null): UrlTree {
  return redirect && redirect !== '/lobby'
    ? router.createUrlTree([path], { queryParams: { redirect } })
    : router.createUrlTree([path]);
}

/** The room code in a `/room/<code>` URL, or null. */
function roomCodeOf(url: string): string | null {
  const match = /^\/room\/([^/?#]+)/.exec(url);
  return match ? parseJoinCode(decodeURIComponent(match[1])) : null;
}

/**
 * Ends a guest session: drops the socket and the stored guest pass. Nothing
 * else to clean up, since a guest has no account. Call from a guard (an
 * injection context).
 */
export function endGuestSession(): void {
  inject(SocketService).disconnect();
  inject(AuthService).logout();
}

/**
 * Signed-out visitors go to login, carrying where they were headed (e.g. a
 * join link) as `?redirect=`. A session that must change its password goes
 * to the change screen the same way, and nowhere else until it has.
 *
 * A guest may only be on their own room's page. Anywhere else (the lobby
 * after leaving, quitting, being removed or a failed join) the guest pass
 * is done with: it is dropped and they land on the room's join screen,
 * which shows any message carried over (sign in, or join again).
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.token) return withRedirect(router, '/login', safeRedirect(state.url));
  if (auth.isGuest) {
    const guestRoom = auth.guestRoomCode;
    if (guestRoom && roomCodeOf(state.url) === guestRoom) return true;
    endGuestSession();
    return guestRoom ? router.createUrlTree(['/join', guestRoom]) : router.createUrlTree(['/login']);
  }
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
  // A guest who opens the sign-in screen wants an account session instead.
  if (auth.isGuest) {
    endGuestSession();
    return true;
  }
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
 * `/join/:code` (the invite link / QR target). A bad code lands on the lobby
 * (or login) with an explanation. A signed-in account, or a guest whose pass
 * is for this room, goes straight to the room, whose page joins the party.
 * Signed out, the join screen opens: sign in, or join this room as a guest.
 * A guest pass for some other room is dropped first.
 */
export const joinGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const code = parseJoinCode(route.paramMap.get('code'));
  if (!code) {
    inject(FlashService).set("That invite link doesn't have a valid room code.");
    return router.createUrlTree(['/lobby']);
  }
  if (auth.token && auth.isGuest) {
    if (auth.guestRoomCode === code) return router.createUrlTree(['/room', code]);
    endGuestSession();
    return true;
  }
  if (!auth.token) return true;
  if (auth.mustChangePassword) return withRedirect(router, CHANGE_PASSWORD_PATH, `/join/${code}`);
  return router.createUrlTree(['/room', code]);
};

import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { SocketService } from './socket.service';
import { PASSWORD_CHANGE_REQUIRED_CODE, PASSWORD_CHANGE_REQUIRED_MESSAGE } from './socket-utils';

/** Code the server puts on a 401 when a once-valid token was revoked (password changed or reset, account deleted). */
export const SESSION_REVOKED_CODE = 'session_revoked';

/** Whether an HTTP error is the server saying this session was revoked. */
export function isSessionRevoked(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse) || err.status !== 401) return false;
  const body = err.error as { error?: { code?: unknown } } | null;
  return body?.error?.code === SESSION_REVOKED_CODE;
}

/** Whether an HTTP error is the server's 403 "Password change required." (the account must change its password first). */
export function isPasswordChangeRequired(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse) || err.status !== 403) return false;
  const body = err.error as { error?: { code?: unknown; message?: unknown } } | null;
  return body?.error?.code === PASSWORD_CHANGE_REQUIRED_CODE || body?.error?.message === PASSWORD_CHANGE_REQUIRED_MESSAGE;
}

/**
 * Any API call answered with "session revoked" signs the app out through the
 * same path as a refused socket token (app shell: disconnect, log out, go to
 * login). "Password change required." goes the same way to the change
 * screen instead. The error still reaches the caller.
 */
export const sessionRevokedInterceptor: HttpInterceptorFn = (req, next) => {
  const socket = inject(SocketService);
  return next(req).pipe(
    catchError((err: unknown) => {
      if (isSessionRevoked(err)) socket.rejectAuth();
      else if (isPasswordChangeRequired(err)) socket.requirePasswordChange();
      return throwError(() => err);
    })
  );
};

import { HttpErrorResponse } from '@angular/common/http';
import { isSessionRevoked } from './session-revoked.interceptor';

describe('isSessionRevoked', () => {
  const error = (status: number, body: unknown) => new HttpErrorResponse({ status, error: body });

  it('is true for a 401 carrying the session_revoked code', () => {
    expect(isSessionRevoked(error(401, { error: { message: 'x', code: 'session_revoked' } }))).toBeTrue();
  });

  it('is false for other 401s, other statuses and non-HTTP errors', () => {
    expect(isSessionRevoked(error(401, { error: { message: 'Current password is incorrect.' } }))).toBeFalse();
    expect(isSessionRevoked(error(403, { error: { code: 'session_revoked' } }))).toBeFalse();
    expect(isSessionRevoked(error(401, null))).toBeFalse();
    expect(isSessionRevoked(new Error('boom'))).toBeFalse();
  });
});

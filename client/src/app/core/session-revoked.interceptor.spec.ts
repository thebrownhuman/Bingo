import { HttpClient, HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { isPasswordChangeRequired, isSessionRevoked, sessionRevokedInterceptor } from './session-revoked.interceptor';
import { SocketService } from './socket.service';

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

describe('isPasswordChangeRequired', () => {
  const error = (status: number, body: unknown) => new HttpErrorResponse({ status, error: body });

  it('is true for the 403 with the code or the message', () => {
    expect(isPasswordChangeRequired(error(403, { error: { message: 'Password change required.', code: 'password_change_required' } }))).toBeTrue();
    expect(isPasswordChangeRequired(error(403, { error: { message: 'Password change required.' } }))).toBeTrue();
  });

  it('is false for other 403s, other statuses and non-HTTP errors', () => {
    expect(isPasswordChangeRequired(error(403, { error: { message: 'Only an admin can do that.' } }))).toBeFalse();
    expect(isPasswordChangeRequired(error(401, { error: { code: 'password_change_required' } }))).toBeFalse();
    expect(isPasswordChangeRequired(error(403, null))).toBeFalse();
    expect(isPasswordChangeRequired(new Error('Password change required.'))).toBeFalse();
  });
});

describe('sessionRevokedInterceptor', () => {
  let http: HttpClient;
  let backend: HttpTestingController;
  let socket: jasmine.SpyObj<Pick<SocketService, 'rejectAuth' | 'requirePasswordChange'>>;

  beforeEach(() => {
    socket = jasmine.createSpyObj('SocketService', ['rejectAuth', 'requirePasswordChange']);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([sessionRevokedInterceptor])),
        provideHttpClientTesting(),
        { provide: SocketService, useValue: socket },
      ],
    });
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
  });

  afterEach(() => backend.verify());

  /** Fires a GET, answers it with `status` + `body`, and returns the error the caller saw. */
  async function failWith(status: number, body: object): Promise<HttpErrorResponse> {
    const pending = firstValueFrom(http.get('/api/players/me')).then(
      () => fail('expected an error') as never,
      (err: HttpErrorResponse) => err,
    );
    backend.expectOne('/api/players/me').flush(body, { status, statusText: 'x' });
    return pending;
  }

  it('routes "Password change required." to the change screen and still rethrows', async () => {
    const err = await failWith(403, { error: { message: 'Password change required.', code: 'password_change_required' } });
    expect(err.status).toBe(403);
    expect(socket.requirePasswordChange).toHaveBeenCalledTimes(1);
    expect(socket.rejectAuth).not.toHaveBeenCalled();
  });

  it('signs out on session_revoked', async () => {
    await failWith(401, { error: { message: 'x', code: 'session_revoked' } });
    expect(socket.rejectAuth).toHaveBeenCalledTimes(1);
    expect(socket.requirePasswordChange).not.toHaveBeenCalled();
  });

  it('leaves other errors to the caller', async () => {
    await failWith(403, { error: { message: 'Only an admin can do that.' } });
    expect(socket.rejectAuth).not.toHaveBeenCalled();
    expect(socket.requirePasswordChange).not.toHaveBeenCalled();
  });
});

import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { AuthUser } from './models';
import { serverUrl } from './server.config';
import { BROWSER_WINDOW } from './browser-window';

/** Which extra ways in the server offers (GET /api/sign-in/methods). */
export interface SignInMethods {
  passkeys: boolean;
  google: boolean;
}

export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  backedUp: boolean;
}

/** Your sign-in methods (GET /api/sign-in/me). */
export interface MySignInMethods {
  passkeysAvailable: boolean;
  googleAvailable: boolean;
  passkeys: PasskeyInfo[];
  google: { email: string | null; linkedAt: number } | null;
}

interface SessionReply {
  token: string;
  user: AuthUser;
}

/** What the app keeps in sessionStorage while the player is away at Google. */
interface GoogleFlowState {
  browserKey: string;
  /** Where to go after signing in, e.g. an invite link. */
  redirect: string | null;
}

const GOOGLE_FLOW_KEY = 'bingo-google-flow';

/** The library, loaded only when a passkey is actually used, so the login page's first bundle stays the same size. */
const webauthn = () => import('@simplewebauthn/browser');

/** The browser refused or the player cancelled: not worth an error message. */
export function isWebAuthnCancel(err: unknown): boolean {
  const name = (err as { name?: string; cause?: { name?: string } })?.name;
  const cause = (err as { cause?: { name?: string } })?.cause?.name;
  return name === 'AbortError' || name === 'NotAllowedError' || cause === 'NotAllowedError' || cause === 'AbortError';
}

/**
 * Passkey and Google sign-in, and managing both from your profile. Every
 * sign-in ends in the same session a password gives (AuthService).
 */
@Injectable({ providedIn: 'root' })
export class SignInService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly win = inject(BROWSER_WINDOW);
  private methodsPromise: Promise<SignInMethods> | null = null;

  /** This browser can do WebAuthn at all (a secure context with the API). */
  get passkeysSupported(): boolean {
    return typeof (this.win as Window & { PublicKeyCredential?: unknown }).PublicKeyCredential === 'function' && this.win.isSecureContext !== false;
  }

  /** The server's offer, asked once per page load. Both off when the server can't be reached. */
  methods(): Promise<SignInMethods> {
    this.methodsPromise ??= firstValueFrom(this.http.get<SignInMethods>(`${serverUrl()}/api/sign-in/methods`)).then(
      (m) => ({ passkeys: m?.passkeys === true, google: m?.google === true }),
      () => {
        this.methodsPromise = null;
        return { passkeys: false, google: false };
      }
    );
    return this.methodsPromise;
  }

  /** Whether passkey autofill (conditional mediation) works here. */
  async autofillSupported(): Promise<boolean> {
    if (!this.passkeysSupported) return false;
    try {
      return (await webauthn()).browserSupportsWebAuthnAutofill();
    } catch {
      return false;
    }
  }

  /**
   * Signs in with a passkey: the button (a modal prompt), or `autofill`
   * (offered in the username field's suggestions, pending until picked).
   * Resolves once signed in; rejects with the server's error or the
   * browser's (see isWebAuthnCancel).
   */
  async signInWithPasskey(remember: boolean, autofill = false): Promise<void> {
    const lib = await webauthn();
    const begin = await firstValueFrom(
      this.http.post<{ attemptId: string; options: Parameters<typeof lib.startAuthentication>[0]['optionsJSON'] }>(
        `${serverUrl()}/api/sign-in/passkey/options`,
        {}
      )
    );
    const response = await lib.startAuthentication({ optionsJSON: begin.options, useBrowserAutofill: autofill });
    const result = await firstValueFrom(
      this.http.post<SessionReply>(`${serverUrl()}/api/sign-in/passkey/verify`, { attemptId: begin.attemptId, response, remember })
    );
    this.auth.adoptSession(result);
  }

  /** Stops a pending passkey prompt or autofill request (leaving the page, or a password sign-in). */
  async cancelPasskey(): Promise<void> {
    try {
      (await webauthn()).WebAuthnAbortService.cancelCeremony();
    } catch {
      /* nothing pending */
    }
  }

  // ---- Google --------------------------------------------------------------------------------

  /** Off to Google to sign in. The page unloads; the server sends the browser back to /login#google=… */
  async startGoogleSignIn(remember: boolean, redirect: string | null): Promise<void> {
    const flow = await firstValueFrom(
      this.http.post<{ url: string; browserKey: string }>(`${serverUrl()}/api/sign-in/google/start`, { remember })
    );
    this.goToGoogle(flow, redirect);
  }

  /** Off to Google to link it to this account. Comes back to /profile/me#google=… */
  async startGoogleLink(): Promise<void> {
    const flow = await firstValueFrom(
      this.http.post<{ url: string; browserKey: string }>(`${serverUrl()}/api/sign-in/google/link/start`, {}, { headers: this.authHeaders() })
    );
    this.goToGoogle(flow, null);
  }

  private goToGoogle(flow: { url: string; browserKey: string }, redirect: string | null): void {
    // Only ever Google's own authorization endpoint, whatever the reply says.
    const url = new URL(flow.url);
    if (url.origin !== 'https://accounts.google.com' || typeof flow.browserKey !== 'string') throw new Error('Unexpected Google reply.');
    const state: GoogleFlowState = { browserKey: flow.browserKey, redirect };
    this.win.sessionStorage.setItem(GOOGLE_FLOW_KEY, JSON.stringify(state));
    this.win.location.assign(url.toString());
  }

  /**
   * Reads (and clears from the address bar) what the server put in the URL
   * fragment on the way back from Google: a ticket to complete, or an error
   * code. Null when the page wasn't opened by that redirect.
   */
  takeGoogleReturn(): { ticket: string } | { error: string } | null {
    const hash = this.win.location.hash;
    if (!hash.startsWith('#google')) return null;
    const params = new URLSearchParams(hash.slice(1));
    this.win.history.replaceState(this.win.history.state, '', this.win.location.pathname + this.win.location.search);
    const ticket = params.get('google');
    if (ticket && /^[A-Za-z0-9_-]{1,100}$/.test(ticket)) return { ticket };
    return { error: params.get('google-error') ?? 'expired' };
  }

  /** The browser key (and redirect) kept for this tab's Google flow, used up as it is read. */
  private takeFlowState(): GoogleFlowState | null {
    const raw = this.win.sessionStorage.getItem(GOOGLE_FLOW_KEY);
    this.win.sessionStorage.removeItem(GOOGLE_FLOW_KEY);
    try {
      const state = raw ? (JSON.parse(raw) as GoogleFlowState) : null;
      return state && typeof state.browserKey === 'string' ? state : null;
    } catch {
      return null;
    }
  }

  /** Back from Google on the login page: signs in. Resolves with where to go next (the invite link kept at start, if any). */
  async completeGoogleSignIn(ticket: string): Promise<string | null> {
    const state = this.takeFlowState();
    const result = await firstValueFrom(
      this.http.post<SessionReply>(`${serverUrl()}/api/sign-in/google/complete`, { ticket, browserKey: state?.browserKey ?? '' })
    );
    this.auth.adoptSession(result);
    return state?.redirect ?? null;
  }

  /** Back from Google on your profile: links it. */
  async completeGoogleLink(ticket: string): Promise<MySignInMethods['google']> {
    const state = this.takeFlowState();
    const result = await firstValueFrom(
      this.http.post<{ google: MySignInMethods['google'] }>(
        `${serverUrl()}/api/sign-in/google/link/complete`,
        { ticket, browserKey: state?.browserKey ?? '' },
        { headers: this.authHeaders() }
      )
    );
    return result.google;
  }

  async unlinkGoogle(): Promise<void> {
    await firstValueFrom(this.http.delete(`${serverUrl()}/api/sign-in/google`, { headers: this.authHeaders() }));
  }

  // ---- Your passkeys ---------------------------------------------------------------------------

  mine(): Promise<MySignInMethods> {
    return firstValueFrom(this.http.get<MySignInMethods>(`${serverUrl()}/api/sign-in/me`, { headers: this.authHeaders() }));
  }

  /** Makes a passkey on this device (the browser's own prompt) and adds it under `name`. */
  async addPasskey(name: string): Promise<PasskeyInfo> {
    const lib = await webauthn();
    const headers = this.authHeaders();
    const begin = await firstValueFrom(
      this.http.post<{ attemptId: string; options: Parameters<typeof lib.startRegistration>[0]['optionsJSON'] }>(
        `${serverUrl()}/api/sign-in/passkeys/options`,
        {},
        { headers }
      )
    );
    const response = await lib.startRegistration({ optionsJSON: begin.options });
    const result = await firstValueFrom(
      this.http.post<{ passkey: PasskeyInfo }>(`${serverUrl()}/api/sign-in/passkeys`, { attemptId: begin.attemptId, response, name }, { headers })
    );
    return result.passkey;
  }

  async removePasskey(id: string): Promise<void> {
    await firstValueFrom(
      this.http.delete(`${serverUrl()}/api/sign-in/passkeys/${encodeURIComponent(id)}`, { headers: this.authHeaders() })
    );
  }

  private authHeaders(): HttpHeaders {
    return new HttpHeaders({ Authorization: `Bearer ${this.auth.token}` });
  }
}

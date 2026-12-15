import { createHash, createPublicKey, KeyObject, randomBytes, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { OneTimeStore, randomHandle } from './oneTimeStore';
import { SignInConfig } from './signin.config';

/**
 * "Sign in with Google" over the OpenID Connect authorization-code flow with
 * PKCE, state and nonce, all on the server. No Google script runs in the
 * page, so the CSP stays as it is.
 *
 *   1. POST /google/start      The app asks for a flow; it gets Google's
 *                              authorization URL and a browser key, which it
 *                              keeps in sessionStorage. The server keeps the
 *                              state, nonce, PKCE verifier and a hash of the key.
 *   2. Google                  The player picks their Google account.
 *   3. GET /google/callback    Google sends the browser back with code and
 *                              state. The server swaps the code (with the PKCE
 *                              verifier and client secret) for an ID token,
 *                              checks it, and sends the browser to the app with
 *                              a one-time ticket in the URL fragment.
 *   4. POST /google/complete   The app sends the ticket and its browser key.
 *                              Only the browser that started the flow holds the
 *                              key, so a callback URL planted on someone else
 *                              (login CSRF, or linking an attacker's Google to a
 *                              victim's account) goes nowhere.
 */

export const GOOGLE_PROVIDER = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
  issuers: ['https://accounts.google.com', 'accounts.google.com'] as string[],
};

/** Network access, swappable in tests (a fake Google that signs its own ID tokens). */
let transport: typeof fetch = (...args) => fetch(...args);
export function setGoogleTransport(next: typeof fetch | null): void {
  transport = next ?? ((...args) => fetch(...args));
  jwksCache = null;
}

/** Time from start to callback: the player may need to sign in to Google first. */
export const FLOW_TTL_MS = 10 * 60 * 1000;
/** Time from callback to complete: the app does it the moment it loads. */
export const TICKET_TTL_MS = 2 * 60 * 1000;
const HTTP_TIMEOUT_MS = 10_000;

export type GoogleMode = 'signin' | 'link';

interface Flow {
  mode: GoogleMode;
  codeVerifier: string;
  nonce: string;
  /** sha256 of the browser key handed to the app at start. */
  browserKeyHash: Buffer;
  remember: boolean;
  /** Link only: the account and its session generation when the flow began. */
  userId?: string;
  tokenVersion?: number;
}

export interface GoogleIdentity {
  sub: string;
  email?: string;
}

/** A flow that came back through the callback, waiting for the app to complete it. */
export interface CompletedFlow {
  mode: GoogleMode;
  browserKeyHash: Buffer;
  remember: boolean;
  userId?: string;
  tokenVersion?: number;
  identity: GoogleIdentity;
}

export const googleFlows = new OneTimeStore<Flow>(FLOW_TTL_MS, 5000);
export const googleTickets = new OneTimeStore<CompletedFlow>(TICKET_TTL_MS, 5000);

/** Why the callback or a later step refused. Each maps to a short code in the redirect or a message. */
export type GoogleRefusal = 'busy' | 'expired' | 'cancelled' | 'exchange_failed' | 'invalid_token' | 'nonce' | 'unverified_email';

export class GoogleError extends Error {
  constructor(readonly reason: GoogleRefusal, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'GoogleError';
  }
}

const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();
const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier, 'ascii').digest('base64url');

/** Constant-time check of a browser key against the hash stored with its flow. */
export function browserKeyMatches(key: unknown, hash: Buffer): boolean {
  if (typeof key !== 'string' || key.length === 0 || key.length > 100) return false;
  return timingSafeEqual(sha256(key), hash);
}

type GoogleConfig = NonNullable<SignInConfig['google']>;

/** Step 1: a new flow. Resolves with Google's URL and the browser key, or null when too many flows are pending. */
export function startFlow(
  google: GoogleConfig,
  options: { mode: GoogleMode; remember: boolean; userId?: string; tokenVersion?: number }
): { url: string; browserKey: string } | null {
  const codeVerifier = randomBytes(48).toString('base64url');
  const nonce = randomHandle();
  const browserKey = randomHandle();
  const state = googleFlows.put({
    mode: options.mode,
    codeVerifier,
    nonce,
    browserKeyHash: sha256(browserKey),
    remember: options.remember,
    userId: options.userId,
    tokenVersion: options.tokenVersion,
  });
  if (!state) return null;
  const url = new URL(GOOGLE_PROVIDER.authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: google.redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state,
    nonce,
    code_challenge: pkceChallenge(codeVerifier),
    code_challenge_method: 'S256',
    // Always show the account chooser, so a shared computer doesn't pick whoever is signed in to Google.
    prompt: 'select_account',
  }).toString();
  return { url: url.toString(), browserKey };
}

/** What the callback ended with: a ticket for step 4, or why not. `mode` is null when no flow matched the state. */
export type CallbackOutcome =
  | { ok: true; mode: GoogleMode; ticket: string }
  | { ok: false; mode: GoogleMode | null; reason: GoogleRefusal; detail?: string };

/**
 * Step 3: the callback. Takes the flow (single use, so a replayed callback
 * finds nothing), swaps the code, checks the ID token, and parks the result
 * under a new one-time ticket for step 4.
 */
export async function finishCallback(
  google: GoogleConfig,
  query: { state?: unknown; code?: unknown; error?: unknown }
): Promise<CallbackOutcome> {
  const flow = googleFlows.take(query.state);
  if (!flow) return { ok: false, mode: null, reason: 'expired' };
  const mode = flow.mode;
  if (query.error !== undefined || typeof query.code !== 'string' || !query.code || query.code.length > 2048) {
    return { ok: false, mode, reason: 'cancelled' };
  }
  let identity: GoogleIdentity;
  try {
    const idToken = await exchangeCode(google, query.code, flow.codeVerifier);
    identity = await verifyIdToken(google, idToken, flow.nonce);
  } catch (err) {
    if (err instanceof GoogleError) return { ok: false, mode, reason: err.reason, detail: err.message };
    return { ok: false, mode, reason: 'exchange_failed', detail: (err as Error)?.name };
  }
  const ticket = googleTickets.put({
    mode,
    browserKeyHash: flow.browserKeyHash,
    remember: flow.remember,
    userId: flow.userId,
    tokenVersion: flow.tokenVersion,
    identity,
  });
  if (!ticket) return { ok: false, mode, reason: 'busy' };
  return { ok: true, mode, ticket };
}

async function exchangeCode(google: GoogleConfig, code: string, codeVerifier: string): Promise<string> {
  let res: Response;
  try {
    res = await transport(GOOGLE_PROVIDER.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: google.redirectUri,
        client_id: google.clientId,
        client_secret: google.clientSecret,
        code_verifier: codeVerifier,
      }).toString(),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (err) {
    throw new GoogleError('exchange_failed', (err as Error)?.name);
  }
  // Only the status is logged by the caller: the body of a failed exchange can echo request details.
  if (!res.ok) throw new GoogleError('exchange_failed', `token endpoint answered ${res.status}`);
  const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!body || typeof body.id_token !== 'string') throw new GoogleError('exchange_failed', 'no id_token');
  return body.id_token;
}

let jwksCache: { keys: Map<string, KeyObject>; fetchedAt: number } | null = null;
const JWKS_MAX_AGE_MS = 60 * 60 * 1000;
/** A token with a key id we don't have refetches the set, at most this often (Google rotates keys). */
const JWKS_REFETCH_MIN_MS = 60 * 1000;

async function signingKey(kid: string): Promise<KeyObject | undefined> {
  const now = Date.now();
  const cached = jwksCache?.keys.get(kid);
  if (cached && now - jwksCache!.fetchedAt < JWKS_MAX_AGE_MS) return cached;
  if (jwksCache && !cached && now - jwksCache.fetchedAt < JWKS_REFETCH_MIN_MS) return undefined;
  const res = await transport(GOOGLE_PROVIDER.jwksUri, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  if (!res.ok) throw new GoogleError('invalid_token', `jwks answered ${res.status}`);
  const body = (await res.json()) as { keys?: unknown };
  const keys = new Map<string, KeyObject>();
  for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
    if (!jwk || typeof jwk !== 'object' || jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
    if (jwk.use !== undefined && jwk.use !== 'sig') continue;
    try {
      keys.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    } catch {
      // A key we can't read is a key we don't trust.
    }
  }
  jwksCache = { keys, fetchedAt: now };
  return keys.get(kid);
}

/**
 * Checks the ID token: RS256 signature by one of Google's current keys,
 * `iss` is Google, `aud` (and `azp` when present) is our client id, not
 * expired, `nonce` is the flow's, and the email is verified. Resolves with
 * the Google `sub` (the account key) and the email (display only).
 */
export async function verifyIdToken(google: GoogleConfig, idToken: string, expectedNonce: string): Promise<GoogleIdentity> {
  const decoded = jwt.decode(idToken, { complete: true });
  const kid = decoded && typeof decoded === 'object' ? decoded.header.kid : undefined;
  if (!decoded || decoded.header.alg !== 'RS256' || typeof kid !== 'string') throw new GoogleError('invalid_token', 'bad header');
  const key = await signingKey(kid);
  if (!key) throw new GoogleError('invalid_token', 'unknown key');
  let claims: jwt.JwtPayload;
  try {
    claims = jwt.verify(idToken, key, {
      algorithms: ['RS256'],
      issuer: GOOGLE_PROVIDER.issuers as [string, ...string[]],
      audience: google.clientId,
      clockTolerance: 30,
    }) as jwt.JwtPayload;
  } catch (err) {
    throw new GoogleError('invalid_token', (err as Error)?.message);
  }
  if (typeof claims.exp !== 'number') throw new GoogleError('invalid_token', 'no exp');
  if (claims.azp !== undefined && claims.azp !== google.clientId) throw new GoogleError('invalid_token', 'azp mismatch');
  if (typeof claims.nonce !== 'string' || !browserKeyMatches(claims.nonce, sha256(expectedNonce))) throw new GoogleError('nonce');
  if (claims.email_verified !== true && claims.email_verified !== 'true') throw new GoogleError('unverified_email');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new GoogleError('invalid_token', 'no sub');
  const email = typeof claims.email === 'string' && claims.email.length <= 320 ? claims.email : undefined;
  return email ? { sub: claims.sub, email } : { sub: claims.sub };
}

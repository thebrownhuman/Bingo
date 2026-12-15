/**
 * Where the app lives on the web, and so what passkeys and Google sign-in
 * must check against. Everything comes from the server's env, never from
 * request headers (a Host or Origin header is the caller's to choose).
 *
 * PUBLIC_URL      The app's public base URL, e.g. https://bingo.shivanshmishra.in/bingo
 *                 Its origin is the only origin a passkey ceremony may come
 *                 from, its host is the passkey RP ID, and the Google
 *                 redirect URI is `${PUBLIC_URL}/api/sign-in/google/callback`.
 *                 Outside production it defaults to http://localhost:4200/bingo
 *                 (`ng serve`). In production, unset means passkeys and Google
 *                 are both off.
 * WEBAUTHN_RP_ID  Optional. A registrable suffix of PUBLIC_URL's host to use
 *                 as the RP ID instead of the host itself.
 * GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
 *                 The Google OAuth client (Web application). Both set (and
 *                 PUBLIC_URL usable) turns "Sign in with Google" on.
 */

export const DEV_PUBLIC_URL = 'http://localhost:4200/bingo';
export const GOOGLE_CALLBACK_PATH = '/api/sign-in/google/callback';
export const RP_NAME = 'Bingo Party';

export interface SignInConfig {
  /** No trailing slash, e.g. https://bingo.shivanshmishra.in/bingo. Null when unset or unusable. */
  publicUrl: string | null;
  /** e.g. https://bingo.shivanshmishra.in */
  origin: string | null;
  rpId: string | null;
  /** Passkeys need a secure context: https, or http on localhost. */
  passkeys: boolean;
  google: { clientId: string; clientSecret: string; redirectUri: string } | null;
}

type Env = Partial<Record<'PUBLIC_URL' | 'WEBAUTHN_RP_ID' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET' | 'NODE_ENV', string>>;

const isLocalHost = (host: string) => host === 'localhost' || host.endsWith('.localhost');

/** Reads the config from `env`. Cheap, so callers read it per request and tests can change env between cases. */
export function signInConfig(env: Env = process.env): SignInConfig {
  const off: SignInConfig = { publicUrl: null, origin: null, rpId: null, passkeys: false, google: null };
  const raw = (env.PUBLIC_URL ?? '').trim() || (env.NODE_ENV === 'production' ? '' : DEV_PUBLIC_URL);
  if (!raw) return off;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return off;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return off;
  if (url.username || url.password || url.search || url.hash) return off;
  const host = url.hostname.toLowerCase();
  const secure = url.protocol === 'https:' || isLocalHost(host);
  const publicUrl = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  const override = (env.WEBAUTHN_RP_ID ?? '').trim().toLowerCase();
  // The RP ID must be the host or a parent domain of it; anything else no browser accepts anyway.
  const rpId = override && (host === override || host.endsWith(`.${override}`)) && override.includes('.') ? override : host;
  const clientId = (env.GOOGLE_CLIENT_ID ?? '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? '').trim();
  return {
    publicUrl,
    origin: url.origin,
    rpId,
    passkeys: secure,
    // Google only redirects to https, or to http on localhost.
    google: clientId && clientSecret && secure ? { clientId, clientSecret, redirectUri: `${publicUrl}${GOOGLE_CALLBACK_PATH}` } : null,
  };
}

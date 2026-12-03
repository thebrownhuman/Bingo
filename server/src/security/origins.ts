import type { IncomingHttpHeaders } from 'http';
import type { CorsOptions, CorsOptionsDelegate, CorsRequest } from 'cors';

/** Anything with Node request headers: an Express request, a raw IncomingMessage, or cors's CorsRequest. */
type WithHeaders = { headers: IncomingHttpHeaders };

/**
 * Parses ALLOWED_ORIGINS: a comma-separated list of exact origins such as
 * `https://bingo.example.com,http://192.168.1.20:8080`. Blank or unset means
 * no extra origins (same-origin only). Trailing slashes are dropped so
 * `https://a.com/` matches the `https://a.com` a browser sends.
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, '').toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Whether a request with this Origin header may use the API / socket:
 * - no Origin at all (curl, health checks, same-origin GETs, server-to-server): allowed;
 * - an Origin whose hostname equals the request's Host header hostname: allowed.
 *   Scheme and port are ignored on purpose: TLS ends at Cloudflare, and the
 *   bundled nginx forwards `Host: $host`, which drops the port a LAN visitor
 *   typed (e.g. :8080), so a strict host:port match would refuse real users;
 * - an Origin listed in ALLOWED_ORIGINS: allowed;
 * - anything else: refused.
 */
export function isOriginAllowed(origin: string | undefined, host: string | undefined, allowed: readonly string[]): boolean {
  if (!origin) return true;
  const normalised = origin.trim().replace(/\/+$/, '').toLowerCase();
  if (allowed.includes(normalised)) return true;
  if (!host) return false;
  try {
    return new URL(normalised).hostname === new URL(`http://${host.trim().toLowerCase()}`).hostname;
  } catch {
    return false;
  }
}

function headerOf(req: WithHeaders, name: 'origin' | 'host'): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Checks a raw Node request against the allow-list. */
export function requestOriginAllowed(req: WithHeaders, allowed: readonly string[]): boolean {
  return isOriginAllowed(headerOf(req, 'origin'), headerOf(req, 'host'), allowed);
}

/**
 * `cors` options delegate: reflects the Origin back only when it is allowed.
 * A refused origin gets no CORS headers, so the browser won't let the page
 * read the response.
 */
export function corsDelegate(allowed: readonly string[]): CorsOptionsDelegate<CorsRequest> {
  return (req, callback) => {
    const options: CorsOptions = { origin: requestOriginAllowed(req, allowed) };
    callback(null, options);
  };
}

/** The allow-list for this process, from the ALLOWED_ORIGINS env var. */
export function allowedOriginsFromEnv(env: { ALLOWED_ORIGINS?: string } = process.env): string[] {
  return parseAllowedOrigins(env.ALLOWED_ORIGINS);
}

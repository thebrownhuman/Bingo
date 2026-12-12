import { parseJoinCode } from '../../core/invite';

/** What a bare room code looks like before normalizing (case and outer spaces are forgiven). */
const BARE_CODE = /^\s*[A-Za-z0-9]{4}\s*$/;
const CODE_SEGMENT = /^[A-Za-z0-9]{4}$/;

/**
 * The room code in a scanned QR, or null if it isn't one of ours.
 *
 * Accepted: a bare 4-character code, or one of this app's own join links:
 * same origin as `baseUri` and path `<base>join/<CODE>` (a trailing slash,
 * query or hash is ignored). Anything else, including links to other sites
 * and other paths on this one, is rejected, so a scan can never navigate away.
 */
export function parseScannedCode(raw: string | null | undefined, baseUri: string): string | null {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  if (BARE_CODE.test(raw)) return parseJoinCode(raw);

  let url: URL;
  let base: URL;
  try {
    url = new URL(raw.trim());
    base = new URL(baseUri);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;

  const prefix = new URL('join/', base).pathname;
  if (!url.pathname.startsWith(prefix)) return null;
  const segment = url.pathname.slice(prefix.length).replace(/\/$/, '');
  return CODE_SEGMENT.test(segment) ? parseJoinCode(segment) : null;
}

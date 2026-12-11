/**
 * Invite helpers: join links, room-code parsing, safe post-login redirects,
 * and "share, else copy" with fallbacks for plain-http LAN hosts (where
 * `navigator.share` and `navigator.clipboard` don't exist at all).
 */

/** Room codes are 4 letters/digits; the server is the real authority on which ones exist. */
const ROOM_CODE = /^[A-Z0-9]{4}$/;

/** Normalizes a typed/linked room code ("7k4p", " 7K4P ") to "7K4P", or null if it can't be one. */
export function parseJoinCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return ROOM_CODE.test(code) ? code : null;
}

/** In-app route for a join link. */
export function joinPath(code: string): string {
  return `/join/${code}`;
}

/**
 * Absolute join link, resolved against the document's base URI (which
 * carries the `/bingo/` base path), e.g. `https://host/bingo/join/7K4P`.
 */
export function buildJoinLink(baseUri: string, code: string): string {
  return new URL(`join/${encodeURIComponent(code)}`, baseUri).href;
}

/**
 * A `redirect` query value is only followed if it is an in-app path: it must
 * start with a single `/` (no `//host` or `/\host` protocol-relative tricks,
 * no schemes) and must not point back at the login or change-password screen.
 */
export function safeRedirect(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null;
  if (/^\/(?:login|change-password)(?:[/?#]|$)/.test(raw)) return null;
  return raw;
}

export type ShareResult = 'shared' | 'copied' | 'cancelled' | 'failed';

/** The bits of `navigator` used here, so specs can pass fakes. */
export interface ShareNavigator {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
  clipboard?: { writeText(text: string): Promise<void> };
}

/** Copies text: async Clipboard API when present, else a hidden-textarea `execCommand('copy')` (insecure-context LAN hosts). */
export async function copyText(text: string, nav: ShareNavigator, doc: Document | null): Promise<boolean> {
  if (nav.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch {
      /* permission denied / not focused — try the legacy path */
    }
  }
  if (!doc?.body) return false;
  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  doc.body.appendChild(area);
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    return doc.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/**
 * Opens the native share sheet when there is one; otherwise (or if sharing
 * fails for a reason other than the user dismissing it) copies the link.
 */
export async function shareOrCopy(data: { title: string; text: string; url: string }, nav: ShareNavigator, doc: Document | null): Promise<ShareResult> {
  const canShare = typeof nav.share === 'function' && (typeof nav.canShare !== 'function' || nav.canShare(data));
  if (canShare) {
    try {
      await nav.share!(data);
      return 'shared';
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return 'cancelled';
      /* NotAllowedError etc. — fall through to copying */
    }
  }
  return (await copyText(data.url, nav, doc)) ? 'copied' : 'failed';
}

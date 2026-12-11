import webpush from 'web-push';
import { userStore } from '../db/userStore';
import { pushStore, StoredSubscription } from './push.store';

/**
 * Sends Web Push alerts with the server's VAPID keys. Off unless
 * VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are all set (and
 * web-push accepts them): then `enabled` is false, `GET /api/push/key` says
 * so, the client hides its switch and every send is a no-op.
 *
 * Sending is fire-and-forget. It never throws and never blocks the caller
 * (the game loop): failures are logged, and a subscription the push service
 * no longer knows (404/410) is deleted.
 */

export interface PushAlert {
  title: string;
  body: string;
  /** Same tag replaces the alert already shown instead of stacking (one per room). */
  tag: string;
  /** Path the alert opens when tapped, e.g. `/bingo/room/7K4P`. */
  url: string;
  /** Seconds the push service may hold the alert for an offline device. */
  ttl: number;
}

type Env = Record<string, string | undefined>;

let publicKey: string | null = null;

/** Hosts of the browsers' push services. Anything else is refused, so the server can't be pointed at arbitrary URLs. */
const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com', // Chrome, Edge, Android
  'push.services.mozilla.com', // Firefox
  'push.apple.com', // Safari, iPhone web apps
  'notify.windows.com', // older Edge
];

/** Decoded byte length of a base64url string, or -1 when it isn't one. */
function base64UrlBytes(value: unknown): number {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200 || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return -1;
  return Buffer.from(value.replace(/=+$/, ''), 'base64url').length;
}

/** The subscription a browser sends (PushSubscription.toJSON()), checked; null when it isn't a valid one. */
export function parseSubscription(raw: unknown): Omit<StoredSubscription, 'createdAt'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const { endpoint, keys, expirationTime } = raw as Record<string, unknown>;
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return null;
  if (!keys || typeof keys !== 'object') return null;
  const { p256dh, auth } = keys as Record<string, unknown>;
  // An uncompressed P-256 point is 65 bytes; the auth secret is 16.
  if (base64UrlBytes(p256dh) !== 65 || base64UrlBytes(auth) !== 16) return null;
  if (expirationTime !== undefined && expirationTime !== null && (typeof expirationTime !== 'number' || !Number.isFinite(expirationTime))) {
    return null;
  }
  return {
    endpoint,
    keys: { p256dh: p256dh as string, auth: auth as string },
    expirationTime: typeof expirationTime === 'number' ? expirationTime : null,
  };
}

/** Status code of a web-push send error, if it has one. */
function statusOf(err: unknown): number | undefined {
  const code = (err as { statusCode?: unknown })?.statusCode;
  return typeof code === 'number' ? code : undefined;
}

export const pushService = {
  /**
   * Reads the VAPID settings. Call once at start-up (createBingoServer does).
   * Missing or invalid keys turn the feature off, with a log line for the
   * invalid case; nothing here throws.
   */
  configure(env: Env = process.env): boolean {
    publicKey = null;
    const pub = env.VAPID_PUBLIC_KEY?.trim();
    const priv = env.VAPID_PRIVATE_KEY?.trim();
    const subject = env.VAPID_SUBJECT?.trim();
    if (!pub || !priv || !subject) return false;
    try {
      webpush.setVapidDetails(subject, pub, priv);
    } catch (err) {
      console.error('[push] VAPID settings rejected, push alerts are off:', err instanceof Error ? err.message : err);
      return false;
    }
    publicKey = pub;
    return true;
  },

  get enabled(): boolean {
    return publicKey !== null;
  },

  /** The VAPID public key browsers subscribe with, or null while off. */
  get publicKey(): string | null {
    return publicKey;
  },

  /**
   * Alerts every device of an account. Returns at once; the sends run in the
   * background. Does nothing while off or for an id that isn't an account
   * (bots, guests).
   */
  sendToUser(userId: string, alert: PushAlert): void {
    if (!publicKey) return;
    if (!userStore.byId(userId)) return;
    const devices = pushStore.list(userId);
    if (devices.length === 0) return;
    const payload = JSON.stringify(toNotification(alert));
    for (const device of devices) {
      void sendOne(userId, device, payload, alert.ttl);
    }
  },
};

/** The payload Angular's service worker shows (and opens `url` from on tap). */
export function toNotification(alert: PushAlert) {
  return {
    notification: {
      title: alert.title,
      body: alert.body,
      tag: alert.tag,
      renotify: true,
      icon: '/bingo/icons/icon-192.png',
      badge: '/bingo/icons/icon-192.png',
      data: {
        onActionClick: {
          default: { operation: 'navigateLastFocusedOrOpen', url: alert.url },
        },
      },
    },
  };
}

async function sendOne(userId: string, device: StoredSubscription, payload: string, ttl: number): Promise<void> {
  try {
    await webpush.sendNotification(
      { endpoint: device.endpoint, keys: device.keys },
      payload,
      { TTL: ttl, urgency: 'high', timeout: 10_000 }
    );
  } catch (err) {
    const status = statusOf(err);
    if (status === 404 || status === 410) {
      // The browser unsubscribed or the subscription expired: forget it.
      await pushStore.remove(userId, device.endpoint).catch(() => undefined);
      return;
    }
    console.error(`[push] send failed${status ? ` (${status})` : ''}:`, err instanceof Error ? err.message : err);
  }
}

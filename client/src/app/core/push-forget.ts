import { serverUrl } from './server.config';

export interface ForgetPushDeps {
  nav?: Navigator;
  fetch?: typeof fetch;
  /** The whole thing gives up after this long; logout never waits on it anyway. */
  timeoutMs?: number;
}

/**
 * Forgets this device's push subscription on sign-out, so the next person
 * signing in on a shared phone does not get the last account's alerts.
 * Tells the server first (with the session token, still valid here), then
 * unsubscribes the browser. Best effort: time-boxed, never throws.
 *
 * Kept free of SwPush and Angular so the logout path can load it with a
 * dynamic import: it adds nothing to the app's first bundle.
 */
export async function forgetPushDevice(token: string | null, deps: ForgetPushDeps = {}): Promise<void> {
  const nav = deps.nav ?? (typeof navigator === 'undefined' ? undefined : navigator);
  const doFetch = deps.fetch ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  const timeoutMs = deps.timeoutMs ?? 2000;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve();
    }, timeoutMs);
  });
  const work = (async () => {
    const registration = await nav?.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    if (token && doFetch) {
      await doFetch(`${serverUrl()}/api/push/unsubscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
        signal: abort.signal,
      }).catch(() => undefined);
    }
    await subscription.unsubscribe();
  })().catch(() => undefined);
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

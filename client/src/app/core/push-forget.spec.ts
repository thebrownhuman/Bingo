import { forgetPushDevice } from './push-forget';

function fakeNav(subscription: { endpoint: string; unsubscribe: jasmine.Spy } | null, registration = true): Navigator {
  return {
    serviceWorker: {
      getRegistration: async () => (registration ? { pushManager: { getSubscription: async () => subscription } } : undefined),
    },
  } as unknown as Navigator;
}

function fakeSub() {
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', unsubscribe: jasmine.createSpy('unsubscribe').and.resolveTo(true) };
}

describe('forgetPushDevice (sign-out)', () => {
  it('tells the server with the session token, then unsubscribes the device', async () => {
    const sub = fakeSub();
    const fetch = jasmine.createSpy('fetch').and.resolveTo(new Response(null, { status: 204 }));
    await forgetPushDevice('tok', { nav: fakeNav(sub), fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.calls.mostRecent().args as [string, RequestInit];
    expect(url).toMatch(/\/api\/push\/unsubscribe$/);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok');
    expect(JSON.parse(init.body as string)).toEqual({ endpoint: sub.endpoint });
    expect(sub.unsubscribe).toHaveBeenCalled();
  });

  it('still unsubscribes the device when the server call fails or there is no token', async () => {
    const a = fakeSub();
    await forgetPushDevice('tok', { nav: fakeNav(a), fetch: jasmine.createSpy('fetch').and.rejectWith(new Error('offline')) });
    expect(a.unsubscribe).toHaveBeenCalled();

    const b = fakeSub();
    const fetch = jasmine.createSpy('fetch');
    await forgetPushDevice(null, { nav: fakeNav(b), fetch });
    expect(fetch).not.toHaveBeenCalled();
    expect(b.unsubscribe).toHaveBeenCalled();
  });

  it('does nothing without a subscription or a service worker', async () => {
    const fetch = jasmine.createSpy('fetch');
    await forgetPushDevice('tok', { nav: fakeNav(null), fetch });
    await forgetPushDevice('tok', { nav: fakeNav(null, false), fetch });
    await forgetPushDevice('tok', { nav: {} as Navigator, fetch });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gives up after the time box and never throws', async () => {
    const sub = fakeSub();
    let aborted = false;
    const fetch = jasmine.createSpy('fetch').and.callFake((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => ((aborted = true), reject(new Error('aborted')))))
    );
    const started = Date.now();
    await forgetPushDevice('tok', { nav: fakeNav(sub), fetch, timeoutMs: 30 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(aborted).toBeTrue();

    const broken = { serviceWorker: { getRegistration: () => Promise.reject(new Error('boom')) } } as unknown as Navigator;
    await expectAsync(forgetPushDevice('tok', { nav: broken })).toBeResolved();
  });
});

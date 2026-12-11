import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwPush } from '@angular/service-worker';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from './auth.service';
import { BROWSER_WINDOW } from './browser-window';
import { PushAlertsService } from './push-alerts.service';
import { FakeWindowOptions, fakeWindow } from './testing/fake-window';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1';
const KEY = 'BPublicKeyForTests';

interface Options {
  win?: FakeWindowOptions;
  /** Gives the window Notification (with this permission) and PushManager. */
  permission?: NotificationPermission | null;
  swEnabled?: boolean;
  /** No SwPush provider at all (dev server, specs). */
  noSw?: boolean;
  guest?: boolean;
  existing?: boolean;
}

function fakeSubscription(endpoint = 'https://fcm.googleapis.com/fcm/send/abc'): PushSubscription {
  return { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }) } as unknown as PushSubscription;
}

function setup(options: Options = {}) {
  const fake = fakeWindow(options.win);
  const win = fake.win as unknown as Record<string, unknown>;
  const notification = { permission: options.permission ?? 'default' };
  if (options.permission !== null) {
    win['Notification'] = Object.assign(function Notification() {}, notification);
    win['PushManager'] = function PushManager() {};
  }
  const subscription = new BehaviorSubject<PushSubscription | null>(options.existing ? fakeSubscription() : null);
  const swPush = {
    isEnabled: options.swEnabled ?? true,
    subscription,
    requestSubscription: jasmine.createSpy('requestSubscription'),
    unsubscribe: jasmine.createSpy('unsubscribe').and.callFake(async () => subscription.next(null)),
  };
  const current = signal<{ token: string; user: { userId: string; guest?: boolean } } | null>({
    token: 't',
    user: { userId: 'ava', guest: options.guest === true },
  });
  const auth = {
    current,
    get isGuest() {
      return current()?.user.guest === true;
    },
  };
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: BROWSER_WINDOW, useValue: fake.win },
      { provide: AuthService, useValue: auth },
      ...(options.noSw ? [] : [{ provide: SwPush, useValue: swPush }]),
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  const svc = TestBed.inject(PushAlertsService);
  return { svc, http, swPush, subscription, win, current, notification: win['Notification'] as { permission: NotificationPermission } };
}

/** Answers the key request (if one was made), then lets the service settle. */
async function load(svc: PushAlertsService, http: HttpTestingController, reply: object | 'error' = { enabled: true, publicKey: KEY }) {
  const done = svc.load();
  await Promise.resolve();
  const req = http.match((r) => r.url.endsWith('/api/push/key'));
  for (const r of req) {
    if (reply === 'error') r.flush('no', { status: 404, statusText: 'Not Found' });
    else r.flush(reply);
  }
  await done;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('PushAlertsService', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('starts off: the switch shows, unchecked, without asking for permission', async () => {
    const { svc, http, swPush } = setup();
    expect(svc.visible()).toBeFalse(); // still loading
    await load(svc, http);
    expect(svc.state()).toBe('off');
    expect(svc.visible()).toBeTrue();
    expect(svc.actionable()).toBeTrue();
    expect(swPush.requestSubscription).not.toHaveBeenCalled();
  });

  it('is hidden when the server has push off, or the key request fails', async () => {
    const a = setup();
    await load(a.svc, a.http, { enabled: false });
    expect(a.svc.state()).toBe('unavailable');
    expect(a.svc.visible()).toBeFalse();
    TestBed.resetTestingModule();
    const b = setup();
    await load(b.svc, b.http, 'error');
    expect(b.svc.state()).toBe('unavailable');
  });

  it('is hidden for guests, without asking the server', async () => {
    const { svc, http } = setup({ guest: true });
    await svc.load();
    http.expectNone((r) => r.url.endsWith('/api/push/key'));
    expect(svc.state()).toBe('unavailable');
  });

  it('says unsupported where the browser has no Push API or no service worker', async () => {
    const a = setup({ permission: null });
    await load(a.svc, a.http);
    expect(a.svc.state()).toBe('unsupported');
    expect(a.svc.visible()).toBeTrue();
    expect(a.svc.actionable()).toBeFalse();
    TestBed.resetTestingModule();
    const b = setup({ swEnabled: false });
    await load(b.svc, b.http);
    expect(b.svc.state()).toBe('unsupported');
    TestBed.resetTestingModule();
    const c = setup({ noSw: true });
    await load(c.svc, c.http);
    expect(c.svc.state()).toBe('unsupported');
  });

  it('on iPhone Safari (not installed) says to add the app to the Home Screen', async () => {
    const { svc, http } = setup({ permission: null, win: { userAgent: IPHONE_UA } });
    await load(svc, http);
    expect(svc.state()).toBe('ios-install');
    expect(svc.actionable()).toBeFalse();
  });

  it('says blocked when notifications are denied in the browser', async () => {
    const { svc, http } = setup({ permission: 'denied' });
    await load(svc, http);
    expect(svc.state()).toBe('blocked');
    expect(svc.actionable()).toBeFalse();
  });

  it('turning on asks for permission, subscribes with the server key and saves the device', async () => {
    const { svc, http, swPush } = setup();
    await load(svc, http);
    swPush.requestSubscription.and.resolveTo(fakeSubscription());
    const done = svc.toggle();
    expect(svc.state()).toBe('busy');
    expect(swPush.requestSubscription).toHaveBeenCalledWith({ serverPublicKey: KEY });
    await settle();
    const req = http.expectOne((r) => r.url.endsWith('/api/push/subscribe'));
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } } });
    req.flush(null, { status: 204, statusText: 'No Content' });
    await done;
    expect(svc.state()).toBe('on');
  });

  it('when the permission prompt is denied, shows blocked', async () => {
    const { svc, http, swPush, notification } = setup();
    await load(svc, http);
    swPush.requestSubscription.and.callFake(async () => {
      notification.permission = 'denied';
      throw new Error('denied');
    });
    await svc.toggle();
    expect(svc.state()).toBe('blocked');
  });

  it('when the server refuses the device, unsubscribes again and stays off with an error', async () => {
    const { svc, http, swPush } = setup();
    await load(svc, http);
    swPush.requestSubscription.and.resolveTo(fakeSubscription());
    const done = svc.toggle();
    await settle();
    http.expectOne((r) => r.url.endsWith('/api/push/subscribe')).flush('bad', { status: 400, statusText: 'Bad Request' });
    await done;
    expect(svc.state()).toBe('off');
    expect(svc.error()).toContain("Couldn't");
    expect(swPush.unsubscribe).toHaveBeenCalled();
  });

  it('an existing subscription loads as on and is sent to the server again', async () => {
    const { svc, http } = setup({ permission: 'granted', existing: true });
    await load(svc, http);
    expect(svc.state()).toBe('on');
    http.expectOne((r) => r.url.endsWith('/api/push/subscribe')).flush(null, { status: 204, statusText: 'No Content' });
  });

  it('turning off tells the server and unsubscribes the device', async () => {
    const { svc, http, swPush } = setup({ permission: 'granted', existing: true });
    await load(svc, http);
    http.expectOne((r) => r.url.endsWith('/api/push/subscribe')).flush(null, { status: 204, statusText: 'No Content' });
    const done = svc.toggle();
    await settle();
    const req = http.expectOne((r) => r.url.endsWith('/api/push/unsubscribe'));
    expect(req.request.body).toEqual({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' });
    req.flush(null, { status: 204, statusText: 'No Content' });
    await done;
    expect(swPush.unsubscribe).toHaveBeenCalled();
    expect(svc.state()).toBe('off');
  });

  it('starts over when the account signs out, and loads again for the next one', async () => {
    const { svc, http, current } = setup();
    await load(svc, http);
    expect(svc.state()).toBe('off');

    current.set(null);
    TestBed.tick();
    expect(svc.state()).toBe('loading');
    expect(svc.visible()).toBeFalse();

    current.set({ token: 't2', user: { userId: 'guest-1', guest: true } });
    TestBed.tick();
    await svc.load();
    expect(svc.state()).toBe('unavailable'); // a guest now: not the last account's switch
  });

  it('a load still running for the last account does not set the next one\'s state', async () => {
    const { svc, http, current } = setup();
    TestBed.tick();
    const done = svc.load();
    await Promise.resolve();
    const req = http.expectOne((r) => r.url.endsWith('/api/push/key'));
    current.set(null);
    TestBed.tick();
    req.flush({ enabled: true, publicKey: KEY });
    await done;
    expect(svc.state()).toBe('loading');
  });
});

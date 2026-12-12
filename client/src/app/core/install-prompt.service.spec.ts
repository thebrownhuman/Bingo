import { TestBed } from '@angular/core/testing';
import { BROWSER_WINDOW } from './browser-window';
import { InstallPromptService, iosBrowser, isIos } from './install-prompt.service';
import { FakeWindowOptions, fakeWindow } from './testing/fake-window';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const KEY = 'bingo-party-ios-install-hint';
const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME_IOS_UA = `${IOS} CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1`;
const FIREFOX_IOS_UA = `${IOS} FxiOS/146.0 Mobile/15E148 Safari/605.1.15`;
const EDGE_IOS_UA = `${IOS} Version/26.0 EdgiOS/143.3650.80 Mobile/15E148 Safari/605.1.15`;
const SAFARI_26_UA = `${IOS} Version/26.1 Mobile/15E148 Safari/604.1`;
const INSTAGRAM_UA = `${IOS} Mobile/15E148 Instagram 407.0.0.0.0 (iPhone16,2; iOS 26_1; en_US)`;
const FACEBOOK_UA = `${IOS} Mobile/15E148 [FBAN/FBIOS;FBAV/530.0.0.0;FBBV/1;FBDV/iPhone16,2;FBMD/iPhone;FBSN/iOS;FBSV/26.1]`;
const GOOGLE_APP_UA = `${IOS} GSA/400.0.0 Mobile/15E148 Safari/604.1`;

function promptEvent(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  const prompt = jasmine.createSpy('prompt').and.resolveTo();
  Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome, platform: 'web' }) });
  return { event, prompt };
}

describe('InstallPromptService', () => {
  function setup(options: FakeWindowOptions = {}) {
    const fake = fakeWindow(options);
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useValue: fake.win }] });
    return { svc: TestBed.inject(InstallPromptService), fake };
  }

  it('keeps the browser install event and shows its dialog once', async () => {
    const { svc, fake } = setup();
    expect(svc.canInstall()).toBeFalse();

    const { event, prompt } = promptEvent('accepted');
    fake.win.dispatchEvent(event);
    expect(event.defaultPrevented).withContext('no mini-infobar').toBeTrue();
    expect(svc.canInstall()).toBeTrue();

    expect(await svc.install()).toBeTrue();
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(svc.canInstall()).toBeFalse();
    expect(await svc.install()).withContext('the event works once').toBeFalse();
  });

  it('reports a dismissed dialog', async () => {
    const { svc, fake } = setup();
    fake.win.dispatchEvent(promptEvent('dismissed').event);
    expect(await svc.install()).toBeFalse();
  });

  it('hides the button once the app is installed', () => {
    const { svc, fake } = setup();
    fake.win.dispatchEvent(promptEvent().event);
    fake.win.dispatchEvent(new Event('appinstalled'));
    expect(svc.canInstall()).toBeFalse();
  });

  it('offers nothing when already running from the home screen', () => {
    const { svc, fake } = setup({ displayStandalone: true });
    fake.win.dispatchEvent(promptEvent().event);
    expect(svc.standalone()).toBeTrue();
    expect(svc.canInstall()).toBeFalse();
    expect(svc.showIosHint()).toBeFalse();
  });

  it('follows the display mode when the app is opened from the home screen', () => {
    const { svc, fake } = setup();
    fake.win.dispatchEvent(promptEvent().event);
    fake.setDisplayStandalone(true);
    expect(svc.standalone()).toBeTrue();
    expect(svc.canInstall()).toBeFalse();
  });

  it('shows the iPhone hint until it is dismissed, and remembers that', () => {
    const { svc, fake } = setup({ userAgent: IPHONE_UA });
    expect(svc.showIosHint()).toBeTrue();
    svc.dismissIosHint();
    expect(svc.showIosHint()).toBeFalse();
    expect(fake.store.get(KEY)).toBe('dismissed');
  });

  it('skips the iPhone hint once dismissed before', () => {
    const { svc } = setup({ userAgent: IPHONE_UA, storage: { [KEY]: 'dismissed' } });
    expect(svc.showIosHint()).toBeFalse();
  });

  it('skips the iPhone hint in the home-screen app (navigator.standalone)', () => {
    const { svc } = setup({ userAgent: IPHONE_UA, iosStandalone: true });
    expect(svc.standalone()).toBeTrue();
    expect(svc.showIosHint()).toBeFalse();
  });

  it('shows no iPhone hint on Android', () => {
    const { svc } = setup();
    expect(svc.showIosHint()).toBeFalse();
  });

  it('tells iPads asking for the desktop site from Macs', () => {
    expect(isIos({ userAgent: IPHONE_UA, maxTouchPoints: 5 } as Navigator)).toBeTrue();
    expect(isIos({ userAgent: MAC_UA, maxTouchPoints: 5 } as Navigator)).withContext('iPadOS').toBeTrue();
    expect(isIos({ userAgent: MAC_UA, maxTouchPoints: 0 } as Navigator)).withContext('Mac').toBeFalse();
  });

  it('tells the iOS browsers apart for the hint', () => {
    expect(iosBrowser(IPHONE_UA)).toBe('safari');
    expect(iosBrowser(SAFARI_26_UA)).toBe('safari');
    expect(iosBrowser(MAC_UA)).withContext('iPad asking for the desktop site').toBe('safari');
    expect(iosBrowser(CHROME_IOS_UA)).toBe('chrome');
    expect(iosBrowser(FIREFOX_IOS_UA)).toBe('firefox');
    expect(iosBrowser(EDGE_IOS_UA)).toBe('edge');
    expect(iosBrowser(INSTAGRAM_UA)).toBe('other');
    expect(iosBrowser(FACEBOOK_UA)).toBe('other');
    expect(iosBrowser(GOOGLE_APP_UA)).toBe('other');
    expect(iosBrowser('')).toBe('other');
  });

  it('shows the hint in Chrome on iPhone too, worded for Chrome', () => {
    const { svc } = setup({ userAgent: CHROME_IOS_UA });
    expect(svc.showIosHint()).toBeTrue();
    expect(svc.iosBrowser).toBe('chrome');
  });
});

import { TestBed } from '@angular/core/testing';
import { BROWSER_WINDOW } from '../core/browser-window';
import { fakeWindow } from '../core/testing/fake-window';
import { hindiNumber } from './hindi-numbers';
import { I18nService, LANG_KEY } from './i18n.service';
import { MESSAGES, MessageKey } from './messages';
import { matchServerText } from './server-text';
import { fill, hasMessage, joinNamesIn, listWithIn, translate, translatePlural } from './translate';

const KEYS = Object.keys(MESSAGES) as MessageKey[];
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('catalogue', () => {
  it('has text in both languages for every key', () => {
    // login.inviteJoinB is the (empty in English) tail of "Sign in to join room CODE"
    const empty = KEYS.filter((k) => k !== 'login.inviteJoinB' && (!MESSAGES[k].en.trim() || !MESSAGES[k].hi.trim()));
    expect(empty).toEqual([]);
  });

  it('uses the same {placeholders} in English and Hindi', () => {
    const bad = KEYS.filter((k) => placeholders(MESSAGES[k].en).join() !== placeholders(MESSAGES[k].hi).join());
    expect(bad).toEqual([]);
  });

  it('has both .one and .other for every counted message', () => {
    const missing: string[] = [];
    for (const k of KEYS) {
      const m = /^(.*)\.(one|other)$/.exec(k);
      if (!m) continue;
      const twin = `${m[1]}.${m[2] === 'one' ? 'other' : 'one'}`;
      if (!hasMessage(twin)) missing.push(twin);
    }
    expect(missing).toEqual([]);
  });

  it('keeps Hindi text free of stray English words for the plain UI keys', () => {
    // "Bingo" stays as is; a Hindi value equal to its English one is only fine for brand-like text
    const same = KEYS.filter((k) => MESSAGES[k].en === MESSAGES[k].hi && /[a-z]{4,}/i.test(MESSAGES[k].en) && !/Bingo|English|Google|QR|Wi-Fi/.test(MESSAGES[k].en));
    expect(same).toEqual([]);
  });
});

describe('translate helpers', () => {
  it('fills placeholders and leaves unknown ones visible', () => {
    expect(fill('Hi {name} {x}', { name: 'Asha' })).toBe('Hi Asha {x}');
  });

  it('picks singular for 1 (and 0 in Hindi)', () => {
    expect(translatePlural('en', 'off.calls', 1)).toBe('1 call');
    expect(translatePlural('en', 'off.calls', 0)).toBe('0 calls');
    expect(translatePlural('hi', 'off.calls', 0)).toBe(translate('hi', 'off.calls.one', { n: 0 }));
  });

  it('joins names per language', () => {
    expect(joinNamesIn('en', ['A', 'B', 'C'])).toBe('A, B & C');
    expect(joinNamesIn('hi', ['A', 'B', 'C'])).toBe('A, B और C');
    expect(joinNamesIn('hi', ['A'])).toBe('A');
    expect(listWithIn('hi', ['A', 'B'], 'or')).toBe('A या B');
    expect(listWithIn('en', ['A', 'B'], 'and')).toBe('A and B');
  });

  it('speaks Hindi number words up to 100, digits after', () => {
    expect(hindiNumber(17)).toBe('सत्रह');
    expect(hindiNumber(100)).toBe('सौ');
    expect(hindiNumber(101)).toBe('101');
  });
});

describe('server text', () => {
  it('maps a known English sentence and one with a placeholder', () => {
    expect(matchServerText('Session expired, please sign in again.')?.key).toBe('srv.sessionExpired');
    expect(matchServerText('Some sentence nobody wrote')).toBeNull();
  });
});

describe('I18nService', () => {
  function setup(storage: Record<string, string> = {}) {
    const browser = fakeWindow({ storage });
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useValue: browser.win }] });
    return { i18n: TestBed.inject(I18nService), browser };
  }

  it('defaults to English and shows server text untouched', () => {
    const { i18n } = setup();
    expect(i18n.lang()).toBe('en');
    expect(i18n.tr('Session expired, please sign in again.')).toBe('Session expired, please sign in again.');
  });

  it('switches to Hindi, remembers it and translates known server text', () => {
    const { i18n, browser } = setup();
    i18n.setLang('hi');
    expect(browser.store.get(LANG_KEY)).toBe('hi');
    expect(i18n.t('common.cancel')).toBe('रद्द करें');
    expect(i18n.tr('Session expired, please sign in again.')).toBe(MESSAGES['srv.sessionExpired'].hi);
    expect(i18n.tr('Totally unknown message')).toBe('Totally unknown message');
    expect(i18n.tr(null)).toBe('');
  });

  it('reads the stored language and ignores junk', () => {
    expect(setup({ [LANG_KEY]: 'hi' }).i18n.lang()).toBe('hi');
    TestBed.resetTestingModule();
    expect(setup({ [LANG_KEY]: 'fr' }).i18n.lang()).toBe('en');
  });

  it('rebuilds settings-change and team notices in Hindi', () => {
    const { i18n } = setup({ [LANG_KEY]: 'hi' });
    expect(i18n.tr('Ava set the turn limit to 15 seconds and bot speed to fast.')).toBe('Ava ने बारी की सीमा 15 सेकंड और बॉट की रफ़्तार तेज़ सेट किया।');
    expect(i18n.tr('Ava set hints to 3 per game and the series to best of 3 and turned Blind on.')).toBe(
      'Ava ने हिंट हर गेम में 3 और सीरीज़ बेस्ट ऑफ़ 3 सेट किया और ब्लाइंड चालू किया।',
    );
    expect(i18n.tr('Ava turned Speed on and turned Blind off.')).toBe('Ava ने स्पीड चालू किया और ब्लाइंड बंद किया।');
    expect(i18n.tr('Ava moved Ben to the Red team.')).toBe('Ava ने Ben को लाल टीम में भेजा।');
    expect(i18n.tr('Ava set something odd.')).toBe('Ava set something odd.');
  });
});

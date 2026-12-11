import { TestBed } from '@angular/core/testing';
import { BROWSER_WINDOW } from './browser-window';
import { FakeWindow, FakeWindowOptions, fakeWindow } from './testing/fake-window';
import { VoiceService } from './voice.service';

describe('VoiceService', () => {
  function setup(options: FakeWindowOptions = { speech: {} }): { svc: VoiceService; browser: FakeWindow } {
    const browser = fakeWindow(options);
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useValue: browser.win }] });
    return { svc: TestBed.inject(VoiceService), browser };
  }

  it('says the called number, cancelling whatever is still being said first', () => {
    const { svc, browser } = setup();
    expect(svc.supported).toBeTrue();
    expect(svc.enabled()).withContext('on by default').toBeTrue();
    svc.sayNumber(17);
    svc.sayNumber(4);
    expect(browser.speech!.log).toEqual(['cancel', 'speak:17', 'cancel', 'speak:4']);
    expect(browser.speech!.spoken[0].rate).toBe(1);
  });

  it('prefers an English voice', () => {
    const fr = { name: 'Amélie', lang: 'fr-FR', default: true, localService: true };
    const en = { name: 'Samantha', lang: 'en-US', default: false, localService: true };
    const { svc, browser } = setup({ speech: { voices: [fr, en] } });
    svc.sayNumber(9);
    expect(browser.speech!.spoken[0].voice).toBe(en as SpeechSynthesisVoice);
    expect(browser.speech!.spoken[0].lang).toBe('en-US');
  });

  it('falls back to an en-US utterance when no voices are listed yet', () => {
    const { svc, browser } = setup();
    svc.sayNumber(25);
    expect(browser.speech!.spoken[0].voice).toBeNull();
    expect(browser.speech!.spoken[0].lang).toBe('en-US');
  });

  it('stays quiet when turned off, remembers the choice, and stops mid-sentence', () => {
    const { svc, browser } = setup();
    svc.toggle();
    expect(svc.enabled()).toBeFalse();
    expect(browser.store.get('bingo-party-voice')).toBe('0');
    expect(browser.speech!.log).withContext('turning it off stops any speech').toEqual(['cancel']);
    svc.sayNumber(3);
    expect(browser.speech!.log).toEqual(['cancel']);
    svc.toggle();
    expect(browser.store.get('bingo-party-voice')).toBe('1');
  });

  it('reads the stored choice', () => {
    const { svc } = setup({ speech: {}, storage: { 'bingo-party-voice': '0' } });
    expect(svc.enabled()).toBeFalse();
  });

  it('unlocks speech with one silent utterance on the first tap (iPhone)', () => {
    const { browser } = setup();
    browser.win.document.dispatchEvent(new Event('touchend'));
    browser.win.document.dispatchEvent(new Event('click'));
    expect(browser.speech!.spoken.length).toBe(1);
    expect(browser.speech!.spoken[0].volume).toBe(0);
  });

  it('still unlocks on the first tap while voice is off, so turning it on later can speak', () => {
    const { svc, browser } = setup({ speech: {}, storage: { 'bingo-party-voice': '0' } });
    browser.win.document.dispatchEvent(new Event('click'));
    expect(browser.speech!.spoken.length).toBe(1);
    svc.toggle();
    svc.sayNumber(8);
    expect(browser.speech!.log.at(-1)).toBe('speak:8');
  });

  it('is unsupported, and does nothing, without speechSynthesis', () => {
    const { svc } = setup({});
    expect(svc.supported).toBeFalse();
    expect(() => {
      svc.sayNumber(5);
      svc.stop();
    }).not.toThrow();
  });
});

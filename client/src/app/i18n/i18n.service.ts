import { Injectable, inject, signal } from '@angular/core';
import { BROWSER_WINDOW, readStored, writeStored } from '../core/browser-window';
import { MessageKey, PluralKey } from './messages';
import { matchServerText } from './server-text';
import { translate, translatePlural } from './translate';
import { Lang, LANGS, MessageParams } from './types';

export const LANG_KEY = 'bingo-party-lang';

/**
 * The app's language: English (default) or Hindi. The choice is a signal kept
 * in localStorage (this device only), and `<html lang>` follows it. `t()`
 * reads the signal, so a template or computed that calls it updates on a switch.
 */
@Injectable({ providedIn: 'root' })
export class I18nService {
  private readonly browser = inject(BROWSER_WINDOW);
  private readonly _lang = signal<Lang>(storedLang(this.browser));
  readonly lang = this._lang.asReadonly();

  constructor() {
    this.applyToDocument(this._lang());
  }

  setLang(lang: Lang): void {
    this._lang.set(lang);
    writeStored(this.browser, LANG_KEY, lang);
    this.applyToDocument(lang);
  }

  /** The message in the current language, with `{name}` placeholders filled from `params`. */
  t(key: MessageKey, params?: MessageParams): string {
    return translate(this._lang(), key, params);
  }

  /** `<key>.one` or `<key>.other` by the count; `{n}` is the count. Hindi counts 0 as singular. */
  tn(key: PluralKey, n: number, params?: MessageParams): string {
    return translatePlural(this._lang(), key, n, params);
  }

  /**
   * English text from the server (or a stored flash message) in the current
   * language, when the catalogue knows the sentence; otherwise as it came.
   */
  tr(text: string | null | undefined): string {
    if (!text) return '';
    if (this._lang() === 'en') return text;
    const hit = matchServerText(text);
    return hit ? this.t(hit.key, hit.params) : text;
  }

  private applyToDocument(lang: Lang): void {
    try {
      this.browser.document.documentElement.lang = lang;
    } catch {
      /* a test window without a document element */
    }
  }
}

function storedLang(win: Window): Lang {
  const stored = readStored(win, LANG_KEY);
  return LANGS.find((l) => l === stored) ?? 'en';
}

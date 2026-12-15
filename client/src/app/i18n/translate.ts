import { MESSAGES, MessageKey, PluralKey } from './messages';
import { Lang, MessageParams } from './types';

/** Fills `{name}` placeholders; an unknown name is left as written, so a typo shows. */
export function fill(text: string, params?: MessageParams): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? whole : String(value);
  });
}

/** True when the catalogue has this key (for keys built from data, like a badge id). */
export function hasMessage(key: string): key is MessageKey {
  return Object.prototype.hasOwnProperty.call(MESSAGES, key);
}

/** One message in a given language. For plain functions that get the language as an argument. */
export function translate(lang: Lang, key: MessageKey, params?: MessageParams): string {
  return fill(MESSAGES[key][lang], params);
}

/** `<key>.one` or `<key>.other` by the count; `{n}` is the count. Hindi counts 0 as singular. */
export function translatePlural(lang: Lang, key: PluralKey, n: number, params?: MessageParams): string {
  const one = n === 1 || (lang === 'hi' && n === 0);
  return translate(lang, `${key}.${one ? 'one' : 'other'}`, { n, ...params });
}

/** "A, B & C" in English, "A, B और C" in Hindi. */
export function joinNamesIn(lang: Lang, names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  const and = lang === 'hi' ? 'और' : '&';
  return `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`;
}

/** "A, B and C" / "A, B or C" in English; "A, B और C" / "A, B या C" in Hindi. */
export function listWithIn(lang: Lang, items: string[], word: 'and' | 'or'): string {
  if (items.length <= 1) return items[0] ?? '';
  const w = lang === 'hi' ? (word === 'and' ? 'और' : 'या') : word;
  return `${items.slice(0, -1).join(', ')} ${w} ${items[items.length - 1]}`;
}

/** The locale for dates and numbers: the browser's own for English, Indian Hindi for Hindi. */
export function localeOf(lang: Lang): string | undefined {
  return lang === 'hi' ? 'hi-IN' : undefined;
}

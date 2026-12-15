/** The app's languages. English is the default; the choice is saved per device. */
export type Lang = 'en' | 'hi';

export const LANGS: readonly Lang[] = ['en', 'hi'];

/** How each language names itself (always in its own script, so a player can find theirs). */
export const LANG_NAMES: Record<Lang, string> = { en: 'English', hi: 'हिन्दी' };

/**
 * One message in both languages. Both are required, so a catalogue entry that
 * lacks Hindi does not compile. `{name}` marks a value filled in by `t(key, { name })`.
 */
export interface Message {
  en: string;
  hi: string;
}

/** Values filled into a message's `{name}` placeholders. */
export type MessageParams = Record<string, string | number | null | undefined>;

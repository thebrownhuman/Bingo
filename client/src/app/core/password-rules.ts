/** Mirrors server/src/auth/passwordRules.ts: the server re-checks, this just gives instant feedback. */
import { translate } from '../i18n/translate';
import { Lang } from '../i18n/types';

export const PASSWORD_MIN_LENGTH = 10;
/** bcrypt only reads the first 72 bytes of a password. */
export const PASSWORD_MAX_BYTES = 72;

/** Error message for a password about to be set, or null when it is fine. */
export function newPasswordError(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return `Password is too long (at most ${PASSWORD_MAX_BYTES} bytes, about ${PASSWORD_MAX_BYTES} plain characters).`;
  }
  return null;
}

/** UTF-8 length, the unit bcrypt's 72-byte limit is measured in. */
export function passwordBytes(password: string): number {
  return new TextEncoder().encode(password).length;
}

/** The live checklist under a new-password field. */
export function passwordChecks(password: string, lang: Lang = 'en'): { label: string; ok: boolean }[] {
  return [
    { label: translate(lang, 'pr.min', { n: PASSWORD_MIN_LENGTH }), ok: password.length >= PASSWORD_MIN_LENGTH },
    { label: translate(lang, 'pr.max', { n: PASSWORD_MAX_BYTES }), ok: password.length > 0 && passwordBytes(password) <= PASSWORD_MAX_BYTES },
  ];
}

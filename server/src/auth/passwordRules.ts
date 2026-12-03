/** Shortest password accepted when a password is set or changed. Older, shorter passwords still log in. */
export const PASSWORD_MIN_LENGTH = 10;
/** bcrypt only reads the first 72 bytes; anything past that would be silently ignored. */
export const PASSWORD_MAX_BYTES = 72;

export const PASSWORD_TOO_SHORT_MESSAGE = `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
export const PASSWORD_TOO_LONG_MESSAGE = `Password is too long (at most ${PASSWORD_MAX_BYTES} bytes, about ${PASSWORD_MAX_BYTES} plain characters).`;

/** Checks a password that is about to be stored. Returns an error message, or null when it is fine. */
export function newPasswordError(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) return PASSWORD_TOO_SHORT_MESSAGE;
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) return PASSWORD_TOO_LONG_MESSAGE;
  return null;
}

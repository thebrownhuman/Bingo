/** Mirrors server/src/auth/passwordRules.ts: the server re-checks, this just gives instant feedback. */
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

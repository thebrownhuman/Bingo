/**
 * Usernames double as file names (data/players/<username>.json), so they must
 * never contain path separators, traversal segments or other odd characters.
 * 3-32 chars of letters, digits, '_', '-', '.', not starting with a dot.
 */
const USERNAME_PATTERN = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{2,31}$/;

export const USERNAME_RULE_MESSAGE =
  "Username must be 3-32 characters: letters, numbers, '_', '-' or '.', and can't start with a dot.";

export function isValidUsername(value: unknown): value is string {
  return typeof value === 'string' && USERNAME_PATTERN.test(value);
}

import { describe, expect, it } from 'vitest';
import { newPasswordError, PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH } from './passwordRules';

describe('newPasswordError', () => {
  it('needs at least 10 characters', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10);
    expect(newPasswordError('123456789')).toMatch(/at least 10/);
    expect(newPasswordError('1234567890')).toBeNull();
  });

  it('allows at most 72 bytes, counted in UTF-8', () => {
    expect(PASSWORD_MAX_BYTES).toBe(72);
    expect(newPasswordError('a'.repeat(72))).toBeNull();
    expect(newPasswordError('a'.repeat(73))).toMatch(/72 bytes/);
    expect(newPasswordError('é'.repeat(36))).toBeNull(); // 72 bytes
    expect(newPasswordError('é'.repeat(37))).toMatch(/72 bytes/); // 74 bytes
  });

  it('rejects non-strings', () => {
    expect(newPasswordError(undefined)).not.toBeNull();
    expect(newPasswordError(12345678901)).not.toBeNull();
  });
});

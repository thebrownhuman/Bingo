import { describe, expect, it } from 'vitest';
import { isValidUsername, USERNAME_RULE_MESSAGE } from './username';

describe('isValidUsername', () => {
  it.each(['admin', 'player1', 'shivansh', 'a_b-c.d', 'ABC', 'x'.repeat(32)])('accepts %s', (name) => {
    expect(isValidUsername(name)).toBe(true);
  });

  it.each([
    '',
    'ab',
    'x'.repeat(33),
    '..',
    '../../package',
    '..%2F..%2Fpackage',
    '.hidden',
    'a/b',
    'a\\b',
    'with space',
    'nul\0byte',
    'émile',
  ])('rejects %j', (name) => {
    expect(isValidUsername(name)).toBe(false);
  });

  it('rejects non-strings', () => {
    expect(isValidUsername(undefined)).toBe(false);
    expect(isValidUsername(123)).toBe(false);
    expect(isValidUsername({})).toBe(false);
  });

  it('has a friendly rule message', () => {
    expect(USERNAME_RULE_MESSAGE).toMatch(/3/);
  });
});

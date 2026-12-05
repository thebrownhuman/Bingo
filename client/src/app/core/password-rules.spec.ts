import { newPasswordError } from './password-rules';

describe('newPasswordError', () => {
  it('needs at least 10 characters', () => {
    expect(newPasswordError('123456789')).toMatch(/at least 10/);
    expect(newPasswordError('1234567890')).toBeNull();
  });

  it('allows at most 72 bytes, counted in UTF-8', () => {
    expect(newPasswordError('a'.repeat(72))).toBeNull();
    expect(newPasswordError('a'.repeat(73))).toMatch(/72 bytes/);
    expect(newPasswordError('é'.repeat(37))).toMatch(/72 bytes/);
  });
});

import { GUEST_CODE_BAD_CHAR, GUEST_CODE_EMPTY, GUEST_CODE_SHORT, guestCodeError, normalizeGuestCode } from './guest-code';

describe('guest room code', () => {
  describe('normalizeGuestCode', () => {
    it('upper-cases and drops spaces and dashes', () => {
      expect(normalizeGuestCode('7k4p')).toBe('7K4P');
      expect(normalizeGuestCode(' 7k 4p ')).toBe('7K4P');
      expect(normalizeGuestCode('7K-4P')).toBe('7K4P');
    });

    it('keeps at most 4 characters', () => {
      expect(normalizeGuestCode('7K4PX')).toBe('7K4P');
    });

    it('takes the code out of a pasted invite link', () => {
      expect(normalizeGuestCode('https://bingo.example.com/bingo/join/7k4p')).toBe('7K4P');
      expect(normalizeGuestCode('  http://192.168.1.5:4200/bingo/join/7K4P?ref=qr ')).toBe('7K4P');
      expect(normalizeGuestCode('/join/ab2c/')).toBe('AB2C');
      expect(normalizeGuestCode('Join my game! https://x.test/bingo/join/MN7Q')).toBe('MN7Q');
    });

    it('does not take a 5-character path segment as a code', () => {
      expect(normalizeGuestCode('https://x.test/bingo/join/ABCDE')).not.toBe('ABCD');
    });
  });

  describe('guestCodeError', () => {
    it('accepts a code from the room-code alphabet', () => {
      expect(guestCodeError('7K4P', true)).toBeNull();
      expect(guestCodeError('ZZ22', true)).toBeNull();
    });

    it('flags O, 0, I, 1 and symbols at once, even while typing', () => {
      for (const code of ['O', '7K0P', 'I', '1', '7K4!', 'É']) {
        expect(guestCodeError(code, false)).withContext(code).toBe(GUEST_CODE_BAD_CHAR);
      }
    });

    it('lets a short code through while typing, not on submit', () => {
      expect(guestCodeError('', false)).toBeNull();
      expect(guestCodeError('7K', false)).toBeNull();
      expect(guestCodeError('', true)).toBe(GUEST_CODE_EMPTY);
      expect(guestCodeError('7K', true)).toBe(GUEST_CODE_SHORT);
    });
  });
});

import { guestNameError, tidyGuestName } from './guest-name';

describe('guest names', () => {
  it('tidies spacing like the server', () => {
    expect(tidyGuestName('  Mary   Ann ')).toBe('Mary Ann');
  });

  it('accepts names the server accepts', () => {
    for (const name of ['Al', 'Mary Ann', "O'Neil", 'x_y.z-9', 'a'.repeat(20)]) {
      expect(guestNameError(name)).withContext(name).toBeNull();
    }
  });

  it('explains what is wrong with a bad name', () => {
    expect(guestNameError('   ')).toBe('Enter a name.');
    expect(guestNameError('a')).toContain('at least 2');
    expect(guestNameError('a'.repeat(21))).toContain('at most 20');
    expect(guestNameError('<b>')).toContain('letters, numbers');
    expect(guestNameError('Аlice')).toContain('letters, numbers'); // Cyrillic А
    expect(guestNameError('-dash')).toContain('starting with');
  });
});

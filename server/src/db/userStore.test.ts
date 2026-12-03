import { describe, expect, it } from 'vitest';
import { userStore } from './userStore';

describe('userStore path safety', () => {
  it('never resolves a traversal username to a file outside the players dir', () => {
    // data/players/../../package.json would be server/package.json
    expect(userStore.byUsername('../../package')).toBeUndefined();
    expect(userStore.byUsername('..\\..\\package')).toBeUndefined();
    expect(userStore.byUsername('../../tsconfig')).toBeUndefined();
  });

  it('refuses to write a user with an invalid username', () => {
    expect(() =>
      userStore.upsert({
        id: 'x',
        username: '../../evil',
        passwordHash: 'h',
        displayName: 'Evil',
        role: 'player',
        games: [],
      })
    ).toThrow();
  });
});

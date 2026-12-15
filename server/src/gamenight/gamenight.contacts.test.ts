import { describe, expect, it, vi } from 'vitest';

const users = vi.hoisted(() => new Map<string, { id: string; displayName: string; games: unknown[] }>());
vi.mock('../db/userStore', () => ({
  userStore: { byId: (id: string) => users.get(id), all: () => [...users.values()] },
}));

import { newGuestId } from '../guest/guest.identity';
import { MAX_CONTACTS, contactsOf } from './gamenight.contacts';

const add = (id: string, displayName: string, games: unknown[] = []) => users.set(id, { id, displayName, games });
const game = (opponentIds?: string[], opponents: string[] = []) => ({ opponentIds, opponents });

describe('who a host may invite', () => {
  it('lists the accounts played with, most recent opponent first, once each', () => {
    users.clear();
    add('ann', 'Ann');
    add('bob', 'Bob');
    add('me', 'Me', [game(['bob']), game(['ann', 'bob']), game(['ann'])]);
    expect(contactsOf('me')).toEqual([
      { id: 'bob', displayName: 'Bob' },
      { id: 'ann', displayName: 'Ann' },
    ]);
  });

  it('leaves out the host, guests, bots and accounts that are gone', () => {
    users.clear();
    add('ann', 'Ann');
    add('me', 'Me', [game(['me', newGuestId(), 'bot_1', 'gone', 'ann'])]);
    expect(contactsOf('me').map((c) => c.id)).toEqual(['ann']);
  });

  it('matches older history records, which carry names only, to accounts', () => {
    users.clear();
    add('ann', 'Ann');
    add('me', 'Me', [game(undefined, ['ANN', 'Nobody'])]);
    expect(contactsOf('me')).toEqual([{ id: 'ann', displayName: 'Ann' }]);
  });

  it('gives a stranger nothing and an unknown account nothing', () => {
    users.clear();
    add('ann', 'Ann');
    expect(contactsOf('ann')).toEqual([]);
    expect(contactsOf('ghost')).toEqual([]);
  });

  it('is capped', () => {
    users.clear();
    const ids = Array.from({ length: MAX_CONTACTS + 20 }, (_, i) => `p${i}`);
    for (const id of ids) add(id, id);
    add('me', 'Me', [game(ids)]);
    expect(contactsOf('me')).toHaveLength(MAX_CONTACTS);
  });
});

import { describe, expect, it, vi } from 'vitest';

vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  return { ...actual, randomInt: vi.fn(actual.randomInt) };
});

import { randomInt } from 'crypto';
import { partyStore } from './party.store';

describe('#18: room codes', () => {
  it('are drawn with crypto.randomInt from the unambiguous alphabet', () => {
    vi.mocked(randomInt).mockClear();
    const party = partyStore.create('u', 4);
    expect(party.roomCode).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
    expect(vi.mocked(randomInt)).toHaveBeenCalledTimes(4);
    expect(party.finishedAt).toBeNull();
    partyStore.remove(party.roomCode);
  });

  it('lookups by a non-string room code return undefined instead of throwing', () => {
    expect(partyStore.get(5)).toBeUndefined();
    expect(partyStore.get(null)).toBeUndefined();
    expect(partyStore.get(undefined)).toBeUndefined();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { partyStore } from './party.store';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('#18: room codes', () => {
  it('are drawn with crypto.getRandomValues from the unambiguous alphabet', () => {
    const draw = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const party = partyStore.create('u', 4);
    expect(party.roomCode).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
    expect(draw).toHaveBeenCalled();
    expect(party.finishedAt).toBeNull();
    partyStore.remove(party.roomCode);
  });

  it('map each random byte onto the 32-character alphabet', () => {
    const bytes = [0, 33, 255, 31];
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      const view = array as unknown as Uint8Array;
      for (let i = 0; i < view.length; i++) view[i] = bytes.shift()!;
      return array;
    });
    const party = partyStore.create('u', 4);
    expect(party.roomCode).toBe('AB99');
    partyStore.remove(party.roomCode);
  });

  it('lookups by a non-string room code return undefined instead of throwing', () => {
    expect(partyStore.get(5)).toBeUndefined();
    expect(partyStore.get(null)).toBeUndefined();
    expect(partyStore.get(undefined)).toBeUndefined();
  });
});

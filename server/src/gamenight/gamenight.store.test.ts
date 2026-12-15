import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gameNightStore } from './gamenight.store';
import { DEFAULT_GAME_NIGHT_SETTINGS, DAY_MS, GameNight, PRUNE_AFTER_MS } from './gamenight.types';

let dir: string;
let file: string;

const night = (over: Partial<GameNight> = {}): GameNight => ({
  id: 'n1',
  hostId: 'host',
  hostName: 'Hana',
  title: 'Friday',
  startsAt: 5000,
  settings: { ...DEFAULT_GAME_NIGHT_SETTINGS },
  invitees: [{ userId: 'a', name: 'Ann', rsvp: 'yes', invitedAt: 1, answeredAt: 2 }],
  status: 'scheduled',
  createdAt: 1,
  updatedAt: 1,
  remindedAt: null,
  startAlertAt: null,
  roomCode: null,
  openedAt: null,
  endedAt: null,
  ...over,
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-gnstore-'));
  file = path.join(dir, 'data', 'gamenights.json');
  gameNightStore.resetForTests(file);
});

afterEach(async () => {
  await gameNightStore.flush();
  vi.restoreAllMocks();
  gameNightStore.resetForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('game night store', () => {
  it('writes the file (creating its folder) and reads it back after a restart', async () => {
    await gameNightStore.put(night());
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toMatchObject({ version: 1, nights: [{ id: 'n1', title: 'Friday' }] });
    gameNightStore.resetForTests(file);
    expect(gameNightStore.get('n1')).toEqual(night());
  });

  it('writes through a temp file and leaves none behind', async () => {
    const writes: string[] = [];
    const real = fs.promises.writeFile;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (p, data, opts) => {
      writes.push(String(p));
      return real(p, data, opts as BufferEncoding);
    });
    await gameNightStore.put(night());
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toBe(file);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['gamenights.json']);
  });

  it('shares one save between changes made before it starts', async () => {
    await Promise.all([gameNightStore.put(night()), gameNightStore.put(night({ title: 'Two' })), gameNightStore.put(night({ id: 'n2' }))]);
    expect(gameNightStore.writeStats()).toMatchObject({ started: 1, coalesced: 2, failed: 0 });
    gameNightStore.resetForTests(file);
    expect(gameNightStore.get('n1')!.title).toBe('Two');
    expect(gameNightStore.all()).toHaveLength(2);
  });

  it('hands out copies, so a caller cannot change the stored night by accident', async () => {
    await gameNightStore.put(night());
    gameNightStore.get('n1')!.invitees[0].rsvp = 'no';
    expect(gameNightStore.get('n1')!.invitees[0].rsvp).toBe('yes');
  });

  it('keeps the night in memory and retries when a save fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('disk full'));
    await gameNightStore.put(night());
    expect(gameNightStore.writeStats().failed).toBe(1);
    expect(gameNightStore.get('n1')).toBeDefined();
    spy.mockRestore();
    await gameNightStore.put(night({ id: 'n2' }));
    gameNightStore.resetForTests(file);
    expect(gameNightStore.all().map((n) => n.id)).toEqual(['n1', 'n2']);
  });

  it('moves a file it cannot read aside and starts empty', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not json');
    gameNightStore.resetForTests(file);
    expect(gameNightStore.all()).toEqual([]);
    const files = fs.readdirSync(path.dirname(file));
    expect(files.some((f) => f.startsWith('gamenights.json.corrupt-'))).toBe(true);
    await gameNightStore.put(night());
    expect(gameNightStore.get('n1')).toBeDefined();
  });

  it('skips entries that are not valid game nights instead of failing', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, nights: [night(), { id: 'bad' }, null, 7] }));
    gameNightStore.resetForTests(file);
    expect(gameNightStore.all().map((n) => n.id)).toEqual(['n1']);
  });

  it('prunes ended nights after 3 days and scheduled ones long after their start', async () => {
    await gameNightStore.put(night({ id: 'cancelled', status: 'cancelled', endedAt: 1000 }));
    await gameNightStore.put(night({ id: 'stale', status: 'scheduled', startsAt: 1000 }));
    await gameNightStore.put(night({ id: 'fresh', status: 'cancelled', endedAt: 1000 + 2 * DAY_MS }));
    await gameNightStore.put(night({ id: 'later', status: 'scheduled', startsAt: 1000 + 10 * DAY_MS }));
    expect(gameNightStore.prune(1000 + PRUNE_AFTER_MS - 1)).toBe(0);
    expect(gameNightStore.prune(1000 + PRUNE_AFTER_MS)).toBe(2);
    expect(gameNightStore.all().map((n) => n.id).sort()).toEqual(['fresh', 'later']);
    await gameNightStore.flush();
    gameNightStore.resetForTests(file);
    expect(gameNightStore.all().map((n) => n.id).sort()).toEqual(['fresh', 'later']);
  });
});

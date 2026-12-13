import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyEntry, dailyStore } from './daily.store';

let dir: string;
let file: string;

const entry = (over: Partial<DailyEntry> = {}): DailyEntry => ({
  name: 'Asha',
  outcome: 'won',
  calls: 17,
  startedAt: 1000,
  finishedAt: 2000,
  ...over,
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-daily-'));
  file = path.join(dir, 'data', 'daily.json');
  dailyStore.resetForTests(file);
});

afterEach(async () => {
  await dailyStore.flush();
  vi.restoreAllMocks();
  dailyStore.resetForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('daily store', () => {
  it('writes the file (creating its folder) and reads it back after a restart', async () => {
    await dailyStore.put('2026-12-13', 'u1', entry());
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toMatchObject({ version: 1, days: { '2026-12-13': { u1: { calls: 17 } } } });
    dailyStore.resetForTests(file);
    expect(dailyStore.get('2026-12-13', 'u1')).toEqual(entry());
    expect(dailyStore.daysOf('u1')).toEqual(['2026-12-13']);
  });

  it('writes through a temp file and leaves none behind', async () => {
    const writes: string[] = [];
    const real = fs.promises.writeFile;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (p, data, opts) => {
      writes.push(String(p));
      return real(p, data, opts as BufferEncoding);
    });
    await dailyStore.put('2026-12-13', 'u1', entry());
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toBe(file);
    expect(writes[0].endsWith('.tmp')).toBe(true);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['daily.json']);
  });

  it('shares one save between changes made before it starts, and keeps the newest', async () => {
    const a = dailyStore.put('2026-12-13', 'u1', entry({ outcome: 'playing', calls: null, finishedAt: null }));
    const b = dailyStore.put('2026-12-13', 'u1', entry());
    const c = dailyStore.put('2026-12-13', 'u2', entry({ name: 'Ben', outcome: 'lost', calls: 20 }));
    await Promise.all([a, b, c]);
    expect(dailyStore.writeStats()).toMatchObject({ started: 1, coalesced: 2, failed: 0 });
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(onDisk.days['2026-12-13'].u1.outcome).toBe('won');
    expect(onDisk.days['2026-12-13'].u2.outcome).toBe('lost');
  });

  it('a failed save keeps the change in memory, leaves the old file intact, and the next save writes it', async () => {
    await dailyStore.put('2026-12-13', 'u1', entry());
    const before = fs.readFileSync(file, 'utf-8');
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('disk full'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await dailyStore.put('2026-12-14', 'u1', entry());
    expect(dailyStore.writeStats().failed).toBe(1);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['daily.json']);
    expect(dailyStore.get('2026-12-14', 'u1')).toBeDefined();
    await dailyStore.put('2026-12-15', 'u1', entry());
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(Object.keys(onDisk.days)).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
  });

  it('moves an unreadable file aside instead of writing over it', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not json');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(dailyStore.get('2026-12-13', 'u1')).toBeUndefined();
    const names = fs.readdirSync(path.dirname(file));
    expect(names.some((n) => n.startsWith('daily.json.corrupt-'))).toBe(true);
    await dailyStore.put('2026-12-13', 'u1', entry());
    expect(dailyStore.get('2026-12-13', 'u1')).toEqual(entry());
  });

  it('drops malformed entries and days when loading', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, days: { '2026-12-13': { u1: entry(), u2: { name: 'x', outcome: 'cheated' } }, 'not-a-day': { u1: entry() } } })
    );
    expect(dailyStore.entries('2026-12-13').map(([id]) => id)).toEqual(['u1']);
    expect(dailyStore.daysOf('u1')).toEqual(['2026-12-13']);
  });

  it('hands out copies', () => {
    void dailyStore.put('2026-12-13', 'u1', entry());
    dailyStore.get('2026-12-13', 'u1')!.calls = 1;
    expect(dailyStore.get('2026-12-13', 'u1')!.calls).toBe(17);
  });
});

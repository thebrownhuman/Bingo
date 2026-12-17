/**
 * Frozen seasons on disk: one JSON file, `data/seasons.json` (env
 * `BINGO_SEASONS_FILE` overrides it; tests point it at a temp dir).
 *
 * Saved the way the game night store saves: loaded once and served from
 * memory; every change lands in memory first and the file is written
 * write-then-rename off the event loop, so a crash never leaves a truncated
 * file. Saves run one at a time; changes made while one is in flight go in the
 * next. A failed save keeps the change in memory and the next save retries.
 *
 * A file that can't be read is moved aside (`seasons.json.corrupt-<time>`),
 * never written over, and the store starts empty (the next sweep rebuilds what
 * the players' history still holds).
 */
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../dataDir';
import { parseKey } from './season.time';
import { ArchivedSeason, Podium, SeasonFile, SeasonRow } from './season.types';

const DEFAULT_FILE = path.join(DATA_DIR, 'seasons.json');
const FILE_VERSION = 1;
const ignore = (): void => undefined;

let filePath = process.env.BINGO_SEASONS_FILE || DEFAULT_FILE;
let loaded: { firstGameAt: number | null; seasons: Map<string, ArchivedSeason> } | null = null;
let tail: Promise<void> = Promise.resolve();
let queued: Promise<void> | null = null;
let tmpSeq = 0;
const stats = { started: 0, coalesced: 0, failed: 0 };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

function reviveRow(value: unknown): SeasonRow | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  if (!isInt(r['rank']) || typeof r['userId'] !== 'string' || typeof r['displayName'] !== 'string') return null;
  if (!isInt(r['games']) || !isInt(r['wins']) || !isInt(r['streak'])) return null;
  return { rank: r['rank'], userId: r['userId'], displayName: r['displayName'], games: r['games'], wins: r['wins'], streak: r['streak'] };
}

function revivePodium(value: unknown): Podium | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Record<string, unknown>;
  if (typeof p['userId'] !== 'string' || (p['place'] !== 1 && p['place'] !== 2 && p['place'] !== 3)) return null;
  return { userId: p['userId'], place: p['place'] };
}

/** A stored season, checked and copied; null when it is not one (it is dropped, and the next sweep rebuilds it). */
function revive(value: unknown): ArchivedSeason | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  if (!parseKey(s['key']) || !isInt(s['frozenAt']) || !Array.isArray(s['rows']) || !Array.isArray(s['podium'])) return null;
  return {
    key: s['key'] as string,
    frozenAt: s['frozenAt'],
    rows: (s['rows'] as unknown[]).map(reviveRow).filter((r): r is SeasonRow => r !== null),
    podium: (s['podium'] as unknown[]).map(revivePodium).filter((p): p is Podium => p !== null),
  };
}

function parse(text: string): NonNullable<typeof loaded> {
  const data = JSON.parse(text) as Partial<SeasonFile>;
  if (!data || data.version !== FILE_VERSION || !Array.isArray(data.seasons)) throw new Error('not a seasons file');
  const seasons = new Map<string, ArchivedSeason>();
  for (const entry of data.seasons) {
    const season = revive(entry);
    if (season && !seasons.has(season.key)) seasons.set(season.key, season);
  }
  return { firstGameAt: isInt(data.firstGameAt) ? data.firstGameAt : null, seasons };
}

function load(): NonNullable<typeof loaded> {
  if (loaded) return loaded;
  let text: string | null = null;
  try {
    text = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[seasons] could not read the seasons file:', err);
  }
  loaded = { firstGameAt: null, seasons: new Map() };
  if (text !== null) {
    try {
      loaded = parse(text);
    } catch (err) {
      const aside = `${filePath}.corrupt-${Date.now()}`;
      console.error(`[seasons] seasons file unreadable, moved to ${aside}:`, (err as Error).message);
      try {
        fs.renameSync(filePath, aside);
      } catch {
        // Leave it where it is; the next save replaces it with what memory holds.
      }
    }
  }
  return loaded;
}

function serialize(): string {
  const { firstGameAt, seasons } = load();
  const out: SeasonFile = { version: FILE_VERSION, firstGameAt, seasons: [...seasons.values()].sort((a, b) => (a.key < b.key ? -1 : 1)) };
  return JSON.stringify(out);
}

async function writeAtomic(data: string): Promise<void> {
  tmpSeq += 1;
  const tmp = `${filePath}.${process.pid}.${tmpSeq}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(tmp, data, 'utf-8');
    await fs.promises.rename(tmp, filePath);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(ignore);
    throw err;
  }
}

/** Queues a save, or joins the one queued that has not started yet. Never rejects. */
function scheduleSave(): Promise<void> {
  if (queued) {
    stats.coalesced += 1;
    return queued;
  }
  const save = tail.then(async () => {
    queued = null;
    stats.started += 1;
    const data = serialize();
    try {
      await writeAtomic(data);
    } catch (err) {
      stats.failed += 1;
      console.error('[seasons] could not save seasons; kept in memory, the next save retries:', err);
    }
  });
  queued = save;
  tail = save;
  return save;
}

export const seasonStore = {
  get(key: string): ArchivedSeason | undefined {
    const season = load().seasons.get(key);
    return season ? structuredClone(season) : undefined;
  },

  has(key: string): boolean {
    return load().seasons.has(key);
  },

  /** Every frozen season, oldest first. */
  all(): ArchivedSeason[] {
    return [...load().seasons.values()].map((s) => structuredClone(s)).sort((a, b) => (a.key < b.key ? -1 : 1));
  },

  /**
   * Freezes a season. A key that is already frozen is left alone (a season is
   * written once), and false comes back. Resolves with true once it is saved.
   */
  async freeze(season: ArchivedSeason, overwrite = false): Promise<boolean> {
    const { seasons } = load();
    if (seasons.has(season.key) && !overwrite) return false;
    seasons.set(season.key, structuredClone(season));
    await scheduleSave();
    return true;
  },

  firstGameAt(): number | null {
    return load().firstGameAt;
  },

  /** Remembers an earlier first game; a later one changes nothing. */
  noteFirstGame(at: number): void {
    const state = load();
    if (state.firstGameAt !== null && state.firstGameAt <= at) return;
    state.firstGameAt = at;
    void scheduleSave();
  },

  /** Resolves once every save queued so far has finished. */
  flush(): Promise<void> {
    return tail;
  },

  writeStats(): { started: number; coalesced: number; failed: number } {
    return { ...stats };
  },

  /** Tests: forget memory and read from `file` (or the default) next time. */
  resetForTests(file?: string): void {
    filePath = file ?? process.env.BINGO_SEASONS_FILE ?? DEFAULT_FILE;
    loaded = null;
    tail = Promise.resolve();
    queued = null;
    stats.started = stats.coalesced = stats.failed = 0;
  },
};

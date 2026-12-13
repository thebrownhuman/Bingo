/**
 * Ranked daily results, kept apart from game history and the leaderboard:
 * one JSON file, `data/daily.json` (env `BINGO_DAILY_FILE` overrides it;
 * tests point it at a temp dir).
 *
 * Saved the way the user store saves a player: loaded once and served from
 * memory, every change lands in memory first, and the file is written
 * write-then-rename off the event loop, so a crash never leaves a truncated
 * file. Saves run one at a time; changes made while one is in flight go in
 * the next, and several changes before a save starts share it. A failed save
 * keeps the change in memory and the next save retries.
 *
 * A file that can't be read is moved aside (`daily.json.corrupt-<time>`),
 * never written over, and the store starts empty.
 */
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../dataDir';
import { isDay } from './daily.calendar';

const DEFAULT_FILE = path.join(DATA_DIR, 'daily.json');
const FILE_VERSION = 1;

/**
 * - playing: the ranked game has started (the attempt is used up);
 * - won / lost: it finished;
 * - left: the player quit or the room closed before the end.
 */
export type DailyOutcome = 'playing' | 'won' | 'lost' | 'left';

export interface DailyEntry {
  /** The player's display name when they played. */
  name: string;
  outcome: DailyOutcome;
  /** Numbers called by the end of the game (everyone's calls), or null until it finished. */
  calls: number | null;
  /** Epoch ms the game started. */
  startedAt: number;
  /** Epoch ms it finished (or was left), or null while playing. */
  finishedAt: number | null;
}

interface DailyFile {
  version: typeof FILE_VERSION;
  /** day → account id → that player's ranked attempt. */
  days: Record<string, Record<string, DailyEntry>>;
}

const OUTCOMES: readonly DailyOutcome[] = ['playing', 'won', 'lost', 'left'];
const ignore = (): void => undefined;

let filePath = process.env.BINGO_DAILY_FILE || DEFAULT_FILE;
let days: Map<string, Map<string, DailyEntry>> | null = null;
let tail: Promise<void> = Promise.resolve();
let queued: Promise<void> | null = null;
let tmpSeq = 0;
const stats = { started: 0, coalesced: 0, failed: 0 };

function validEntry(value: unknown): value is DailyEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.name === 'string' &&
    OUTCOMES.includes(e.outcome as DailyOutcome) &&
    (e.calls === null || (Number.isInteger(e.calls) && (e.calls as number) >= 0)) &&
    typeof e.startedAt === 'number' &&
    (e.finishedAt === null || typeof e.finishedAt === 'number')
  );
}

function parse(text: string): Map<string, Map<string, DailyEntry>> {
  const data = JSON.parse(text) as DailyFile;
  if (!data || data.version !== FILE_VERSION || typeof data.days !== 'object' || data.days === null) {
    throw new Error('not a daily results file');
  }
  const out = new Map<string, Map<string, DailyEntry>>();
  for (const [day, players] of Object.entries(data.days)) {
    if (!isDay(day) || !players || typeof players !== 'object') continue;
    const map = new Map<string, DailyEntry>();
    for (const [userId, entry] of Object.entries(players)) if (validEntry(entry)) map.set(userId, { ...entry });
    if (map.size) out.set(day, map);
  }
  return out;
}

function load(): Map<string, Map<string, DailyEntry>> {
  if (days) return days;
  let text: string | null = null;
  try {
    text = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[daily] could not read results file:', err);
  }
  days = new Map();
  if (text !== null) {
    try {
      days = parse(text);
    } catch (err) {
      const aside = `${filePath}.corrupt-${Date.now()}`;
      console.error(`[daily] results file unreadable, moved to ${aside}:`, (err as Error).message);
      try {
        fs.renameSync(filePath, aside);
      } catch {
        // Leave it where it is; the next save replaces it with what memory holds.
      }
    }
  }
  return days;
}

function serialize(): string {
  const out: DailyFile = { version: FILE_VERSION, days: {} };
  for (const [day, players] of [...load().entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out.days[day] = Object.fromEntries(players);
  }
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
    // From here on a change needs a save of its own: this one serializes now.
    queued = null;
    stats.started += 1;
    const data = serialize();
    try {
      await writeAtomic(data);
    } catch (err) {
      stats.failed += 1;
      console.error('[daily] could not save results; kept in memory, the next save retries:', err);
    }
  });
  queued = save;
  tail = save;
  return save;
}

export const dailyStore = {
  get(day: string, userId: string): DailyEntry | undefined {
    const entry = load().get(day)?.get(userId);
    return entry ? { ...entry } : undefined;
  },

  /** Every ranked attempt of one day, by account id. */
  entries(day: string): [userId: string, entry: DailyEntry][] {
    return [...(load().get(day) ?? new Map<string, DailyEntry>()).entries()].map(([id, e]) => [id, { ...e }]);
  },

  /** The days this account made a ranked attempt, oldest first. */
  daysOf(userId: string): string[] {
    const out: string[] = [];
    for (const [day, players] of load()) if (players.has(userId)) out.push(day);
    return out.sort();
  },

  /** Records (or updates) an attempt; resolves once it is on disk (or the save failed and was logged). */
  put(day: string, userId: string, entry: DailyEntry): Promise<void> {
    const all = load();
    let players = all.get(day);
    if (!players) all.set(day, (players = new Map()));
    players.set(userId, { ...entry });
    return scheduleSave();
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
    filePath = file ?? process.env.BINGO_DAILY_FILE ?? DEFAULT_FILE;
    days = null;
    tail = Promise.resolve();
    queued = null;
    stats.started = stats.coalesced = stats.failed = 0;
  },
};

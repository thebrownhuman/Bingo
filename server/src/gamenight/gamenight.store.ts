/**
 * Game nights on disk: one JSON file, `data/gamenights.json` (env
 * `BINGO_GAMENIGHT_FILE` overrides it; tests point it at a temp dir).
 *
 * Saved the way the daily store and the user store save: loaded once and
 * served from memory; every change lands in memory first and the file is
 * written write-then-rename off the event loop, so a crash never leaves a
 * truncated file. Saves run one at a time; changes made while one is in
 * flight go in the next, and several changes before a save starts share it.
 * A failed save keeps the change in memory and the next save retries.
 *
 * A file that can't be read is moved aside (`gamenights.json.corrupt-<time>`),
 * never written over, and the store starts empty.
 */
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../dataDir';
import { DEFAULT_GAME_NIGHT_SETTINGS, GameNight, GameNightSettings, GameNightStatus, Invitee, PRUNE_AFTER_MS, RSVP_ANSWERS } from './gamenight.types';
import { parseGameNightSettings } from './gamenight.validate';

const DEFAULT_FILE = path.join(DATA_DIR, 'gamenights.json');
const FILE_VERSION = 1;
const STATUSES: readonly GameNightStatus[] = ['scheduled', 'open', 'cancelled', 'missed'];
const ignore = (): void => undefined;

interface GameNightFile {
  version: typeof FILE_VERSION;
  nights: GameNight[];
}

let filePath = process.env.BINGO_GAMENIGHT_FILE || DEFAULT_FILE;
let nights: Map<string, GameNight> | null = null;
let tail: Promise<void> = Promise.resolve();
let queued: Promise<void> | null = null;
let tmpSeq = 0;
const stats = { started: 0, coalesced: 0, failed: 0 };

const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const isIntOrNull = (value: unknown): value is number | null => value === null || isInt(value);

function validInvitee(value: unknown): value is Invitee {
  if (!value || typeof value !== 'object') return false;
  const i = value as Record<string, unknown>;
  return (
    typeof i['userId'] === 'string' &&
    typeof i['name'] === 'string' &&
    (i['rsvp'] === 'pending' || RSVP_ANSWERS.includes(i['rsvp'] as never)) &&
    isInt(i['invitedAt']) &&
    isIntOrNull(i['answeredAt'])
  );
}

/** A stored game night, checked and copied; null when the entry is not one (it is dropped). */
function revive(value: unknown): GameNight | null {
  if (!value || typeof value !== 'object') return null;
  const n = value as Record<string, unknown>;
  if (
    typeof n['id'] !== 'string' ||
    typeof n['hostId'] !== 'string' ||
    typeof n['hostName'] !== 'string' ||
    typeof n['title'] !== 'string' ||
    !isInt(n['startsAt']) ||
    !STATUSES.includes(n['status'] as GameNightStatus) ||
    !Array.isArray(n['invitees']) ||
    !isInt(n['createdAt']) ||
    !isInt(n['updatedAt'])
  ) {
    return null;
  }
  let settings: GameNightSettings;
  try {
    settings = parseGameNightSettings(n['settings'], DEFAULT_GAME_NIGHT_SETTINGS);
  } catch {
    settings = { ...DEFAULT_GAME_NIGHT_SETTINGS };
  }
  return {
    id: n['id'],
    hostId: n['hostId'],
    hostName: n['hostName'],
    title: n['title'],
    startsAt: n['startsAt'],
    settings,
    invitees: (n['invitees'] as unknown[]).filter(validInvitee).map((i) => ({ ...i })),
    status: n['status'] as GameNightStatus,
    createdAt: n['createdAt'],
    updatedAt: n['updatedAt'],
    remindedAt: isIntOrNull(n['remindedAt']) ? (n['remindedAt'] as number | null) : null,
    startAlertAt: isIntOrNull(n['startAlertAt']) ? (n['startAlertAt'] as number | null) : null,
    roomCode: typeof n['roomCode'] === 'string' ? n['roomCode'] : null,
    openedAt: isIntOrNull(n['openedAt']) ? (n['openedAt'] as number | null) : null,
    endedAt: isIntOrNull(n['endedAt']) ? (n['endedAt'] as number | null) : null,
  };
}

function parse(text: string): Map<string, GameNight> {
  const data = JSON.parse(text) as GameNightFile;
  if (!data || data.version !== FILE_VERSION || !Array.isArray(data.nights)) throw new Error('not a game night file');
  const out = new Map<string, GameNight>();
  for (const entry of data.nights) {
    const night = revive(entry);
    if (night) out.set(night.id, night);
  }
  return out;
}

function load(): Map<string, GameNight> {
  if (nights) return nights;
  let text: string | null = null;
  try {
    text = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[gamenight] could not read the game night file:', err);
  }
  nights = new Map();
  if (text !== null) {
    try {
      nights = parse(text);
    } catch (err) {
      const aside = `${filePath}.corrupt-${Date.now()}`;
      console.error(`[gamenight] game night file unreadable, moved to ${aside}:`, (err as Error).message);
      try {
        fs.renameSync(filePath, aside);
      } catch {
        // Leave it where it is; the next save replaces it with what memory holds.
      }
    }
  }
  return nights;
}

function serialize(): string {
  const out: GameNightFile = { version: FILE_VERSION, nights: [...load().values()].sort((a, b) => a.startsAt - b.startsAt) };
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
      console.error('[gamenight] could not save game nights; kept in memory, the next save retries:', err);
    }
  });
  queued = save;
  tail = save;
  return save;
}

const copy = (night: GameNight): GameNight => structuredClone(night);

export const gameNightStore = {
  get(id: string): GameNight | undefined {
    const night = load().get(id);
    return night ? copy(night) : undefined;
  },

  /** Every stored game night (copies), soonest first. */
  all(): GameNight[] {
    return [...load().values()].map(copy).sort((a, b) => a.startsAt - b.startsAt);
  },

  /** Adds or replaces one; resolves once it is on disk (or the save failed and was logged). */
  put(night: GameNight): Promise<void> {
    load().set(night.id, copy(night));
    return scheduleSave();
  },

  /**
   * Forgets finished game nights: cancelled, missed or opened ones whose end
   * is older than PRUNE_AFTER_MS, and any that is still "scheduled" long after
   * its start (a leftover from a crash). Returns how many went.
   */
  prune(now: number): number {
    const all = load();
    let removed = 0;
    for (const [id, night] of all) {
      const ended = night.status === 'scheduled' ? night.startsAt : (night.endedAt ?? night.openedAt ?? night.updatedAt);
      if (ended + PRUNE_AFTER_MS <= now) {
        all.delete(id);
        removed += 1;
      }
    }
    if (removed) void scheduleSave();
    return removed;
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
    filePath = file ?? process.env.BINGO_GAMENIGHT_FILE ?? DEFAULT_FILE;
    nights = null;
    tail = Promise.resolve();
    queued = null;
    stats.started = stats.coalesced = stats.failed = 0;
  },
};

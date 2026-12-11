import fs from 'fs';
import path from 'path';
import { GameRecord, User } from '../types';
import { isValidUsername } from './username';

// One JSON file per player, named after their username, kept outside src/ so
// ts-node-dev's file watcher never sees these writes and restarts the
// process mid-request (that restart race was silently corrupting the old
// single shared users.json file — accounts were vanishing).
// BINGO_PLAYERS_DIR overrides it (tests point it at a temp dir).
const PLAYERS_DIR = process.env.BINGO_PLAYERS_DIR || path.join(__dirname, '..', '..', 'data', 'players');

/**
 * Newest games kept in each player's `games` list. Without a cap every game
 * made the file, and the synchronous write of it at game end, bigger forever.
 * 200 is months of evenings for a group of friends, and the file stays small
 * enough (about 40 KB) to write in well under a millisecond. Totals keep
 * counting past the cap (`gamesPlayed`, `gamesWon`).
 */
export const GAME_HISTORY_LIMIT = 200;

/**
 * The players, loaded from disk once and then kept in memory: every read is
 * served from here and every change lands here first. Keyed by lowercase
 * username, the same key as the file name.
 */
let users: Map<string, User> | null = null;
const keyById = new Map<string, string>();
/** Accounts removed while the server runs, so a late write or the disk fallback can't bring them back. */
const removedKeys = new Set<string>();

/** Per-player background save: at most one write in flight, and any number of changes made meanwhile share one follow-up write. */
interface Writer {
  /** Callers waiting for the follow-up write, or null when none is queued. */
  queued: Array<() => void> | null;
  /** Settles once this player has no write in flight or queued. */
  idle: Promise<void>;
}
const writers = new Map<string, Writer>();
const writeStats = { started: 0, coalesced: 0, failed: 0 };
let tmpSeq = 0;

function ensureDir(): void {
  if (!fs.existsSync(PLAYERS_DIR)) {
    fs.mkdirSync(PLAYERS_DIR, { recursive: true });
  }
}

/**
 * Maps a username to its file, or null when the username isn't a valid one
 * (see username.ts) or would somehow resolve outside PLAYERS_DIR. Usernames
 * come straight from request input, so this is the path-traversal guard.
 */
function filePathFor(username: string): string | null {
  if (!isValidUsername(username)) return null;
  const resolved = path.resolve(PLAYERS_DIR, `${username.toLowerCase()}.json`);
  if (path.dirname(resolved) !== path.resolve(PLAYERS_DIR)) return null;
  return resolved;
}

/** Fills in fields older files don't have and applies the history cap. */
function normalize(user: User): User {
  if (!Array.isArray(user.games)) user.games = [];
  if (typeof user.tokenVersion !== 'number') user.tokenVersion = 0;
  // Anything but an explicit true (missing on older files) means no forced change.
  user.mustChangePassword = user.mustChangePassword === true;
  // Totals are counted before the cap, so a long history trimmed on load keeps its real counts.
  if (typeof user.gamesPlayed !== 'number') user.gamesPlayed = user.games.length;
  if (typeof user.gamesWon !== 'number') user.gamesWon = user.games.filter((g) => g.won).length;
  if (user.games.length > GAME_HISTORY_LIMIT) user.games = user.games.slice(0, GAME_HISTORY_LIMIT);
  return user;
}

function readFile(filePath: string): User | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  let user: User;
  try {
    user = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as User;
  } catch {
    console.error(`Skipping unreadable player file: ${path.basename(filePath)}`);
    return undefined;
  }
  if (!user || typeof user !== 'object' || typeof user.id !== 'string' || typeof user.username !== 'string') {
    console.error(`Skipping player file without an id or username: ${path.basename(filePath)}`);
    return undefined;
  }
  return normalize(user);
}

const keyOf = (username: string) => username.toLowerCase();
/** Callers get copies, so changing one never changes the store without a save. */
const copy = (user: User): User => structuredClone(user);

function cache(): Map<string, User> {
  if (users) return users;
  users = new Map();
  ensureDir();
  for (const name of fs.readdirSync(PLAYERS_DIR)) {
    if (!name.endsWith('.json')) continue;
    const user = readFile(path.join(PLAYERS_DIR, name));
    if (user) remember(user);
  }
  return users;
}

function remember(user: User): void {
  const map = cache();
  const key = keyOf(user.username);
  const previous = map.get(key);
  if (previous && previous.id !== user.id) keyById.delete(previous.id);
  map.set(key, user);
  keyById.set(user.id, key);
  removedKeys.delete(key);
}

function entryById(id: string): [string, User] | undefined {
  const map = cache();
  const key = keyById.get(id);
  const user = key ? map.get(key) : undefined;
  return key && user ? [key, user] : undefined;
}

function tmpPathFor(filePath: string): string {
  tmpSeq += 1;
  return `${filePath}.${process.pid}.${tmpSeq}.tmp`;
}

/** Synchronous save, for account changes whose caller must know it failed. Write-then-rename, so a crash never leaves a truncated file. */
function writeNow(user: User): void {
  const filePath = filePathFor(user.username);
  if (!filePath) throw new Error(`Refusing to save player with invalid username: ${JSON.stringify(user.username)}`);
  ensureDir();
  const tmpPath = tmpPathFor(filePath);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(user, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // best effort
    }
    throw err;
  }
}

/**
 * Saves the player's current in-memory state without blocking the event
 * loop: same write-then-rename as writeNow. Never throws. On failure the
 * change stays in memory and the next save of that player writes it.
 */
async function writeLatest(key: string): Promise<void> {
  const user = cache().get(key);
  if (!user) return;
  const filePath = filePathFor(user.username);
  if (!filePath) {
    writeStats.failed += 1;
    console.error(`[userStore] not saving player with invalid username: ${JSON.stringify(user.username)}`);
    return;
  }
  const tmpPath = tmpPathFor(filePath);
  writeStats.started += 1;
  try {
    // Serialized before the first await, so changes made while the write is in flight go in the next one.
    const data = JSON.stringify(user, null, 2);
    await fs.promises.mkdir(PLAYERS_DIR, { recursive: true });
    await fs.promises.writeFile(tmpPath, data, 'utf-8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    writeStats.failed += 1;
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    console.error(`[userStore] could not save ${user.username}; kept in memory, the next save retries:`, err);
    return;
  }
  // Removed while this write was in flight: the rename may have put the file back.
  if (removedKeys.has(key)) await fs.promises.rm(filePath, { force: true }).catch(() => undefined);
}

/** Queues a background save of one player, coalescing with any save already waiting. */
function scheduleWrite(key: string): Promise<void> {
  const existing = writers.get(key);
  if (existing) {
    return new Promise<void>((resolve) => {
      if (existing.queued) writeStats.coalesced += 1;
      else existing.queued = [];
      existing.queued.push(resolve);
    });
  }
  let markIdle!: () => void;
  const writer: Writer = { queued: null, idle: new Promise<void>((r) => (markIdle = r)) };
  writers.set(key, writer);
  return new Promise<void>((resolve) => {
    void (async () => {
      let waiters: Array<() => void> = [resolve];
      try {
        for (;;) {
          await writeLatest(key);
          for (const done of waiters) done();
          if (!writer.queued) break;
          waiters = writer.queued;
          writer.queued = null;
        }
      } finally {
        writers.delete(key);
        markIdle();
      }
    })();
  });
}

export const userStore = {
  all(): User[] {
    return [...cache().values()].map(copy);
  },
  byUsername(username: string): User | undefined {
    const filePath = filePathFor(username);
    if (!filePath) return undefined;
    const key = keyOf(username);
    let user = cache().get(key);
    if (!user && !removedKeys.has(key)) {
      // A file added while the server runs, e.g. by the seed script.
      const fromDisk = readFile(filePath);
      if (fromDisk && keyOf(fromDisk.username) === key && !keyById.has(fromDisk.id)) {
        remember(fromDisk);
        user = fromDisk;
      }
    }
    return user ? copy(user) : undefined;
  },
  byId(id: string): User | undefined {
    const entry = entryById(id);
    return entry ? copy(entry[1]) : undefined;
  },
  /**
   * Creates or updates an account and saves it before returning, so a
   * failed save reaches the caller. Game history belongs to recordGame: an
   * existing account keeps its stored games and totals, so a password change
   * that read the account before a game ended can't drop that game.
   */
  upsert(user: User): void {
    const next = normalize(copy({ ...user, games: user.games ?? [] }));
    const current = cache().get(keyOf(next.username));
    if (current && current.id === next.id) {
      next.games = current.games;
      next.gamesPlayed = current.gamesPlayed;
      next.gamesWon = current.gamesWon;
    }
    writeNow(next);
    remember(next);
    // A background save started before this one could still rename an older copy over it; queue the newest again behind it.
    const key = keyOf(next.username);
    if (writers.has(key)) void scheduleWrite(key);
  },
  remove(id: string): boolean {
    const entry = entryById(id);
    if (!entry) return false;
    const [key, user] = entry;
    const filePath = filePathFor(user.username);
    if (!filePath) return false;
    fs.rmSync(filePath, { force: true });
    cache().delete(key);
    keyById.delete(id);
    removedKeys.add(key);
    return true;
  },
  /**
   * Adds a finished game to the front of a player's history (capped at
   * GAME_HISTORY_LIMIT) and saves it in the background. Never throws and
   * never blocks on disk: it runs at game end, inside socket handlers and
   * timers that every room shares.
   */
  recordGame(userId: string, record: GameRecord): void {
    const entry = entryById(userId);
    if (!entry) return;
    const [key, user] = entry;
    user.games.unshift(record);
    if (user.games.length > GAME_HISTORY_LIMIT) user.games.length = GAME_HISTORY_LIMIT;
    user.gamesPlayed = (user.gamesPlayed ?? 0) + 1;
    if (record.won) user.gamesWon = (user.gamesWon ?? 0) + 1;
    void scheduleWrite(key);
  },
  /** Resolves once every queued background save has finished (or failed and been logged). */
  async flush(): Promise<void> {
    while (writers.size) await Promise.all([...writers.values()].map((w) => w.idle));
  },
  /** Background save counters, for tests and the load harness. */
  writeStats(): { started: number; coalesced: number; failed: number; inFlight: number } {
    return { ...writeStats, inFlight: writers.size };
  },
};

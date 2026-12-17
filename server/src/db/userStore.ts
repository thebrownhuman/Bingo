import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../dataDir';
import { AvatarChoice, BotLevel, GameRecord, GoogleLink, PublicAvatar, RecentResult, StoredPasskey, User, isAdminTier } from '../types';
import { isValidUsername } from './username';
import { PHOTO_TOKEN, isAvatarColor, isAvatarEmoji, publicAvatar } from '../profile/avatar';
import { applyRecord, applySeries, emptyTotals, normalizeBotRecord, normalizeTotals, refreshBadges } from '../profile/stats';

// One JSON file per player, named after their username, kept outside src/ so
// ts-node-dev's file watcher never sees these writes and restarts the
// process mid-request (that restart race was silently corrupting the old
// single shared users.json file — accounts were vanishing).
// BINGO_PLAYERS_DIR overrides it (tests point it at a temp dir).
const PLAYERS_DIR = process.env.BINGO_PLAYERS_DIR || path.join(DATA_DIR, 'players');

/**
 * Newest games kept in each player's `games` list. Without a cap every game
 * made the file, and the synchronous write of it at game end, bigger forever.
 * 200 is months of evenings for a group of friends, and the file stays small
 * enough (about 40 KB) to write in well under a millisecond. Totals keep
 * counting past the cap (`gamesPlayed`, `gamesWon`).
 */
export const GAME_HISTORY_LIMIT = 200;

/**
 * How far back each player's `recent` results go: the longest leaderboard
 * window (30 days) plus a day of slack. Older ones are dropped when a game
 * is recorded or the file is loaded.
 */
export const RECENT_RESULTS_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
/**
 * Hard cap on `recent`, so the file can't grow without bound: 5000 games in
 * 31 days is over 160 a day, far beyond real play. About 20 bytes each.
 */
export const RECENT_RESULTS_LIMIT = 5000;

/**
 * The players, loaded from disk once and then kept in memory: every read is
 * served from here and every change lands here first. Keyed by lowercase
 * username, the same key as the file name.
 */
let users: Map<string, User> | null = null;
const keyById = new Map<string, string>();
/** Accounts removed while the server runs, so a late write or the disk fallback can't bring them back. */
const removedKeys = new Set<string>();
/**
 * Ids of those accounts. A change that read the account before it was deleted
 * is refused, while a new account under the same name (a new id) is not.
 */
const removedIds = new Set<string>();

/** Why the store refused an account save. Nothing was saved. */
export type SaveRefusal =
  /** The account was deleted, before or during the save. */
  | 'account_gone'
  /** The username belongs to another account (another id). */
  | 'username_taken'
  /** A password change or reset landed after the caller read the account (see `UpsertOptions.expectTokenVersion`). */
  | 'account_changed';

export class AccountSaveRefused extends Error {
  constructor(readonly reason: SaveRefusal, username: string) {
    super(`Refused to save ${username}: ${reason}`);
    this.name = 'AccountSaveRefused';
  }
}

export interface UpsertOptions {
  /**
   * Signs the account out everywhere: tokenVersion goes one past the version
   * stored when the save runs, not the one the caller read, so a change that
   * raced another one still revokes every token issued so far.
   */
  revokeSessions?: boolean;
  /**
   * Saves only if the stored tokenVersion is still this one, i.e. no password
   * change or reset has landed since the caller read the account; otherwise
   * refuses with 'account_changed'.
   */
  expectTokenVersion?: number;
}

/**
 * Per-player save queue. Every save of a player, account change or game end,
 * starts only once the one before it has finished, rename included, so an
 * older snapshot can never land on top of a newer one.
 */
interface Writer {
  /** Settles once every save queued so far has finished. */
  tail: Promise<void>;
  /** A game-end save that has not started yet: later game ends join it instead of queueing their own. */
  queuedSave: Promise<void> | null;
}
const writers = new Map<string, Writer>();
/**
 * Goes up on every change a ranking built from the store could notice: a
 * game recorded, an account saved (display name) or removed. See `version()`.
 */
let storeVersion = 0;
const ignore = (): void => undefined;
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
  // Only an explicit true grants the swap power; anything else is dropped so files stay as they were.
  if (user.godMode !== true) delete user.godMode;
  // Totals are counted before the cap, so a long history trimmed on load keeps its real counts.
  if (typeof user.gamesPlayed !== 'number') user.gamesPlayed = user.games.length;
  if (typeof user.gamesWon !== 'number') user.gamesWon = user.games.filter((g) => g.won).length;
  // Seeded before the cap below, so a long history written before either keeps every recent game.
  user.recent = recentResults(user);
  // Profile totals: rebuilt from the full history on files written before them, also before the cap.
  user.totals = normalizeTotals(user.totals, user.games, user.id);
  user.botRecord = normalizeBotRecord(user.botRecord);
  user.badges = normalizeBadges(user.badges);
  // Badges the history already earns, marked 0: earned before badges were tracked.
  refreshBadges(user, 0);
  const avatar = normalizeAvatar(user.avatar);
  if (avatar) user.avatar = avatar;
  else delete user.avatar;
  if (typeof user.createdAt !== 'number') delete user.createdAt;
  const passkeys = normalizePasskeys(user.passkeys);
  if (passkeys.length) user.passkeys = passkeys;
  else delete user.passkeys;
  const google = normalizeGoogle(user.google);
  if (google) user.google = google;
  else delete user.google;
  if (user.games.length > GAME_HISTORY_LIMIT) user.games = user.games.slice(0, GAME_HISTORY_LIMIT);
  return user;
}

function normalizeBadges(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, at] of Object.entries(raw)) if (typeof at === 'number' && Number.isFinite(at)) out[id] = at;
  return out;
}

/** Most passkeys one account may hold. */
export const MAX_PASSKEYS = 10;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const isB64url = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && BASE64URL.test(v);

/** Stored passkeys with every malformed entry (and any past the cap) dropped. */
function normalizePasskeys(raw: unknown): StoredPasskey[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredPasskey[] = [];
  const seen = new Set<string>();
  for (const p of raw as Partial<StoredPasskey>[]) {
    if (!p || typeof p !== 'object') continue;
    if (!isB64url(p.id, 1400) || !isB64url(p.publicKey, 4000) || seen.has(p.id)) continue;
    if (typeof p.counter !== 'number' || !Number.isSafeInteger(p.counter) || p.counter < 0) continue;
    if (typeof p.name !== 'string' || typeof p.createdAt !== 'number') continue;
    const entry: StoredPasskey = { id: p.id, publicKey: p.publicKey, counter: p.counter, name: p.name, createdAt: p.createdAt };
    if (Array.isArray(p.transports)) entry.transports = p.transports.filter((t): t is string => typeof t === 'string').slice(0, 8);
    if (typeof p.lastUsedAt === 'number') entry.lastUsedAt = p.lastUsedAt;
    if (typeof p.backedUp === 'boolean') entry.backedUp = p.backedUp;
    seen.add(p.id);
    out.push(entry);
    if (out.length >= MAX_PASSKEYS) break;
  }
  return out;
}

function normalizeGoogle(raw: unknown): GoogleLink | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { sub, email, linkedAt } = raw as Partial<GoogleLink>;
  if (typeof sub !== 'string' || !sub || sub.length > 255 || typeof linkedAt !== 'number') return undefined;
  return typeof email === 'string' ? { sub, email, linkedAt } : { sub, linkedAt };
}

/**
 * A stored avatar, or undefined when it holds nothing valid. An emoji and
 * colour off the lists are dropped; a photo uploaded before any emoji was
 * picked is kept on its own, with an empty emoji and colour.
 */
function normalizeAvatar(raw: unknown): AvatarChoice | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { emoji, color, photo } = raw as Partial<AvatarChoice>;
  const hasEmoji = isAvatarEmoji(emoji) && isAvatarColor(color);
  const hasPhoto = typeof photo === 'string' && PHOTO_TOKEN.test(photo);
  if (!hasEmoji && !hasPhoto) return undefined;
  const choice: AvatarChoice = hasEmoji ? { emoji, color } : { emoji: '', color: '' };
  if (hasPhoto) choice.photo = photo;
  return choice;
}

/** A game's end time in epoch ms; a missing or unreadable one counts as now. */
function endedAt(record: GameRecord): number {
  const at = Date.parse(record.playedAt);
  return Number.isFinite(at) ? at : Date.now();
}

/**
 * The account's `recent` results, cleaned up: taken from the kept history
 * when the file has none (written before the field existed), malformed
 * entries dropped, newest first, pruned to the window and the cap.
 */
function recentResults(user: User): RecentResult[] {
  const source: RecentResult[] = Array.isArray(user.recent)
    ? user.recent
        .filter((r): r is RecentResult => Array.isArray(r) && Number.isFinite(r[0]))
        .map(([at, won]) => [at, won ? 1 : 0])
    : user.games.map((g) => [Date.parse(g.playedAt), g.won ? 1 : 0] as RecentResult).filter(([at]) => Number.isFinite(at));
  source.sort((a, b) => b[0] - a[0]);
  return pruneRecent(source);
}

/** Drops results older than the window, then any past the cap. `recent` is newest first, so both go from the end. */
function pruneRecent(recent: RecentResult[]): RecentResult[] {
  const cutoff = Date.now() - RECENT_RESULTS_WINDOW_MS;
  while (recent.length && recent[recent.length - 1][0] < cutoff) recent.pop();
  if (recent.length > RECENT_RESULTS_LIMIT) recent.length = RECENT_RESULTS_LIMIT;
  return recent;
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

/**
 * Write-then-rename, so a crash never leaves a truncated file, and all of it
 * off the event loop: a slow disk here once froze every room for 10 s.
 * Throws on failure, after removing the temp file.
 */
async function writeAtomic(filePath: string, data: string): Promise<void> {
  const tmpPath = tmpPathFor(filePath);
  try {
    await fs.promises.mkdir(PLAYERS_DIR, { recursive: true });
    await fs.promises.writeFile(tmpPath, data, 'utf-8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true }).catch(ignore);
    throw err;
  }
}

/** Runs a save of one player once every save of that player queued before it has finished. */
function enqueue<T>(key: string, save: (writer: Writer) => Promise<T>): Promise<T> {
  let writer = writers.get(key);
  if (!writer) {
    writer = { tail: Promise.resolve(), queuedSave: null };
    writers.set(key, writer);
  }
  const own = writer;
  const result = own.tail.then(() => save(own));
  const tail = result.then(ignore, ignore);
  own.tail = tail;
  void tail.then(() => {
    if (own.tail === tail) writers.delete(key);
  });
  return result;
}

/**
 * Saves the player's in-memory state, game history included. Never throws:
 * on failure the change stays in memory and the next save of that player
 * writes it.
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
  writeStats.started += 1;
  // Serialized before the first await, so changes made while the write is in flight go in the next one.
  const data = JSON.stringify(user, null, 2);
  try {
    await writeAtomic(filePath, data);
  } catch (err) {
    writeStats.failed += 1;
    console.error(`[userStore] could not save ${user.username}; kept in memory, the next save retries:`, err);
    return;
  }
  // Removed while this write was in flight: the rename may have put the file back.
  if (removedKeys.has(key)) await fs.promises.rm(filePath, { force: true }).catch(ignore);
}

/** Queues a game-end save of one player, or joins the one already waiting to start. */
function scheduleWrite(key: string): Promise<void> {
  const waiting = writers.get(key)?.queuedSave;
  if (waiting) {
    writeStats.coalesced += 1;
    return waiting;
  }
  const save = enqueue(key, (writer) => {
    // From here on a game end needs a save of its own: this one may already have serialized.
    writer.queuedSave = null;
    return writeLatest(key);
  });
  // Saves never start in the call that queues them, so this is set before the save above clears it.
  writers.get(key)!.queuedSave = save;
  return save;
}

/** An account save keeps the history the store holds for that account: games and totals belong to recordGame. */
function keepHistory(next: User, current: User | undefined): void {
  if (!current || current.id !== next.id) return;
  next.games = current.games;
  next.gamesPlayed = current.gamesPlayed;
  next.gamesWon = current.gamesWon;
  next.recent = current.recent;
  next.totals = current.totals;
  next.botRecord = current.botRecord;
  next.badges = current.badges;
  // The avatar belongs to setAvatar, and the creation time never changes.
  if (current.avatar) next.avatar = current.avatar;
  else delete next.avatar;
  if (current.createdAt !== undefined) next.createdAt = current.createdAt;
  // Passkeys and the Google link belong to updateSignIn, so a password change
  // or admin edit that read the account earlier can't drop or bring one back.
  if (current.passkeys) next.passkeys = current.passkeys;
  else delete next.passkeys;
  if (current.google) next.google = current.google;
  else delete next.google;
}

/** Throws if `next` may not replace `current`, the account stored under its username right now. */
function checkSave(next: User, current: User | undefined, options: UpsertOptions): void {
  if (removedIds.has(next.id)) throw new AccountSaveRefused('account_gone', next.username);
  if (current && current.id !== next.id) throw new AccountSaveRefused('username_taken', next.username);
  if (options.expectTokenVersion !== undefined) {
    if (!current) throw new AccountSaveRefused('account_gone', next.username);
    if (current.tokenVersion !== options.expectTokenVersion) throw new AccountSaveRefused('account_changed', next.username);
  }
}

/** tokenVersion never goes down, so a save from a stale copy can't make revoked tokens valid again. */
function settleTokenVersion(next: User, current: User | undefined, options: UpsertOptions): void {
  const stored = current?.tokenVersion ?? 0;
  next.tokenVersion = Math.max(next.tokenVersion, options.revokeSessions ? stored + 1 : stored);
}

/** What a ranking needs of one account. Built per player, so nothing is cloned wholesale. */
export interface HistorySummary {
  userId: string;
  displayName: string;
  /** Every finished game, even those the history cap dropped. */
  gamesPlayed: number;
  /** Games won, counted the same way. */
  gamesWon: number;
  /** The kept history (capped at GAME_HISTORY_LIMIT), newest first: when each game ended and whether this player won it. */
  results: { at: number; won: boolean; /** Seats at the table, this player included (an older record: its opponents plus one). */ seats: number }[];
  /** Every game of the last RECENT_RESULTS_WINDOW_MS (up to RECENT_RESULTS_LIMIT), newest first, the same shape: what week and month boards count. */
  recent: { at: number; won: boolean }[];
  /** The account's avatar, or null for the default look. */
  avatar: PublicAvatar | null;
}

export const userStore = {
  /** Changes whenever a game is recorded or an account is saved or removed: a cheap way to tell a derived cache is stale. */
  version(): number {
    return storeVersion;
  },
  /**
   * Walks every account, one compact summary at a time, so a caller can stop
   * and give the event loop back between accounts instead of paying for a
   * copy of every history up front.
   */
  *summaries(): Generator<HistorySummary> {
    for (const user of cache().values()) {
      yield {
        userId: user.id,
        displayName: user.displayName,
        gamesPlayed: user.gamesPlayed ?? user.games.length,
        gamesWon: user.gamesWon ?? user.games.filter((g) => g.won).length,
        results: user.games.map((g) => ({ at: Date.parse(g.playedAt), won: g.won, seats: g.seats ?? (g.opponents?.length ?? 0) + 1 })),
        recent: (user.recent ?? []).map(([at, won]) => ({ at, won: won === 1 })),
        avatar: publicAvatar(user.id, user.avatar),
      };
    }
  },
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
   * Whether this account holds the in-game swap power: admin tier, or granted
   * by an admin. Read from the stored account on every call without copying
   * it, so it is cheap enough for every state broadcast and a revoke counts
   * straight away. Guests, bots and unknown ids have no account: false.
   */
  hasGodMode(id: string): boolean {
    const entry = entryById(id);
    if (!entry) return false;
    const user = entry[1];
    return isAdminTier(user.role) || user.godMode === true;
  },
  /**
   * Creates or updates an account and resolves with it, as saved, once it is
   * on disk. The save waits for any save of this player already in flight, so
   * no older copy can be renamed over it afterwards. Reads keep returning the
   * old account until it lands; a failed save rejects and leaves memory as it
   * was.
   *
   * Callers usually read the account, await a password hash, then save, so
   * the checks run when the save does, against what is stored then. It
   * rejects with AccountSaveRefused, saving nothing, when the account was
   * deleted in the meantime (even during the write: the delete wins), when
   * the username now belongs to another account, or when
   * `options.expectTokenVersion` no longer matches.
   *
   * Game history belongs to recordGame: an existing account keeps its stored
   * games and totals, so a password change that read the account before a
   * game ended can't drop that game. tokenVersion never goes down; see
   * UpsertOptions for signing the account out.
   */
  async upsert(user: User, options: UpsertOptions = {}): Promise<User> {
    const filePath = filePathFor(user.username);
    if (!filePath) throw new Error(`Refusing to save player with invalid username: ${JSON.stringify(user.username)}`);
    const key = keyOf(user.username);
    const next = normalize(copy({ ...user, games: user.games ?? [] }));
    return enqueue(key, async () => {
      const current = cache().get(key);
      checkSave(next, current, options);
      settleTokenVersion(next, current, options);
      keepHistory(next, current);
      // A new account (no stored one under this name) remembers when it was made.
      if (!current && next.createdAt === undefined) next.createdAt = Date.now();
      await writeAtomic(filePath, JSON.stringify(next, null, 2));
      if (removedIds.has(next.id)) {
        // Deleted while the write was in flight: the rename may have put the file back.
        await fs.promises.rm(filePath, { force: true }).catch(ignore);
        throw new AccountSaveRefused('account_gone', next.username);
      }
      // Games that ended during the write stay in memory; the save they queued runs next and writes them.
      keepHistory(next, cache().get(key));
      remember(next);
      storeVersion += 1;
      return copy(next);
    });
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
    removedIds.add(id);
    storeVersion += 1;
    return true;
  },
  /**
   * Adds a finished game to the front of a player's history (capped at
   * GAME_HISTORY_LIMIT) and of their recent results (pruned to
   * RECENT_RESULTS_WINDOW_MS and RECENT_RESULTS_LIMIT), and saves it in the
   * background. Never throws and
   * never blocks on disk: it runs at game end, inside socket handlers and
   * timers that every room shares.
   */
  recordGame(userId: string, record: GameRecord): string[] {
    const entry = entryById(userId);
    if (!entry) return [];
    const [key, user] = entry;
    user.games.unshift(record);
    if (user.games.length > GAME_HISTORY_LIMIT) user.games.length = GAME_HISTORY_LIMIT;
    const recent = user.recent ?? [];
    recent.unshift([endedAt(record), record.won ? 1 : 0]);
    user.recent = pruneRecent(recent);
    user.gamesPlayed = (user.gamesPlayed ?? 0) + 1;
    if (record.won) user.gamesWon = (user.gamesWon ?? 0) + 1;
    user.totals ??= emptyTotals();
    applyRecord(user.totals, record, user.id);
    const fresh = refreshBadges(user, endedAt(record));
    storeVersion += 1;
    void scheduleWrite(key);
    return fresh;
  },
  /**
   * A practice game against bots: counted per bot level faced, apart from
   * the history, totals and leaderboard (practice games record nothing
   * there). Returns badges it newly earns. Saves in the background.
   */
  recordPractice(userId: string, levels: readonly BotLevel[], won: boolean, at: number = Date.now()): string[] {
    const entry = entryById(userId);
    if (!entry || levels.length === 0) return [];
    const [key, user] = entry;
    const record = (user.botRecord ??= {});
    for (const level of new Set(levels)) {
      const [games, wins] = record[level] ?? [0, 0];
      record[level] = [games + 1, wins + (won ? 1 : 0)];
    }
    const fresh = refreshBadges(user, at);
    void scheduleWrite(key);
    return fresh;
  },
  /**
   * A won series this account played (see profile/series.ts): its series
   * wins and series head-to-head with the other accounts at the table.
   * Returns badges it newly earns. Saves in the background.
   */
  recordSeries(userId: string, opponentIds: readonly string[], championIds: readonly string[], at: number = Date.now()): string[] {
    const entry = entryById(userId);
    if (!entry) return [];
    const [key, user] = entry;
    user.totals ??= emptyTotals();
    applySeries(user.totals, user.id, opponentIds, championIds);
    const fresh = refreshBadges(user, at);
    storeVersion += 1;
    void scheduleWrite(key);
    return fresh;
  },
  /**
   * Gives the account a badge that is not derived from its totals (a season
   * podium, see seasons/). `at` is when it was earned. Returns true when it is
   * new; false when the account already holds it or doesn't exist, so a second
   * award is a no-op. Saves in the background.
   */
  grantBadge(userId: string, badgeId: string, at: number): boolean {
    const entry = entryById(userId);
    if (!entry) return false;
    const [key, user] = entry;
    user.badges ??= {};
    if (badgeId in user.badges) return false;
    user.badges[badgeId] = at;
    void scheduleWrite(key);
    return true;
  },
  /**
   * Sets (or, with null, clears) the account's avatar in memory and saves it
   * in the background. Resolves to the stored choice, or undefined when the
   * account doesn't exist. The caller validates the choice.
   */
  setAvatar(userId: string, choice: AvatarChoice | null): AvatarChoice | null | undefined {
    const entry = entryById(userId);
    if (!entry) return undefined;
    const [key, user] = entry;
    if (choice) user.avatar = { ...choice };
    else delete user.avatar;
    storeVersion += 1;
    void scheduleWrite(key);
    return choice ? { ...choice } : null;
  },
  /** The account holding the passkey with this credential ID, if any. */
  byPasskeyId(credentialId: string): User | undefined {
    for (const user of cache().values()) {
      if (user.passkeys?.some((p) => p.id === credentialId)) return copy(user);
    }
    return undefined;
  },
  /** The account linked to this Google `sub`, if any. */
  byGoogleSub(sub: string): User | undefined {
    for (const user of cache().values()) {
      if (user.google?.sub === sub) return copy(user);
    }
    return undefined;
  },
  /**
   * Changes the account's passkeys or Google link in place and saves. `change`
   * runs synchronously on the stored account (no await in between, so its
   * checks see the latest state) and returns a value, or throws to change
   * nothing. Resolves with that value once the save has run, or undefined
   * when the account no longer exists. A failed write stays in memory and the
   * next save of the account retries it (logged).
   */
  async updateSignIn<T>(userId: string, change: (methods: { passkeys: StoredPasskey[]; google: GoogleLink | undefined }) => T): Promise<T | undefined> {
    const entry = entryById(userId);
    if (!entry) return undefined;
    const [key, user] = entry;
    const methods = { passkeys: structuredClone(user.passkeys ?? []), google: user.google ? { ...user.google } : undefined };
    const result = change(methods);
    const passkeys = normalizePasskeys(methods.passkeys);
    if (passkeys.length) user.passkeys = passkeys;
    else delete user.passkeys;
    const google = normalizeGoogle(methods.google);
    if (google) user.google = google;
    else delete user.google;
    await enqueue(key, () => writeLatest(key));
    return result;
  },
  /** The account's public avatar, without copying the account: cheap enough for every state broadcast. */
  avatarOf(userId: string): PublicAvatar | null {
    const entry = entryById(userId);
    return entry ? publicAvatar(entry[1].id, entry[1].avatar) : null;
  },
  /** Resolves once every queued save has finished (or failed). */
  async flush(): Promise<void> {
    while (writers.size) await Promise.all([...writers.values()].map((w) => w.tail));
  },
  /** Background save counters, for tests and the load harness. */
  writeStats(): { started: number; coalesced: number; failed: number; inFlight: number } {
    return { ...writeStats, inFlight: writers.size };
  },
};

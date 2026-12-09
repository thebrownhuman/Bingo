import fs from 'fs';
import path from 'path';
import { User } from '../types';
import { isValidUsername } from './username';

// One JSON file per player, named after their username, kept outside src/ so
// ts-node-dev's file watcher never sees these writes and restarts the
// process mid-request (that restart race was silently corrupting the old
// single shared users.json file — accounts were vanishing).
// BINGO_PLAYERS_DIR overrides it (tests point it at a temp dir).
const PLAYERS_DIR = process.env.BINGO_PLAYERS_DIR || path.join(__dirname, '..', '..', 'data', 'players');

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

function readFile(filePath: string): User | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  let user: User;
  try {
    user = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as User;
  } catch {
    console.error(`Skipping unreadable player file: ${path.basename(filePath)}`);
    return undefined;
  }
  if (!user || typeof user !== 'object') return undefined;
  if (!user.games) user.games = [];
  if (typeof user.tokenVersion !== 'number') user.tokenVersion = 0;
  // Anything but an explicit true (missing on older files) means no forced change.
  user.mustChangePassword = user.mustChangePassword === true;
  return user;
}

function writeFile(user: User): void {
  const filePath = filePathFor(user.username);
  if (!filePath) throw new Error(`Refusing to save player with invalid username: ${JSON.stringify(user.username)}`);
  ensureDir();
  // Write-then-rename so a crash or full disk mid-write never leaves a
  // truncated player file behind: rename is atomic on the same filesystem.
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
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

export const userStore = {
  all(): User[] {
    ensureDir();
    return fs
      .readdirSync(PLAYERS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => readFile(path.join(PLAYERS_DIR, f)))
      .filter((u): u is User => Boolean(u));
  },
  byUsername(username: string): User | undefined {
    const filePath = filePathFor(username);
    return filePath ? readFile(filePath) : undefined;
  },
  byId(id: string): User | undefined {
    return this.all().find((u) => u.id === id);
  },
  upsert(user: User): void {
    writeFile({ ...user, games: user.games ?? [] });
  },
  remove(id: string): boolean {
    const user = this.byId(id);
    if (!user) return false;
    const filePath = filePathFor(user.username);
    if (!filePath) return false;
    fs.unlinkSync(filePath);
    return true;
  },
  /** Appends a finished-game record to a player's permanent file. */
  recordGame(userId: string, record: User['games'][number]): void {
    const user = this.byId(userId);
    if (!user) return;
    user.games = [record, ...(user.games ?? [])];
    writeFile(user);
  },
};

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../dataDir';

/**
 * Web Push subscriptions, one JSON file per account under `data/push/`
 * (next to `data/players/`, so the volume backup and restore carry them).
 * Loaded once, then served from memory; every change is written in the
 * background, write-then-rename, one write at a time per account.
 * BINGO_PUSH_DIR overrides the folder (tests point it at a temp dir).
 */

/** Devices kept per account; subscribing one more drops the oldest. */
export const MAX_DEVICES_PER_USER = 5;

export interface StoredSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** When the push service says the subscription expires (epoch ms), if it says. */
  expirationTime: number | null;
  /** Epoch ms of the (last) subscribe from that device. */
  createdAt: number;
}

interface Writer {
  tail: Promise<void>;
}

const pushDir = (): string => process.env.BINGO_PUSH_DIR || path.join(DATA_DIR, 'push');
/** Account ids are UUIDs (tests use other simple ids); anything else never reaches the disk. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

let subs: Map<string, StoredSubscription[]> | null = null;
const writers = new Map<string, Writer>();
const ignore = (): void => undefined;
let tmpSeq = 0;

function filePathFor(userId: string): string | null {
  if (!SAFE_ID.test(userId)) return null;
  return path.join(pushDir(), `${userId}.json`);
}

function isStored(value: unknown): value is StoredSubscription {
  const s = value as StoredSubscription;
  return (
    !!s &&
    typeof s.endpoint === 'string' &&
    !!s.keys &&
    typeof s.keys.p256dh === 'string' &&
    typeof s.keys.auth === 'string'
  );
}

function cache(): Map<string, StoredSubscription[]> {
  if (subs) return subs;
  subs = new Map();
  const dir = pushDir();
  if (!fs.existsSync(dir)) return subs;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const userId = name.slice(0, -'.json'.length);
    if (!SAFE_ID.test(userId)) continue;
    try {
      const list = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as unknown;
      if (!Array.isArray(list)) continue;
      const valid = list.filter(isStored).slice(-MAX_DEVICES_PER_USER);
      if (valid.length) subs.set(userId, valid);
    } catch {
      console.error(`[push] skipping unreadable subscription file: ${name}`);
    }
  }
  return subs;
}

/** Writes the account's current list (or removes its file when empty). Never throws. */
async function writeLatest(userId: string): Promise<void> {
  const filePath = filePathFor(userId);
  if (!filePath) return;
  const list = cache().get(userId);
  try {
    if (!list || list.length === 0) {
      await fs.promises.rm(filePath, { force: true });
      return;
    }
    await fs.promises.mkdir(pushDir(), { recursive: true });
    tmpSeq += 1;
    const tmpPath = `${filePath}.${process.pid}.${tmpSeq}.tmp`;
    try {
      await fs.promises.writeFile(tmpPath, JSON.stringify(list, null, 2), 'utf-8');
      await fs.promises.rename(tmpPath, filePath);
    } catch (err) {
      await fs.promises.rm(tmpPath, { force: true }).catch(ignore);
      throw err;
    }
  } catch (err) {
    console.error(`[push] could not save subscriptions of ${userId}; kept in memory:`, err);
  }
}

/** Queues a save of one account after any save of it already queued. */
function save(userId: string): Promise<void> {
  let writer = writers.get(userId);
  if (!writer) {
    writer = { tail: Promise.resolve() };
    writers.set(userId, writer);
  }
  const own = writer;
  const tail = own.tail.then(() => writeLatest(userId));
  own.tail = tail;
  void tail.then(() => {
    if (own.tail === tail) writers.delete(userId);
  });
  return tail;
}

export const pushStore = {
  /** Copies of the account's subscriptions, oldest first. */
  list(userId: string): StoredSubscription[] {
    return (cache().get(userId) ?? []).map((s) => structuredClone(s));
  },
  /**
   * Adds (or refreshes) one device. The same endpoint under another account
   * moves here: one browser, one account to alert. Past
   * MAX_DEVICES_PER_USER the oldest device is dropped.
   */
  async add(userId: string, sub: Omit<StoredSubscription, 'createdAt'>): Promise<void> {
    if (!filePathFor(userId)) throw new Error('Invalid user id for push subscription.');
    const map = cache();
    const saves: Promise<void>[] = [];
    for (const [otherId, list] of map) {
      if (otherId === userId) continue;
      const kept = list.filter((s) => s.endpoint !== sub.endpoint);
      if (kept.length !== list.length) {
        if (kept.length) map.set(otherId, kept);
        else map.delete(otherId);
        saves.push(save(otherId));
      }
    }
    const list = (map.get(userId) ?? []).filter((s) => s.endpoint !== sub.endpoint);
    list.push({ endpoint: sub.endpoint, keys: { ...sub.keys }, expirationTime: sub.expirationTime, createdAt: Date.now() });
    while (list.length > MAX_DEVICES_PER_USER) list.shift();
    map.set(userId, list);
    saves.push(save(userId));
    await Promise.all(saves);
  },
  /** Removes one device. Resolves true if the account had it. */
  async remove(userId: string, endpoint: string): Promise<boolean> {
    const map = cache();
    const list = map.get(userId);
    if (!list) return false;
    const kept = list.filter((s) => s.endpoint !== endpoint);
    if (kept.length === list.length) return false;
    if (kept.length) map.set(userId, kept);
    else map.delete(userId);
    await save(userId);
    return true;
  },
  /** Forgets every device of the account (account deleted, sessions revoked). */
  async removeAll(userId: string): Promise<void> {
    const map = cache();
    if (!map.has(userId)) return;
    map.delete(userId);
    await save(userId);
  },
  /** Resolves once every queued save has finished. */
  async flush(): Promise<void> {
    while (writers.size) await Promise.all([...writers.values()].map((w) => w.tail));
  },
  /** Tests: forget the in-memory copy so the next call reloads from disk. */
  resetForTests(): void {
    subs = null;
  },
};

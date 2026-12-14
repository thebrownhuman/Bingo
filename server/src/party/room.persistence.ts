import { promises as fsp } from 'fs';
import path from 'path';
import { DATA_DIR } from '../dataDir';
import { PartyState } from '../types';
import { isRoomCode } from './party.store';
import { parseRoomSnapshot, ROOM_SNAPSHOT_VERSION, snapshotBody } from './room.snapshot';

/** How often changed rooms are written. Every change in that window lands in one write per room. */
export const ROOM_FLUSH_INTERVAL_MS = 1_000;
/**
 * A snapshot older than this is not restored (and its file is deleted).
 * Covers any realistic outage players would still wait out (a redeploy, a
 * NUC reboot, a broken deploy that needs a fix and a rebuild) with plenty of
 * room, while a file left behind by a server that was off for an evening is
 * nobody's party any more. A restored game nobody comes back to is closed by
 * the usual 5-minute abandon rule anyway, so this is only the outer bound.
 */
export const ROOM_SNAPSHOT_MAX_AGE_MS = 2 * 60 * 60_000;
/**
 * A room nothing has changed in (a lobby where people sit and chat) is
 * rewritten this often anyway while someone is connected, so its `savedAt`
 * keeps up and a crash doesn't make it look idle for longer than it was.
 */
export const ROOM_KEEPALIVE_REWRITE_MS = 10 * 60_000;

/** Where room snapshots go: BINGO_ROOMS_DIR, or `data/rooms` next to `data/players` (the `bingo-data` volume in Docker). */
export function roomsDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.BINGO_ROOMS_DIR || path.join(DATA_DIR, 'rooms');
}

export interface RoomPersistenceOptions {
  dir: string;
  /** The live rooms; read on every flush. */
  rooms: () => PartyState[];
  flushIntervalMs?: number;
  maxAgeMs?: number;
  keepaliveRewriteMs?: number;
  log?: Pick<Console, 'log' | 'error' | 'warn'>;
  now?: () => number;
}

export interface LoadedRoom {
  party: PartyState;
  savedAt: number;
}

export interface LoadReport {
  rooms: LoadedRoom[];
  expired: string[];
  invalid: string[];
}

interface Written {
  json: string;
  savedAt: number;
}

/**
 * Snapshots every live room to `<dir>/<CODE>.json` so parties survive a
 * restart.
 *
 * Writes are coalesced: a flush runs every `flushIntervalMs` and writes only
 * rooms whose game state changed since their last write, so a busy room costs
 * at most one write per interval however many events it handles. Flushes run
 * one at a time on a single queue, and each file is written to a temp file
 * and renamed over the old one, so a crash never leaves a half-written file
 * and an older snapshot can never land on top of a newer one. A room that is
 * gone from memory (closed, emptied) has its file deleted on the next flush.
 * All file IO is async.
 */
export class RoomPersistence {
  private readonly dir: string;
  private readonly flushIntervalMs: number;
  private readonly maxAgeMs: number;
  private readonly keepaliveRewriteMs: number;
  private readonly log: Pick<Console, 'log' | 'error' | 'warn'>;
  private readonly now: () => number;
  /** What is on disk per room code, as far as this process knows. */
  private readonly written = new Map<string, Written>();
  /** Room codes whose last write failed, so a full disk logs once per room rather than every second. */
  private readonly failing = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;
  private tmpSeq = 0;

  constructor(private readonly options: RoomPersistenceOptions) {
    this.dir = options.dir;
    this.flushIntervalMs = options.flushIntervalMs ?? ROOM_FLUSH_INTERVAL_MS;
    this.maxAgeMs = options.maxAgeMs ?? ROOM_SNAPSHOT_MAX_AGE_MS;
    this.keepaliveRewriteMs = options.keepaliveRewriteMs ?? ROOM_KEEPALIVE_REWRITE_MS;
    this.log = options.log ?? console;
    this.now = options.now ?? Date.now;
  }

  /**
   * Reads every snapshot in the directory. Valid, recent ones are returned
   * newest first; expired ones are deleted; unreadable or invalid ones are
   * logged and renamed to `*.bad` so they are kept for a look but never
   * loaded again. Leftover temp files from a crash mid-write are removed.
   */
  async load(): Promise<LoadReport> {
    const report: LoadReport = { rooms: [], expired: [], invalid: [] };
    await fsp.mkdir(this.dir, { recursive: true });
    const names = await fsp.readdir(this.dir);
    const now = this.now();
    for (const name of names) {
      const file = path.join(this.dir, name);
      if (name.endsWith('.tmp')) {
        await fsp.rm(file, { force: true }).catch(() => undefined);
        continue;
      }
      if (!name.endsWith('.json')) continue;
      const code = name.slice(0, -'.json'.length);
      if (!isRoomCode(code)) {
        await this.setAside(file, name, 'not a room code');
        report.invalid.push(name);
        continue;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(await fsp.readFile(file, 'utf-8'));
      } catch (err) {
        await this.setAside(file, name, `unreadable (${err instanceof Error ? err.message : String(err)})`);
        report.invalid.push(name);
        continue;
      }
      const parsed = parseRoomSnapshot(raw, code, now);
      if (!parsed.ok) {
        await this.setAside(file, name, parsed.error);
        report.invalid.push(name);
        continue;
      }
      if (now - parsed.savedAt > this.maxAgeMs) {
        this.log.log(`[rooms] dropping ${name}: idle since ${new Date(parsed.savedAt).toISOString()}`);
        await fsp.rm(file, { force: true }).catch(() => undefined);
        report.expired.push(code);
        continue;
      }
      report.rooms.push({ party: parsed.party, savedAt: parsed.savedAt });
    }
    report.rooms.sort((a, b) => b.savedAt - a.savedAt);
    return report;
  }

  /**
   * Records that this room's file holds its current state, so the first
   * flush after a restore doesn't rewrite every room for nothing. Call for
   * each room put back from `load`, and `forget` the ones that were not.
   */
  adopt(party: PartyState, savedAt: number): void {
    this.written.set(party.roomCode, { json: JSON.stringify(snapshotBody(party)), savedAt });
  }

  /** Deletes a loaded file that was not restored after all. */
  async discard(roomCode: string): Promise<void> {
    this.written.delete(roomCode);
    await fsp.rm(this.fileFor(roomCode), { force: true }).catch(() => undefined);
  }

  /** Starts the periodic flush. */
  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => void this.flush(), this.flushIntervalMs);
    this.timer.unref?.();
  }

  /**
   * Queues one flush and resolves when it (and any before it) is done.
   * `force` rewrites every room, so the final snapshot at shutdown carries a
   * fresh `savedAt`. Never rejects.
   */
  flush(force = false): Promise<void> {
    const run = this.queue.then(() => this.flushOnce(force));
    this.queue = run.catch(() => undefined);
    return this.queue;
  }

  /** Final snapshot of every room, then no more writes. Safe to call twice. */
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.stopped) return this.queue;
    await this.flush(true);
    this.stopped = true;
  }

  private fileFor(roomCode: string): string {
    return path.join(this.dir, `${roomCode}.json`);
  }

  private async flushOnce(force: boolean): Promise<void> {
    if (this.stopped) return;
    const now = this.now();
    const live = new Map<string, PartyState>();
    for (const party of this.options.rooms()) live.set(party.roomCode, party);

    for (const [code, party] of live) {
      // Codes come from our own generator; the check keeps any odd value out of a file path.
      if (!isRoomCode(code)) continue;
      const json = JSON.stringify(snapshotBody(party));
      const previous = this.written.get(code);
      const unchanged = previous?.json === json;
      const keepalive =
        !!previous && now - previous.savedAt >= this.keepaliveRewriteMs && [...party.players.values()].some((p) => p.connected);
      if (unchanged && !force && !keepalive) continue;
      await this.write(code, json, now);
    }

    for (const code of [...this.written.keys()]) {
      if (live.has(code)) continue;
      try {
        await fsp.rm(this.fileFor(code), { force: true });
        this.written.delete(code);
      } catch (err) {
        this.log.error(`[rooms] could not delete snapshot ${code}:`, err);
      }
    }
  }

  private async write(code: string, json: string, savedAt: number): Promise<void> {
    const file = this.fileFor(code);
    const tmp = `${file}.${process.pid}.${++this.tmpSeq}.tmp`;
    // The body is already serialised; splice it in rather than stringify the room twice.
    const content = `{"version":${ROOM_SNAPSHOT_VERSION},"savedAt":${savedAt},"room":${json}}`;
    try {
      await fsp.mkdir(this.dir, { recursive: true });
      await fsp.writeFile(tmp, content, 'utf-8');
      await fsp.rename(tmp, file);
      this.written.set(code, { json, savedAt });
      if (this.failing.delete(code)) this.log.log(`[rooms] snapshot ${code} is being saved again`);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      if (!this.failing.has(code)) this.log.error(`[rooms] could not save snapshot ${code}:`, err);
      this.failing.add(code);
    }
  }

  private async setAside(file: string, name: string, reason: string): Promise<void> {
    this.log.warn(`[rooms] skipping ${name}: ${reason}`);
    try {
      await fsp.rename(file, `${file}.bad`);
    } catch (err) {
      this.log.error(`[rooms] could not set ${name} aside:`, err);
    }
  }
}

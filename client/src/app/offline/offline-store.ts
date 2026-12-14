import {
  BotLevel,
  parseRoomSnapshot,
  PartyState,
  ROOM_SNAPSHOT_VERSION,
  RoomSnapshotFile,
  snapshotBody,
} from '@bingo/shared';

/**
 * What an offline game keeps in this browser's localStorage (docs/offline-play.md §2.5):
 * your local seat id and name, the room in play (so a reload or the OS
 * killing the tab mid-game loses nothing), and the last 50 finished games.
 * Nothing here is ever sent anywhere.
 */
export const OFFLINE_PLAYER_KEY = 'bingo.offline.player.v1';
export const OFFLINE_ROOM_KEY = 'bingo.offline.room.v1';
export const OFFLINE_HISTORY_KEY = 'bingo.offline.history.v1';
export const OFFLINE_HISTORY_MAX = 50;
/** Seat ids of offline players: never an account id, never a guest pass. */
export const LOCAL_ID_PREFIX = 'local-';

export interface OfflinePlayer {
  id: string;
  /** The name last typed on the offline page; null until then. */
  name: string | null;
}

/** One finished offline game, as the "Offline games" list shows it. */
export interface OfflineGameRecord {
  offline: true;
  roomCode: string;
  finishedAt: number;
  /** Your seat in that game. */
  you: string;
  players: { userId: string; displayName: string; bot: BotLevel | null }[];
  winnerUserIds: string[];
  /** Numbers called before the game ended. */
  calls: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function read(store: Store, key: string): unknown {
  try {
    const raw = store.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

/** False when the browser refuses (private mode, quota): the game goes on, it just isn't kept. */
function write(store: Store, key: string, value: unknown): boolean {
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Your offline seat id (made once, then kept) and the name you last played under. */
export function loadOfflinePlayer(store: Store, newId: () => string = () => globalThis.crypto.randomUUID()): OfflinePlayer {
  const saved = read(store, OFFLINE_PLAYER_KEY);
  if (isObject(saved) && typeof saved['id'] === 'string' && saved['id'].startsWith(LOCAL_ID_PREFIX)) {
    return { id: saved['id'], name: typeof saved['name'] === 'string' ? saved['name'] : null };
  }
  const player: OfflinePlayer = { id: `${LOCAL_ID_PREFIX}${newId()}`, name: null };
  write(store, OFFLINE_PLAYER_KEY, player);
  return player;
}

export function saveOfflineName(store: Store, name: string): void {
  const player = loadOfflinePlayer(store);
  write(store, OFFLINE_PLAYER_KEY, { ...player, name });
}

export function saveRoom(store: Store, party: PartyState, now: number = Date.now()): boolean {
  const file: RoomSnapshotFile = { version: ROOM_SNAPSHOT_VERSION, savedAt: now, room: snapshotBody(party) };
  return write(store, OFFLINE_ROOM_KEY, file);
}

/**
 * The saved room, rebuilt and checked by the same parser the server uses
 * after a restart. A bad or foreign file is dropped rather than half-loaded.
 */
export function loadRoom(store: Store, now: number = Date.now()): PartyState | null {
  const raw = read(store, OFFLINE_ROOM_KEY);
  if (raw === null) return null;
  const parsed = parseRoomSnapshot(raw, undefined, now);
  if (parsed.ok) return parsed.party;
  clearRoom(store);
  return null;
}

export function clearRoom(store: Store): void {
  try {
    store.removeItem(OFFLINE_ROOM_KEY);
  } catch {
    // Nothing kept, nothing to clear.
  }
}

function isRecord(v: unknown): v is OfflineGameRecord {
  return (
    isObject(v) &&
    v['offline'] === true &&
    typeof v['roomCode'] === 'string' &&
    typeof v['finishedAt'] === 'number' &&
    typeof v['you'] === 'string' &&
    Array.isArray(v['players']) &&
    Array.isArray(v['winnerUserIds']) &&
    typeof v['calls'] === 'number'
  );
}

/** Finished offline games, newest first. */
export function loadHistory(store: Store): OfflineGameRecord[] {
  const raw = read(store, OFFLINE_HISTORY_KEY);
  return Array.isArray(raw) ? raw.filter(isRecord) : [];
}

/** The entry for a finished party, from `you`'s seat. */
export function recordOf(party: PartyState, you: string): OfflineGameRecord | null {
  if (party.status !== 'finished' || party.finishedAt === null) return null;
  return {
    offline: true,
    roomCode: party.roomCode,
    finishedAt: party.finishedAt,
    you,
    players: [...party.players.values()].map((p) => ({ userId: p.userId, displayName: p.displayName, bot: p.bot?.level ?? null })),
    winnerUserIds: [...party.winnerUserIds],
    calls: party.calledNumbers.length,
  };
}

/**
 * Adds a finished game to the top of the list (once: the same room and end
 * time is the same game), keeping the newest 50.
 */
export function appendHistory(store: Store, record: OfflineGameRecord): boolean {
  const list = loadHistory(store);
  if (list.some((r) => r.roomCode === record.roomCode && r.finishedAt === record.finishedAt)) return false;
  return write(store, OFFLINE_HISTORY_KEY, [record, ...list].slice(0, OFFLINE_HISTORY_MAX));
}

import { PartyState } from '../types';
import { defaultRoomSettings } from './room.settings';

const parties = new Map<string, PartyState>();

/**
 * How long a room a host closed is remembered: its old invite link and any
 * client still holding the code hear "This party was closed.", and the code
 * isn't handed to a new room in that time. Kept in process memory only, on
 * purpose: a server restart forgets every record, and the code then just
 * answers "room not found". So: for 2 hours, or until the server restarts.
 */
export const CLOSED_ROOM_MEMORY_MS = 2 * 60 * 60_000;
/** At most this many closed rooms are remembered; the oldest is forgotten first. */
export const MAX_CLOSED_ROOMS = 1_000;

/** Who closed a room, and when. */
export interface ClosedRoom {
  byUserId: string;
  byName: string;
  at: number;
}

/** key: room code. Insertion order is closing order, oldest first. */
const closedRooms = new Map<string, ClosedRoom>();

function closedRoom(code: string, now: number): ClosedRoom | undefined {
  const closed = closedRooms.get(code);
  if (closed && now - closed.at > CLOSED_ROOM_MEMORY_MS) {
    closedRooms.delete(code);
    return undefined;
  }
  return closed;
}

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no O/0/I/1, avoids visual confusion
const ROOM_CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

/** A well-formed room code (upper case). Also safe to use as a file name. */
export function isRoomCode(value: unknown): value is string {
  return typeof value === 'string' && ROOM_CODE_PATTERN.test(value);
}

/**
 * A uniform random index below `n` (at most 256) from the platform's CSPRNG
 * (Web Crypto, in browsers and in Node). A byte at or past the last whole
 * multiple of `n` is drawn again, so no index is favoured.
 */
function randomIndex(n: number): number {
  const limit = 256 - (256 % n);
  const byte = new Uint8Array(1);
  do globalThis.crypto.getRandomValues(byte);
  while (byte[0] >= limit);
  return byte[0] % n;
}

function generateRoomCode(): string {
  let code: string;
  do {
    code = Array.from({ length: 4 }, () => ROOM_CODE_CHARS[randomIndex(ROOM_CODE_CHARS.length)]).join('');
  } while (parties.has(code) || closedRoom(code, Date.now()));
  return code;
}

export const partyStore = {
  create(adminUserId: string, maxPlayers: number): PartyState {
    const party: PartyState = {
      roomCode: generateRoomCode(),
      adminUserId,
      hostLeft: false,
      kickedGuests: { guestIds: new Set(), deviceKeys: new Set() },
      lastHumanActivityAt: Date.now(),
      status: 'setup',
      maxPlayers,
      settings: defaultRoomSettings(),
      players: new Map(),
      turnOrder: [],
      currentTurnIndex: 0,
      calledNumbers: [],
      calls: [],
      winnerUserIds: [],
      createdAt: Date.now(),
      finishedAt: null,
    };
    parties.set(party.roomCode, party);
    return party;
  },
  /** Room codes come straight from socket payloads, so anything that isn't a string simply isn't a room. */
  get(roomCode: unknown): PartyState | undefined {
    if (typeof roomCode !== 'string') return undefined;
    return parties.get(roomCode.toUpperCase());
  },
  remove(roomCode: string): void {
    if (typeof roomCode !== 'string') return;
    parties.delete(roomCode.toUpperCase());
  },
  all(): PartyState[] {
    return [...parties.values()];
  },
  /** Puts back a party restored from a snapshot. Refuses a code already in use. */
  add(party: PartyState): void {
    if (parties.has(party.roomCode)) throw new Error(`Room ${party.roomCode} already exists.`);
    parties.set(party.roomCode, party);
  },
  /**
   * Remembers that the host closed this room, for 2 hours or until the
   * server restarts (see CLOSED_ROOM_MEMORY_MS).
   * Call before the room is removed.
   */
  markClosed(roomCode: string, byUserId: string, byName: string, now: number = Date.now()): void {
    const code = roomCode.toUpperCase();
    closedRooms.delete(code);
    closedRooms.set(code, { byUserId, byName, at: now });
    while (closedRooms.size > MAX_CLOSED_ROOMS) {
      const oldest = closedRooms.keys().next().value as string;
      closedRooms.delete(oldest);
    }
  },
  /**
   * The record of a host closing this code, if that is why no room has it.
   * Undefined while a room holds the code, for a code nobody closed, once
   * the memory has expired (2 hours), and after a server restart.
   */
  closedInfo(roomCode: unknown, now: number = Date.now()): ClosedRoom | undefined {
    if (typeof roomCode !== 'string') return undefined;
    const code = roomCode.toUpperCase();
    if (parties.has(code)) return undefined;
    return closedRoom(code, now);
  },
  /** Forgets every party (server shutdown, after the final snapshot; tests), and every closed-room record. */
  clear(): void {
    parties.clear();
    closedRooms.clear();
  },
};

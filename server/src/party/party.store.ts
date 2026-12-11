import { randomInt } from 'crypto';
import { PartyState } from '../types';
import { defaultRoomSettings } from './room.settings';

const parties = new Map<string, PartyState>();

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no O/0/I/1, avoids visual confusion
const ROOM_CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

/** A well-formed room code (upper case). Also safe to use as a file name. */
export function isRoomCode(value: unknown): value is string {
  return typeof value === 'string' && ROOM_CODE_PATTERN.test(value);
}

function generateRoomCode(): string {
  let code: string;
  do {
    code = Array.from({ length: 4 }, () => ROOM_CODE_CHARS[randomInt(ROOM_CODE_CHARS.length)]).join('');
  } while (parties.has(code));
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
  /** Forgets every party (server shutdown, after the final snapshot; tests). */
  clear(): void {
    parties.clear();
  },
};

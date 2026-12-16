import { PublicPartyState, SocketAck } from '../core/models';

/**
 * What a LAN game sends over the data channel between the host's phone and
 * each guest's phone. The host runs the engine; guests only send intents
 * (`do`), which the host runs as the seat that link was given, never as a
 * seat named in the message. The host sends each guest its own view of the
 * room (`toPublicState` for that seat), so no phone ever gets another
 * player's board.
 */

/** Seat ids the host deals to guests (never `guest-` or `bot-`: the engine treats those specially). */
export const LAN_SEAT_PREFIX = 'lan-';
export const LAN_NAME_MAX = 20;
const ID_MAX = 64;
const TEXT_MAX = 300;
/** A board is 25 or 36 cells; anything much longer is not a board. */
const BOARD_MAX = 64;

export const GUEST_OPS = [
  'setBoard',
  'setReady',
  'setNotReady',
  'startGame',
  'holdAutoStart',
  'callNumber',
  'restartGame',
  'endGame',
  'quitGame',
  'leaveParty',
  'kickPlayer',
  'settings',
] as const;
export type GuestOp = (typeof GUEST_OPS)[number];

export interface RoomSettingsChange {
  turnSeconds: unknown;
  botSpeed: unknown;
  series: unknown;
  teams: unknown;
  shuffleTeams: unknown;
  teamMove: unknown;
  /** 5 or 6; the engine checks it. */
  boardSize?: unknown;
  /** true or false; the engine checks it. */
  speed?: unknown;
  /** Blind mode on or off (a boolean); the engine checks it. */
  blind?: unknown;
  /** The winning pattern ('classic', 'corners'...); the engine checks it. */
  pattern?: unknown;
}

/** A seat to take back after a dropped link: the id and the secret the host gave with it. */
export interface Rejoin {
  seat: string;
  token: string;
}

export type ToHost =
  | { t: 'hello'; name: string; rejoin: Rejoin | null }
  | { t: 'do'; id: number; op: GuestOp; arg: unknown };

export type ByeReason = 'closed' | 'kicked' | 'left' | 'refused';

export type ToGuest =
  | { t: 'welcome'; seat: string; token: string; room: string }
  | { t: 'state'; state: PublicPartyState }
  | { t: 'notice'; message: string }
  | { t: 'ack'; id: number; ack: SocketAck }
  | { t: 'bye'; reason: ByeReason; message: string };

const BYE_REASONS: readonly ByeReason[] = ['closed', 'kicked', 'left', 'refused'];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 2 ** 31;
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

/** A display name: spaces tidied, cut to {@link LAN_NAME_MAX}; null when nothing is left. */
export function lanName(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > LAN_NAME_MAX * 4) return null;
  const name = v.replace(/\s+/g, ' ').trim().slice(0, LAN_NAME_MAX).trim();
  return name || null;
}

function rejoinOf(v: unknown): Rejoin | null {
  if (!isObject(v)) return null;
  const seat = str(v['seat'], ID_MAX);
  const token = str(v['token'], ID_MAX);
  return seat && token && seat.startsWith(LAN_SEAT_PREFIX) ? { seat, token } : null;
}

/** The argument an action carries, checked; undefined when it's wrong for the action. */
function argOf(op: GuestOp, arg: unknown): unknown {
  switch (op) {
    case 'setBoard':
      return Array.isArray(arg) && arg.length <= BOARD_MAX && arg.every((c) => c === null || Number.isInteger(c)) ? arg : undefined;
    case 'callNumber':
      return Number.isInteger(arg) ? arg : undefined;
    case 'kickPlayer':
      return str(arg, ID_MAX) ?? undefined;
    case 'settings':
      if (!isObject(arg)) return undefined;
      return {
        turnSeconds: arg['turnSeconds'],
        botSpeed: arg['botSpeed'],
        series: arg['series'],
        teams: arg['teams'],
        shuffleTeams: arg['shuffleTeams'],
        teamMove: arg['teamMove'],
        ...(arg['boardSize'] === undefined ? {} : { boardSize: arg['boardSize'] }),
        ...(arg['speed'] === undefined ? {} : { speed: arg['speed'] }),
        ...(arg['blind'] === undefined ? {} : { blind: arg['blind'] }),
        ...(arg['pattern'] === undefined ? {} : { pattern: arg['pattern'] }),
      };
    default:
      return null;
  }
}

/** The host reads a guest's message; anything else is dropped. */
export function parseToHost(m: Record<string, unknown>): ToHost | null {
  switch (m['t']) {
    case 'hello': {
      const name = lanName(m['name']);
      return name ? { t: 'hello', name, rejoin: rejoinOf(m['rejoin']) } : null;
    }
    case 'do': {
      const op = m['op'] as GuestOp;
      if (!id(m['id']) || !GUEST_OPS.includes(op)) return null;
      const arg = argOf(op, m['arg']);
      return arg === undefined ? null : { t: 'do', id: m['id'], op, arg };
    }
    default:
      return null;
  }
}

/** Enough of a room to render without crashing; the host is the authority on the rest. */
function stateOf(v: unknown): PublicPartyState | null {
  if (!isObject(v)) return null;
  const ok = typeof v['roomCode'] === 'string' && typeof v['status'] === 'string' && Array.isArray(v['players']) && isObject(v['settings']) && Array.isArray(v['calledNumbers']);
  return ok ? (v as unknown as PublicPartyState) : null;
}

function ackOf(v: unknown): SocketAck | null {
  if (!isObject(v) || typeof v['ok'] !== 'boolean') return null;
  const ack: SocketAck = { ok: v['ok'] };
  const error = str(v['error'], TEXT_MAX);
  if (error) ack.error = error;
  return ack;
}

/** A guest reads the host's message; anything else is dropped. */
export function parseToGuest(m: Record<string, unknown>): ToGuest | null {
  switch (m['t']) {
    case 'welcome': {
      const seat = str(m['seat'], ID_MAX);
      const token = str(m['token'], ID_MAX);
      const room = str(m['room'], ID_MAX);
      return seat && token && room ? { t: 'welcome', seat, token, room } : null;
    }
    case 'state': {
      const state = stateOf(m['state']);
      return state ? { t: 'state', state } : null;
    }
    case 'notice': {
      const message = str(m['message'], TEXT_MAX);
      return message ? { t: 'notice', message } : null;
    }
    case 'ack': {
      const ack = ackOf(m['ack']);
      return id(m['id']) && ack ? { t: 'ack', id: m['id'], ack } : null;
    }
    case 'bye': {
      const reason = m['reason'] as ByeReason;
      const message = str(m['message'], TEXT_MAX);
      return BYE_REASONS.includes(reason) && message ? { t: 'bye', reason, message } : null;
    }
    default:
      return null;
  }
}

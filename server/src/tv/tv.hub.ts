import { Namespace, Server, Socket } from 'socket.io';
import { gameEngine } from '../game/game.engine';
import { isGuestId } from '../guest/guest.identity';
import { partyStore } from '../party/party.store';
import { AckFn } from '../session/session.guard';
import { TokenBucket } from '../socket/rateLimiter';
import { PartyState } from '../types';
import { socketClientIp } from './tv.ip';
import { TvPairings } from './tv.pairing';
import { TvState, toTvState } from './tv.state';

/**
 * TV mode: a big screen that follows one room, read only.
 *
 * A TV connects to its own Socket.IO namespace, `/tv`, without an account.
 * That namespace has no game handlers at all, so a TV socket can't act in a
 * room whatever it sends; it only hears what this hub chooses to tell it.
 *
 *   TV hears `tv:code` `{ code, expiresAt, serverNow }`  a pairing code to show (QR + text)
 *   TV emits `tv:newCode`                               ask for a fresh code (rate limited)
 *   TV hears `tv:paired` `{ roomCode, resume }`          now following that room; `resume` goes in
 *                                                       the handshake (`auth.resume`) on reconnect
 *   TV hears `tv:state` (TvState)                       every change: no boards, no God mode
 *   TV hears `tv:reaction` `{ userId, displayName, emoji, at }`
 *   TV hears `tv:ended` `{ reason }`                    'unpaired' | 'closed' | 'expired', then is
 *                                                       disconnected (or, for 'expired', shown a new code)
 *
 * The host pairs, unpairs and asks for the count on the main namespace (see
 * registerTvHostHandlers); the room hears `tv:screens` `{ roomCode, screens }`
 * whenever the number of TVs showing it changes.
 */
export const TV_NAMESPACE = '/tv';
/** TVs one room may be shown on at once. */
export const MAX_TVS_PER_ROOM = 4;
/** Open TV sockets from one IP; more are refused before they connect. */
export const MAX_TV_SOCKETS_PER_IP = 20;

export const TV_HOST_ONLY_ERROR = 'Only the host can show this room on a TV.';
export const TV_GUEST_ERROR = 'Sign in to show a room on a TV.';
export const TV_NO_ROOM_ERROR = 'That room has closed.';
export const TV_CODE_ERROR = "That TV code didn't work. Check the code on the TV, or get a new one there.";
export const TV_RATE_ERROR = 'Too many tries. Wait a minute and try again.';
export const TV_FULL_ERROR = `This room is already on ${MAX_TVS_PER_ROOM} TVs.`;
export const TV_BUSY_ERROR = 'Too many TVs are waiting to pair right now. Try again in a minute.';

export type TvEndReason = 'unpaired' | 'closed' | 'expired';

export interface TvCodeEvent {
  code: string;
  expiresAt: number;
  serverNow: number;
}

export interface TvScreensEvent {
  roomCode: string;
  screens: number;
}

export interface TvReactionEvent {
  userId: string;
  displayName: string;
  emoji: string;
  at: number;
}

export interface TvHubOptions {
  pairings?: TvPairings;
  /** Pair attempts a host may make in a row, then one per `pairRefillMs`. */
  pairBurst?: number;
  pairRefillMs?: number;
  /** Fresh codes a TV may ask for in a row, then one per `codeRefillMs`. */
  codeBurst?: number;
  codeRefillMs?: number;
  /** Open TV sockets one IP may hold (default {@link MAX_TV_SOCKETS_PER_IP}). */
  maxSocketsPerIp?: number;
}

export type TvAck = { ok: true; screens: number } | { ok: false; error: string };

interface TvSocketData {
  /** The client IP, as Express would read it behind the proxy. */
  ip: string;
  roomCode?: string;
  resume?: string;
}

export function tvRoomOf(roomCode: string): string {
  return `tv:${roomCode.toUpperCase()}`;
}

function partyRoomOf(roomCode: string): string {
  return `party:${roomCode.toUpperCase()}`;
}

export class TvHub {
  readonly pairings: TvPairings;
  private readonly ns: Namespace;
  private readonly pairBuckets = new Map<string, TokenBucket>();
  /** IP → open TV sockets. */
  private readonly socketsOfIp = new Map<string, number>();
  private readonly stopObserving: () => void;

  constructor(
    private readonly io: Server,
    private readonly options: TvHubOptions = {},
  ) {
    this.pairings = options.pairings ?? new TvPairings();
    this.ns = io.of(TV_NAMESPACE);
    const maxSockets = options.maxSocketsPerIp ?? MAX_TV_SOCKETS_PER_IP;
    // A flood of anonymous sockets from one IP stops here, before any code is made.
    this.ns.use((socket, next) => {
      const ip = socketClientIp(socket.handshake);
      const open = this.socketsOfIp.get(ip) ?? 0;
      if (open >= maxSockets) return next(new Error(TV_BUSY_ERROR));
      // Counted once connected (onConnection): a socket that drops before that never sees 'disconnect'.
      (socket.data as TvSocketData).ip = ip;
      next();
    });
    this.ns.on('connection', (socket) => this.onConnection(socket));
    this.stopObserving = gameEngine.subscribe({
      stateChange: (party) => this.onStateChange(party),
      partyClosed: (roomCode) => this.end(roomCode, 'closed'),
    });
  }

  stop(): void {
    this.stopObserving();
    this.ns.removeAllListeners('connection');
    this.ns.disconnectSockets(true);
  }

  /** TVs showing this room right now. */
  screens(roomCode: string): number {
    return this.ns.adapter.rooms.get(tvRoomOf(roomCode))?.size ?? 0;
  }

  /** The host shows their room on the TV whose code they scanned or typed. */
  pair(userId: string, payload: { roomCode?: unknown; code?: unknown }): TvAck {
    if (isGuestId(userId)) return { ok: false, error: TV_GUEST_ERROR };
    const party = partyStore.get(payload?.roomCode);
    if (!party) return { ok: false, error: TV_NO_ROOM_ERROR };
    if (party.adminUserId !== userId) return { ok: false, error: TV_HOST_ONLY_ERROR };
    if (!this.pairBucket(userId).tryTake()) return { ok: false, error: TV_RATE_ERROR };
    if (this.screens(party.roomCode) >= MAX_TVS_PER_ROOM) return { ok: false, error: TV_FULL_ERROR };
    const socketId = this.pairings.consume(payload?.code);
    const tv = socketId ? this.ns.sockets.get(socketId) : undefined;
    if (!tv || !tv.connected || (tv.data as TvSocketData).roomCode) return { ok: false, error: TV_CODE_ERROR };
    this.bind(tv, party, this.pairings.issueResume({ roomCode: party.roomCode, createdAt: party.createdAt }));
    return { ok: true, screens: this.screens(party.roomCode) };
  }

  /** The host stops showing their room on every TV. */
  unpair(userId: string, payload: { roomCode?: unknown }): TvAck {
    const party = partyStore.get(payload?.roomCode);
    if (!party) return { ok: false, error: TV_NO_ROOM_ERROR };
    if (isGuestId(userId) || party.adminUserId !== userId) return { ok: false, error: TV_HOST_ONLY_ERROR };
    this.end(party.roomCode, 'unpaired');
    return { ok: true, screens: 0 };
  }

  /** How many TVs show a room, for anyone seated in it. */
  status(userId: string, payload: { roomCode?: unknown }): TvAck {
    const party = partyStore.get(payload?.roomCode);
    if (!party || !party.players.has(userId)) return { ok: false, error: TV_NO_ROOM_ERROR };
    return { ok: true, screens: this.screens(party.roomCode) };
  }

  /** A reaction in the room floats up on its TVs too. */
  reaction(roomCode: string, event: TvReactionEvent): void {
    const room = tvRoomOf(roomCode);
    if (!this.ns.adapter.rooms.get(room)) return;
    const out: TvReactionEvent = { userId: event.userId, displayName: event.displayName, emoji: event.emoji, at: event.at };
    this.ns.to(room).emit('tv:reaction', out);
  }

  private onConnection(socket: Socket): void {
    const data = socket.data as TvSocketData;
    this.socketsOfIp.set(data.ip, (this.socketsOfIp.get(data.ip) ?? 0) + 1);
    const resume = socket.handshake.auth?.resume;
    const ref = this.pairings.resume(resume);
    const party = ref ? partyStore.get(ref.roomCode) : undefined;
    if (ref && party && party.createdAt === ref.createdAt && this.screens(party.roomCode) < MAX_TVS_PER_ROOM) {
      this.bind(socket, party, resume as string);
    } else {
      if (resume !== undefined) {
        this.pairings.forgetResume(resume);
        socket.emit('tv:ended', { reason: 'expired' satisfies TvEndReason });
      }
      this.offerCode(socket);
    }

    const codes = new TokenBucket(this.options.codeBurst ?? 3, 1_000 / (this.options.codeRefillMs ?? 10_000));
    socket.on('tv:newCode', (_payload: unknown, ack?: AckFn) => {
      const reply = typeof ack === 'function' ? ack : () => undefined;
      if (data.roomCode) return reply({ ok: false, error: 'Already showing a room.' });
      if (!codes.tryTake()) return reply({ ok: false, error: TV_RATE_ERROR });
      reply({ ok: this.offerCode(socket) });
    });
    socket.on('disconnect', () => {
      const left = (this.socketsOfIp.get(data.ip) ?? 1) - 1;
      if (left > 0) this.socketsOfIp.set(data.ip, left);
      else this.socketsOfIp.delete(data.ip);
      this.pairings.dropSocket(socket.id);
      if (data.roomCode) this.announceScreens(data.roomCode);
    });
  }

  private offerCode(socket: Socket): boolean {
    const issued = this.pairings.issue(socket.id, (socket.data as TvSocketData).ip);
    if (!issued) {
      socket.emit('tv:busy', { error: TV_BUSY_ERROR });
      return false;
    }
    const event: TvCodeEvent = { code: issued.code, expiresAt: issued.expiresAt, serverNow: Date.now() };
    socket.emit('tv:code', event);
    return true;
  }

  private bind(socket: Socket, party: PartyState, resume: string): void {
    const data = socket.data as TvSocketData;
    this.pairings.dropSocket(socket.id);
    data.roomCode = party.roomCode;
    data.resume = resume;
    void socket.join(tvRoomOf(party.roomCode));
    socket.emit('tv:paired', { roomCode: party.roomCode, resume });
    const state: TvState = toTvState(party);
    socket.emit('tv:state', state);
    this.announceScreens(party.roomCode);
  }

  private onStateChange(party: PartyState): void {
    const room = tvRoomOf(party.roomCode);
    if (!this.ns.adapter.rooms.get(room)) return;
    this.ns.to(room).emit('tv:state', toTvState(party));
  }

  /** Every TV showing this room says why it stopped, and is disconnected. */
  private end(roomCode: string, reason: TvEndReason): void {
    this.pairings.forgetRoom(roomCode);
    const room = tvRoomOf(roomCode);
    const ids = this.ns.adapter.rooms.get(room);
    if (ids) {
      for (const id of [...ids]) {
        const tv = this.ns.sockets.get(id);
        if (!tv) continue;
        (tv.data as TvSocketData).roomCode = undefined;
        tv.emit('tv:ended', { reason });
        tv.disconnect(true);
      }
    }
    this.announceScreens(roomCode);
  }

  private announceScreens(roomCode: string): void {
    const event: TvScreensEvent = { roomCode: roomCode.toUpperCase(), screens: this.screens(roomCode) };
    this.io.to(partyRoomOf(roomCode)).emit('tv:screens', event);
  }

  private pairBucket(userId: string): TokenBucket {
    let bucket = this.pairBuckets.get(userId);
    if (!bucket) {
      if (this.pairBuckets.size > 1_000) this.pairBuckets.clear();
      bucket = new TokenBucket(this.options.pairBurst ?? 5, 1_000 / (this.options.pairRefillMs ?? 12_000));
      this.pairBuckets.set(userId, bucket);
    }
    return bucket;
  }
}

/** The main-namespace side: the host pairs and unpairs, anyone seated asks how many TVs show the room. */
export interface TvHostContext {
  onActiveSession: (event: string, handler: (payload: any, ack: AckFn) => void) => void;
  userId: string;
  tv: TvHub;
}

export function registerTvHostHandlers({ onActiveSession, userId, tv }: TvHostContext): void {
  //   emit `tv:pair` `{ roomCode, code }`  ack `{ ok: true, screens }` | `{ ok: false, error }`
  onActiveSession('tv:pair', (payload, ack) => ack(tv.pair(userId, payload ?? {})));
  //   emit `tv:unpair` `{ roomCode }`      ack `{ ok: true, screens: 0 }` | `{ ok: false, error }`
  onActiveSession('tv:unpair', (payload, ack) => ack(tv.unpair(userId, payload ?? {})));
  //   emit `tv:status` `{ roomCode }`      ack `{ ok: true, screens }` | `{ ok: false, error }`
  onActiveSession('tv:status', (payload, ack) => ack(tv.status(userId, payload ?? {})));
}

import { computed, DestroyRef, inject, Injectable, signal, WritableSignal } from '@angular/core';
import { gameEngine, MAX_PLAYERS, PartyState, RemovalReason } from '@bingo/shared';
import { LanInfo } from '../core/game-transport';
import { SocketAck } from '../core/models';
import { LocalGameTransport } from '../offline/local-game.transport';
import { LanLink, PING_EVERY_MS } from './lan-link';
import { GuestOp, LAN_SEAT_PREFIX, parseToHost, ToGuest, ToHost } from './lan-protocol';

/** The hotspot room this phone hosts, and the seats it dealt: a reload gives them back. */
export const LAN_HOST_KEY = 'bingo.lan.host.v1';
/** Phones that can join yours: every seat but your own. */
export const MAX_LAN_PHONES = MAX_PLAYERS - 1;

const CLOSED = "The host's phone closed the room.";
const KICKED = 'The host removed you from this room.';
const LEFT = 'You left the room.';
const DROPPED = "Your phone lost the link for too long, so your seat was given up. Scan the host's new code to join again.";
const STARTED = 'This game has already started. Ask the host for a new code once it is back in the lobby.';
const FULL = 'This room is full.';
const NO_LAN_ROOM = 'Start a hotspot room on this phone first.';
const ALL_PAIRED = 'Every seat already has a phone.';
const HOST_SEAT = "The phone running the game can't be removed.";

type HostLink = LanLink<ToHost, ToGuest>;

/** One phone being paired, or seated, on the host's side. */
export interface LanPeer {
  readonly id: number;
  readonly link: HostLink;
  /** The code (and QR) this phone scans; null while it is being made. */
  readonly offerCode: WritableSignal<string | null>;
  /** The seat it plays once it said hello. */
  readonly seat: WritableSignal<string | null>;
  readonly name: WritableSignal<string | null>;
}

interface SeatRecord {
  seat: string;
  token: string;
  name: string;
}

interface HostRecord {
  room: string;
  seats: SeatRecord[];
}

/**
 * The host's phone in a hotspot game (docs/offline-play.md §3): it runs the
 * engine exactly as a bots game does (this is the same transport, so the
 * engine's one set of listeners stays with it), and up to seven other phones
 * play through WebRTC links on the same Wi-Fi.
 *
 * The host is the authority. Each linked phone is bound to one seat
 * (`lan-<uuid>`) when it says hello; everything it asks for runs as that
 * seat, through the same engine checks the server's sockets get. After every
 * change each phone gets `toPublicState(party, itsSeat)`: its own board and
 * no one else's. A phone whose link drops is marked disconnected (the
 * engine's normal grace, then away and auto-called mid-game) and takes its
 * seat back with the secret token it was given, even after this phone
 * reloads. No server, no upload, no God mode.
 */
@Injectable()
export class LanHostTransport extends LocalGameTransport {
  /** The room this phone hosts for other phones; null in a bots game or with no room. */
  private readonly lanRoom = signal<string | null>(null);
  private readonly linked = signal<LanPeer[]>([]);
  /** Phones being paired or seated, newest last. */
  readonly peers = this.linked.asReadonly();
  private seats = new Map<string, SeatRecord>();
  private nextPeer = 1;
  private ticker: ReturnType<typeof setInterval> | null = null;

  readonly lan: LanInfo = {
    role: 'host',
    pairUrl: '/offline/host',
    active: computed(() => {
      const room = this.lanRoom();
      return room !== null && room === this.state()?.roomCode;
    }),
    problem: computed(() => {
      const s = this.state();
      if (!s || this.lanRoom() !== s.roomCode) return null;
      const lost = s.players.filter((p) => p.userId.startsWith(LAN_SEAT_PREFIX) && !p.connected && !p.quit);
      if (lost.length === 0) return null;
      const who = lost.length === 1 ? `${lost[0].displayName}'s phone` : `${lost.length} phones`;
      return `${who} lost the link. Add ${lost.length === 1 ? 'it' : 'them'} again from Phones.`;
    }),
  };

  constructor() {
    super();
    // The bots game's restore (in super) may already have brought back this room.
    const saved = this.loadRecord();
    if (saved && saved.room === this.roomCode) {
      this.seats = new Map(saved.seats.map((s) => [s.seat, s]));
      this.lanRoom.set(saved.room);
      this.startTicker();
    } else {
      this.store.removeItem(LAN_HOST_KEY);
    }
    const unsubscribe = gameEngine.subscribe({ playerRemoved: (room, userId, reason) => this.removed(room, userId, reason) });
    inject(DestroyRef).onDestroy(() => {
      unsubscribe();
      this.stopTicker();
      // A reload or a closed tab: the phones keep their seats and come back with their tokens.
      for (const peer of this.linked()) peer.link.close();
      this.linked.set([]);
    });
  }

  /** A new hotspot room: you host, nobody else yet, hints off. Any room still open here is closed first. */
  newLanGame(displayName: string): SocketAck {
    const ack = this.openRoom(displayName, null);
    if (!ack.ok) return ack;
    this.lanRoom.set(ack['roomCode'] as string);
    this.seats.clear();
    this.saveRecord();
    this.startTicker();
    return ack;
  }

  /** A new pairing slot: its offer code is ready when this resolves. */
  async addPhone(): Promise<LanPeer> {
    if (!this.lan.active()) throw new Error(NO_LAN_ROOM);
    if (this.linked().length >= MAX_LAN_PHONES) throw new Error(ALL_PAIRED);
    const link: HostLink = new LanLink(parseToHost);
    const peer: LanPeer = { id: this.nextPeer++, link, offerCode: signal(null), seat: signal(null), name: signal(null) };
    link.onMessage = (msg) => this.handle(peer, msg);
    link.onEnd = () => this.ended(peer);
    this.linked.update((list) => [...list, peer]);
    try {
      peer.offerCode.set(await link.offer());
      return peer;
    } catch (err) {
      this.forget(peer);
      throw err;
    }
  }

  /** The reply code that phone shows: the link opens a moment later. */
  acceptReply(peer: LanPeer, code: string): Promise<void> {
    return peer.link.accept(code);
  }

  /** Stops pairing this slot (or drops a seated phone's link: its seat waits for it, as after any drop). */
  cancelPhone(peer: LanPeer): void {
    this.forget(peer);
    const seat = peer.seat();
    if (seat) this.dropSeat(seat);
  }

  // ---- hooks into the engine's game (see LocalGameTransport) ----

  protected override afterChange(party: PartyState): void {
    for (const peer of this.phones()) {
      const seat = peer.seat();
      if (seat) peer.link.send({ t: 'state', state: gameEngine.toPublicState(party, seat) as never });
    }
  }

  protected override afterNotice(message: string, userIds: string[] | null): void {
    for (const peer of this.phones()) {
      const seat = peer.seat();
      if (seat && (userIds === null || userIds.includes(seat))) peer.link.send({ t: 'notice', message });
    }
  }

  protected override afterClosed(): void {
    for (const peer of this.phones()) {
      peer.link.send({ t: 'bye', reason: 'closed', message: CLOSED });
      this.forget(peer);
    }
    this.seats?.clear();
    this.lanRoom?.set(null);
    this.store.removeItem(LAN_HOST_KEY);
    this.stopTicker();
  }

  protected override perform(actor: string, roomCode: string, op: GuestOp, arg: unknown): PartyState | void {
    if (op === 'kickPlayer' && arg === this.localPlayerId && this.lan.active()) throw new Error(HOST_SEAT);
    return super.perform(actor, roomCode, op, arg);
  }

  // ---- the phones ----

  private handle(peer: LanPeer, msg: ToHost): void {
    if (msg.t === 'hello') return this.hello(peer, msg.name, msg.rejoin);
    const seat = peer.seat();
    const roomCode = this.roomCode;
    if (!seat || !roomCode) return;
    const ack = this.run(() => this.perform(seat, roomCode, msg.op, msg.arg), seat);
    peer.link.send({ t: 'ack', id: msg.id, ack });
    if (msg.op === 'leaveParty' && ack.ok) this.farewell(peer, 'left', LEFT);
  }

  private hello(peer: LanPeer, name: string, rejoin: { seat: string; token: string } | null): void {
    if (peer.seat()) return;
    const party = this.current();
    const roomCode = this.roomCode;
    if (!party || !roomCode || !this.lan.active()) return this.farewell(peer, 'closed', CLOSED);
    const saved = rejoin ? this.seats.get(rejoin.seat) : undefined;
    if (saved && saved.token === rejoin!.token && party.players.has(saved.seat)) {
      // The same phone back: any older link to that seat is stale.
      for (const old of this.linked()) if (old !== peer && old.seat() === saved.seat) this.forget(old);
      peer.seat.set(saved.seat);
      peer.name.set(saved.name);
      peer.link.send({ t: 'welcome', seat: saved.seat, token: saved.token, room: roomCode });
      // Back from away or disconnected: everyone sees it (this phone too). Otherwise just this phone needs the room.
      const changed = gameEngine.heartbeat(roomCode, saved.seat);
      if (changed) gameEngine.publishStateChange(changed);
      else peer.link.send({ t: 'state', state: gameEngine.toPublicState(party, saved.seat) as never });
      return;
    }
    if (party.status !== 'setup') return this.farewell(peer, 'refused', STARTED);
    if (party.players.size >= party.maxPlayers) return this.farewell(peer, 'refused', FULL);
    const record: SeatRecord = { seat: `${LAN_SEAT_PREFIX}${crypto.randomUUID()}`, token: crypto.randomUUID(), name };
    peer.seat.set(record.seat);
    peer.name.set(name);
    peer.link.send({ t: 'welcome', seat: record.seat, token: record.token, room: roomCode });
    const ack = this.run(() => gameEngine.joinParty(roomCode, record.seat, name, 'player'), record.seat);
    if (!ack.ok) return this.farewell(peer, 'refused', ack.error ?? FULL);
    this.seats.set(record.seat, record);
    this.saveRecord();
  }

  /** The link dropped: the seat stays and waits for the phone, as the engine does for a lost socket. */
  private ended(peer: LanPeer): void {
    const seat = peer.seat();
    // A pairing that never got going stays on screen, marked failed, to retry or cancel.
    if (!seat) return;
    this.linked.update((list) => list.filter((p) => p !== peer));
    this.dropSeat(seat);
  }

  /** The engine dropped a seat (kicked, lapsed, or left behind by a new round). */
  private removed(roomCode: string, userId: string, reason: RemovalReason): void {
    if (roomCode !== this.roomCode || !this.seats.has(userId)) return;
    const peer = this.linked().find((p) => p.seat() === userId);
    const live = peer && peer.link.status() === 'open' && !peer.link.stale();
    if ((reason === 'restart' || reason === 'ended') && live) {
      // Still here, just quit or left over from the last game: seat it again for the next round.
      const record = this.seats.get(userId)!;
      queueMicrotask(() => {
        if (this.roomCode !== roomCode) return;
        const ack = this.run(() => gameEngine.joinParty(roomCode, userId, record.name, 'player'), userId);
        if (!ack.ok) this.farewell(peer, 'refused', ack.error ?? DROPPED);
      });
      return;
    }
    this.seats.delete(userId);
    this.saveRecord();
    if (peer) this.farewell(peer, reason === 'kicked' ? 'kicked' : 'left', reason === 'kicked' ? KICKED : DROPPED);
  }

  private farewell(peer: LanPeer, reason: Extract<ToGuest, { t: 'bye' }>['reason'], message: string): void {
    peer.link.send({ t: 'bye', reason, message });
    const seat = peer.seat();
    if (seat && reason !== 'refused') {
      this.seats.delete(seat);
      this.saveRecord();
    }
    this.forget(peer);
  }

  /** Closes a link and takes it off the list, without touching its seat. */
  private forget(peer: LanPeer): void {
    this.linked?.update((list) => list.filter((p) => p !== peer));
    peer.link.onEnd = () => undefined;
    peer.link.onMessage = () => undefined;
    // Let the last message go out before the channel closes.
    setTimeout(() => peer.link.close(), 250);
  }

  /** Marks a seat's phone gone (once): the engine's grace starts, as for a lost socket. */
  private dropSeat(seat: string): void {
    const party = this.current();
    const roomCode = this.roomCode;
    if (!party || !roomCode || !party.players.get(seat)?.connected) return;
    gameEngine.handleDisconnect(roomCode, seat, (p) => gameEngine.publishStateChange(p));
    gameEngine.publishStateChange(party);
  }

  /**
   * Every 2 s: each live phone's seat stays fresh (a new round drops seats
   * not heard from in 6 s), a phone that stopped answering is marked gone,
   * and one that answers again is back.
   */
  private tick(): void {
    if (!this.lan.active()) return;
    this.touch();
    for (const peer of this.linked()) {
      const seat = peer.seat();
      if (!seat || peer.link.status() !== 'open') continue;
      if (peer.link.stale()) this.dropSeat(seat);
      else this.touch(seat);
    }
  }

  /** The phones linked now. Hooks can run during super()'s restore, before this class's fields exist. */
  private phones(): LanPeer[] {
    return (this.linked as typeof this.linked | undefined)?.() ?? [];
  }

  private startTicker(): void {
    this.ticker ??= setInterval(() => this.tick(), PING_EVERY_MS);
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  private loadRecord(): HostRecord | null {
    try {
      const raw = JSON.parse(this.store.getItem(LAN_HOST_KEY) ?? 'null') as HostRecord | null;
      if (!raw || typeof raw.room !== 'string' || !Array.isArray(raw.seats)) return null;
      const seats = raw.seats.filter(
        (s) => !!s && typeof s.seat === 'string' && s.seat.startsWith(LAN_SEAT_PREFIX) && typeof s.token === 'string' && typeof s.name === 'string',
      );
      return { room: raw.room, seats };
    } catch {
      return null;
    }
  }

  private saveRecord(): void {
    const room = this.lanRoom();
    if (!room) return;
    try {
      this.store.setItem(LAN_HOST_KEY, JSON.stringify({ room, seats: [...this.seats.values()] } satisfies HostRecord));
    } catch {
      // Storage full or refused: seats just won't survive a reload.
    }
  }
}

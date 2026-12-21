import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { Router } from '@angular/router';
import { GameEffectsService } from '../core/game-effects.service';
import { GameTransport, LanInfo } from '../core/game-transport';
import { BotLevel, PublicPartyState, SocketAck } from '../core/models';
import { clockOffsetMs } from '../core/socket-utils';
import type { BadgesEarned, GameEnded, PartyNotice } from '../core/socket.service';
import { NOT_OFFLINE, OFFLINE_STORAGE } from '../offline/local-game.transport';
import { LanLink, LinkStatus } from './lan-link';
import { ByeReason, GuestOp, LAN_SEAT_PREFIX, parseToGuest, Rejoin, ToGuest, ToHost } from './lan-protocol';

/** The seat this phone was given in a hotspot room, kept to take it back after a drop or a reload. */
export const LAN_GUEST_KEY = 'bingo.lan.guest.v1';
/** The host's phone answers in milliseconds; this long means the link is gone. */
export const LAN_ACK_TIMEOUT_MS = 8000;
export const JOIN_URL = '/offline/join';

const NO_LINK = "Not connected to the host's phone.";
const NO_ANSWER = "The host's phone didn't answer.";
const HOST_ONLY = "Only the host's phone can do that.";
const JOIN_FIRST = "Join with the host's code first.";

interface GuestRecord extends Rejoin {
  room: string;
}

/**
 * A guest's phone in a hotspot game (docs/offline-play.md §3): no engine
 * here. It sends what you tap to the host's phone as intents and renders the
 * room the host sends back, which carries your own board and nobody else's.
 * The seat's token is kept in localStorage, so after a dropped link or a
 * reload, scanning the host's new code takes the same seat back.
 */
@Injectable()
export class LanGuestTransport implements GameTransport {
  readonly offline = true;
  readonly homeUrl = '/offline';

  private readonly store = inject(OFFLINE_STORAGE);
  private readonly router = inject(Router);
  private readonly effects = inject(GameEffectsService);

  private readonly link = signal<LanLink<ToGuest, ToHost> | null>(null);
  private readonly seat = signal<string | null>(null);
  private readonly room = signal<string | null>(null);
  private readonly pending = new Map<number, { resolve: (ack: SocketAck) => void; timer: ReturnType<typeof setTimeout> }>();
  private nextId = 1;
  /** This phone asked to leave: the host's goodbye that follows needs no message or detour. */
  private leaving = false;

  readonly state = signal<PublicPartyState | null>(null);
  readonly clockOffset = signal<number | null>(null);
  readonly notice = signal<PartyNotice | null>(null);
  readonly gameEnded = signal<GameEnded | null>(null).asReadonly();
  readonly badgesEarned = signal<BadgesEarned | null>(null).asReadonly();
  /** Why the host let this phone go (removed, room closed, refused), until the next pairing. */
  readonly farewell = signal<{ reason: ByeReason; message: string } | null>(null);
  /** The room this phone is seated in, once the host welcomed it and sent the room. */
  readonly joined = computed(() => (this.seat() && this.state() ? this.room() : null));
  readonly linkStatus = computed<LinkStatus>(() => this.link()?.status() ?? 'preparing');
  readonly connected = computed(() => {
    const link = this.link();
    return !!link && link.status() === 'open' && !link.stale();
  });

  readonly lan: LanInfo = {
    role: 'guest',
    pairUrl: JOIN_URL,
    active: computed(() => this.seat() !== null),
    problem: computed(() => {
      if (!this.seat()) return null;
      const link = this.link();
      if (!link || link.status() === 'lost' || link.status() === 'failed') {
        return "Lost the link to the host's phone. Scan the host's code again to get back in.";
      }
      if (link.stale()) return "The host's phone isn't answering. Keep both phones on the same Wi-Fi with their screens on.";
      return null;
    }),
  };

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.link()?.close();
      this.settleAll(NO_LINK);
    });
  }

  /** Your seat's id, once the host gave you one. */
  get localPlayerId(): string | undefined {
    return this.seat() ?? undefined;
  }

  /**
   * Takes the host's code and returns the reply code to show it. Once the
   * link opens this phone says hello, with its saved seat if it has one.
   */
  async pair(offerCode: string, name: string): Promise<string> {
    this.link()?.close();
    this.settleAll(NO_LINK);
    this.farewell.set(null);
    this.leaving = false;
    // Seated again only once the host welcomes this link (the saved token asks for the same seat).
    this.seat.set(null);
    this.room.set(null);
    this.state.set(null);
    const link = new LanLink<ToGuest, ToHost>(parseToGuest);
    link.onMessage = (msg) => this.received(link, msg);
    link.onOpen = () => link.send({ t: 'hello', name, rejoin: this.saved() });
    link.onEnd = () => this.settleAll(NO_LINK);
    this.link.set(link);
    return link.answer(offerCode);
  }

  // ---- GameTransport ----

  connect(): void {
    // The link is made on the join page.
  }

  enterRoom(_roomCode: string): void {
    // Screen kept on while you play, your-turn buzz: the same effects as any game.
    this.effects.localGame.set({ state: this.state, meId: this.seat() ?? '' });
  }

  leaveRoomLocally(_roomCode: string | null): void {
    // The seat stays until you leave it or the host lets you go.
  }

  acknowledgeNotice(): void {
    this.notice.set(null);
  }

  acknowledgeGameEnded(): void {
    // Not sent in a hotspot game: the room's own state says it ended.
  }

  acknowledgeBadges(): void {
    // Offline games earn no badges.
  }

  joinParty(roomCode: string): Promise<SocketAck> {
    const ok = this.joined() !== null && this.joined() === roomCode.toUpperCase();
    return Promise.resolve(ok ? { ok: true } : { ok: false, error: JOIN_FIRST });
  }

  startDaily(): Promise<SocketAck> {
    return Promise.resolve({ ok: false, error: NOT_OFFLINE });
  }

  addBot(_roomCode: string, _level: BotLevel): Promise<SocketAck> {
    return Promise.resolve({ ok: false, error: HOST_ONLY });
  }

  setBoard(_roomCode: string, layout: (number | null)[]): Promise<SocketAck> {
    return this.ask('setBoard', layout);
  }

  setReady(_roomCode: string): Promise<SocketAck> {
    return this.ask('setReady');
  }

  setNotReady(_roomCode: string): Promise<SocketAck> {
    return this.ask('setNotReady');
  }

  startGame(_roomCode: string): Promise<SocketAck> {
    return this.ask('startGame');
  }

  holdAutoStart(_roomCode: string): Promise<SocketAck> {
    return this.ask('holdAutoStart');
  }

  callNumber(_roomCode: string, number: number): Promise<SocketAck> {
    return this.ask('callNumber', number);
  }

  restartGame(_roomCode: string): Promise<SocketAck> {
    return this.ask('restartGame');
  }

  endGame(_roomCode: string): Promise<SocketAck> {
    return this.ask('endGame');
  }

  quitGame(_roomCode: string): Promise<SocketAck> {
    return this.ask('quitGame');
  }

  async leaveParty(_roomCode: string): Promise<SocketAck> {
    this.leaving = true;
    const ack = await this.ask('leaveParty');
    if (!ack.ok) this.leaving = false;
    return ack;
  }

  kickPlayer(_roomCode: string, targetUserId: string): Promise<SocketAck> {
    return this.ask('kickPlayer', targetUserId);
  }

  emitWithAck<T extends Record<string, unknown>>(event: string, payload: T): Promise<SocketAck> {
    if (event !== 'party:settings') return Promise.resolve({ ok: false, error: HOST_ONLY });
    return this.ask('settings', {
      turnSeconds: payload['turnSeconds'],
      botSpeed: payload['botSpeed'],
      series: payload['series'],
      boardSize: payload['boardSize'],
      speed: payload['speed'],
      blind: payload['blind'],
      pattern: payload['pattern'],
      teams: payload['teams'],
      shuffleTeams: payload['shuffleTeams'],
      teamMove: payload['teamMove'],
    });
  }

  // ---- inside ----

  /** One action for the host's phone to run as this seat; its answer, or a failed ack if none comes. */
  private ask(op: GuestOp, arg: unknown = null): Promise<SocketAck> {
    const link = this.link();
    if (!this.seat() || !link || !this.connected()) return Promise.resolve({ ok: false, error: NO_LINK });
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(id, { ok: false, error: NO_ANSWER }), LAN_ACK_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      if (!link.send({ t: 'do', id, op, arg })) this.settle(id, { ok: false, error: NO_LINK });
    });
  }

  private received(link: LanLink<ToGuest, ToHost>, msg: ToGuest): void {
    if (link !== this.link()) return;
    switch (msg.t) {
      case 'welcome':
        if (!msg.seat.startsWith(LAN_SEAT_PREFIX)) return;
        this.seat.set(msg.seat);
        this.room.set(msg.room);
        this.save({ room: msg.room, seat: msg.seat, token: msg.token });
        return;
      case 'state':
        if (!this.seat()) return;
        this.state.set(msg.state);
        this.clockOffset.set(clockOffsetMs(msg.state.serverNow, Date.now()) ?? 0);
        return;
      case 'notice':
        if (this.room()) this.notice.set({ roomCode: this.room()!, message: msg.message });
        return;
      case 'ack':
        return this.settle(msg.id, msg.ack);
      case 'bye':
        return this.bye(link, msg.reason, msg.message);
    }
  }

  private bye(link: LanLink<ToGuest, ToHost>, reason: ByeReason, message: string): void {
    link.onEnd = () => undefined;
    link.close();
    this.settleAll(NO_LINK);
    // Refused before it was seated: whatever seat it had saved is still good.
    if (reason !== 'refused') this.store.removeItem(LAN_GUEST_KEY);
    this.seat.set(null);
    this.room.set(null);
    this.state.set(null);
    // Left on purpose: the room page is already on its way home.
    if (reason === 'left' && this.leaving) {
      this.leaving = false;
      return;
    }
    this.farewell.set({ reason, message });
    void this.router.navigateByUrl(JOIN_URL).catch(() => false);
  }

  private settle(id: number, ack: SocketAck): void {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(id);
    waiting.resolve(ack);
  }

  private settleAll(error: string): void {
    for (const id of [...this.pending.keys()]) this.settle(id, { ok: false, error });
  }

  private saved(): Rejoin | null {
    try {
      const raw = JSON.parse(this.store.getItem(LAN_GUEST_KEY) ?? 'null') as Partial<GuestRecord> | null;
      return raw && typeof raw.seat === 'string' && typeof raw.token === 'string' ? { seat: raw.seat, token: raw.token } : null;
    } catch {
      return null;
    }
  }

  private save(record: GuestRecord): void {
    try {
      this.store.setItem(LAN_GUEST_KEY, JSON.stringify(record));
    } catch {
      // Storage refused: the seat just won't survive a reload.
    }
  }
}

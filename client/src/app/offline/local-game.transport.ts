import { DestroyRef, inject, Injectable, InjectionToken, signal } from '@angular/core';
import {
  BotLevel,
  BotService,
  gameEngine,
  isBotLevel,
  partyStore,
  PartyState,
  setGameRecorder,
  setGodModeCheck,
  setGodSuggestProvider,
} from '@bingo/shared';
import { BROWSER_WINDOW } from '../core/browser-window';
import { GameEffectsService } from '../core/game-effects.service';
import { GameTransport } from '../core/game-transport';
import { PublicPartyState, SocketAck } from '../core/models';
import { GuestOp, RoomSettingsChange } from '../lan/lan-protocol';
import type { BadgesEarned, GameEnded, PartyNotice } from '../core/socket.service';
import {
  appendHistory,
  clearRoom,
  loadOfflinePlayer,
  loadRoom,
  OfflineGameRecord,
  recordOf,
  saveRoom,
} from './offline-store';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Where offline games are kept: this browser's localStorage, or memory where the browser refuses it. */
export const OFFLINE_STORAGE = new InjectionToken<Store>('OFFLINE_STORAGE', {
  providedIn: 'root',
  factory: () => {
    try {
      const store = inject(BROWSER_WINDOW).localStorage;
      if (store) return store;
    } catch {
      // Storage disabled: fall through to memory.
    }
    const memory = new Map<string, string>();
    return {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => void memory.set(k, v),
      removeItem: (k: string) => void memory.delete(k),
    };
  },
});

/** The room snapshot waits this long after a change, so a burst of calls is one write. */
export const OFFLINE_SAVE_DEBOUNCE_MS = 300;
/** How often your seat says "still here" to the engine (the server's sockets ping the same way). */
const PRESENCE_MS = 10_000;
export const NOT_OFFLINE = 'Not available in an offline game.';
const NO_ROOM = 'That offline game has ended.';

/**
 * A game against bots run entirely in this tab: the same `gameEngine`,
 * `partyStore` and `BotService` the server runs, with your seat as
 * `local-<uuid>`. Commands call the engine directly and then publish the
 * change, as the server's socket handlers do; state comes back through the
 * engine's state listener as `toPublicState(party, you)`, so the game-room
 * page renders exactly what it would get from the socket.
 *
 * Nothing here touches `/api` or the socket: a bot game is practice, so the
 * engine never calls a recorder, and finished games go to this browser's
 * offline history only. One local party per tab; the room is saved to
 * localStorage (debounced) and restored on load, so a reload or the OS
 * closing the tab mid-game loses nothing.
 */
@Injectable()
export class LocalGameTransport implements GameTransport {
  readonly offline = true;
  readonly homeUrl = '/offline';
  readonly localPlayerId: string;

  readonly state = signal<PublicPartyState | null>(null);
  readonly connected = signal(true).asReadonly();
  readonly clockOffset = signal<number | null>(0).asReadonly();
  readonly notice = signal<PartyNotice | null>(null);
  readonly gameEnded = signal<GameEnded | null>(null);
  readonly badgesEarned = signal<BadgesEarned | null>(null).asReadonly();

  protected readonly store = inject(OFFLINE_STORAGE);
  private readonly win = inject(BROWSER_WINDOW);
  private readonly effects = inject(GameEffectsService);
  private readonly bots: BotService;
  protected roomCode: string | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private presence: ReturnType<typeof setInterval> | null = null;
  private readonly flush = () => this.saveNow();

  constructor() {
    this.localPlayerId = loadOfflinePlayer(this.store).id;
    // God mode is granted by the server's admin, and its suggestions need the
    // server's worker: never offline.
    setGodModeCheck(() => false);
    setGodSuggestProvider(null);
    // Bot games are practice, so the engine never records them. A game with
    // no bots (phase 3, LAN) records here, on this device only.
    setGameRecorder((party, player) => {
      if (player.userId === this.localPlayerId) this.record(party);
    });
    this.bots = new BotService({ log: () => {} });
    gameEngine.onStateChange((party) => this.onChange(party));
    gameEngine.onNotice((roomCode, message, userIds) => {
      if (roomCode !== this.roomCode) return;
      if (userIds === null || userIds.includes(this.localPlayerId)) this.notice.set({ roomCode, message });
      this.afterNotice(message, userIds);
    });
    gameEngine.onPartyClosed((roomCode) => {
      if (roomCode !== this.roomCode) return;
      this.afterClosed();
      this.dropRoom();
    });
    this.win.addEventListener?.('pagehide', this.flush);
    // Screen kept on while you play, your-turn buzz: the same effects as a server game.
    this.effects.localGame.set({ state: this.state, meId: this.localPlayerId });
    this.restore();
    inject(DestroyRef).onDestroy(() => {
      this.effects.localGame.set(null);
      this.shutdown();
    });
  }

  /** The room in play, if any (the offline page offers to resume it). */
  current(): PartyState | null {
    return this.roomCode ? (partyStore.get(this.roomCode) ?? null) : null;
  }

  /**
   * A new game: you host, hints are off (they need the server), and one bot
   * of `level` takes a seat. Any room still open here is closed first.
   */
  newGame(displayName: string, level: BotLevel): SocketAck {
    if (!isBotLevel(level)) return { ok: false, error: 'Pick a bot level.' };
    return this.openRoom(displayName, level);
  }

  /** A new room you host, with one bot of `level` or none (a LAN game). Any room still open here is closed first. */
  protected openRoom(displayName: string, level: BotLevel | null): SocketAck {
    const old = this.current();
    if (old) gameEngine.closeParty(old);
    let party: PartyState | null = null;
    try {
      party = gameEngine.createParty(this.localPlayerId, displayName, 'player');
      party.hintsLocked = true;
      this.roomCode = party.roomCode;
      if (level) gameEngine.addBot(party.roomCode, this.localPlayerId, level);
      this.startPresence();
      gameEngine.publishStateChange(party);
      return { ok: true, roomCode: party.roomCode };
    } catch (err) {
      if (party && partyStore.get(party.roomCode) === party) gameEngine.closeParty(party);
      return { ok: false, error: errorText(err) };
    }
  }

  // ---- GameTransport ----

  connect(): void {
    // Nothing to connect to.
  }

  enterRoom(_roomCode: string): void {
    // One room per tab: the state signal only ever carries it. The screen
    // effects follow this tab's game (a LAN guest's page may have had them).
    this.effects.localGame.set({ state: this.state, meId: this.localPlayerId });
  }

  leaveRoomLocally(_roomCode: string | null): void {
    // The page left; the room stays saved until it ends or is closed.
  }

  acknowledgeNotice(): void {
    this.notice.set(null);
  }

  acknowledgeGameEnded(): void {
    this.gameEnded.set(null);
  }

  acknowledgeBadges(): void {
    // Offline games earn no badges.
  }

  joinParty(roomCode: string): Promise<SocketAck> {
    const party = this.current();
    if (!party || party.roomCode !== roomCode.toUpperCase()) return Promise.resolve({ ok: false, error: NO_ROOM });
    return this.act(() => party);
  }

  startDaily(): Promise<SocketAck> {
    return Promise.resolve({ ok: false, error: NOT_OFFLINE });
  }

  addBot(roomCode: string, level: BotLevel): Promise<SocketAck> {
    return this.act(() => gameEngine.addBot(roomCode, this.localPlayerId, level).party);
  }

  setBoard(roomCode: string, layout: (number | null)[]): Promise<SocketAck> {
    return this.mine(roomCode, 'setBoard', layout);
  }

  setReady(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'setReady');
  }

  setNotReady(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'setNotReady');
  }

  startGame(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'startGame');
  }

  holdAutoStart(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'holdAutoStart');
  }

  callNumber(roomCode: string, number: number): Promise<SocketAck> {
    return this.mine(roomCode, 'callNumber', number);
  }

  restartGame(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'restartGame');
  }

  endGame(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'endGame');
  }

  quitGame(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'quitGame');
  }

  /** Leaving your own offline room ends it: you are the host and the engine. */
  leaveParty(roomCode: string): Promise<SocketAck> {
    return this.mine(roomCode, 'leaveParty');
  }

  kickPlayer(roomCode: string, targetUserId: string): Promise<SocketAck> {
    return this.mine(roomCode, 'kickPlayer', targetUserId);
  }

  /** The few socket events the page and its cards send by name. */
  emitWithAck<T extends Record<string, unknown>>(event: string, payload: T): Promise<SocketAck> {
    const roomCode = String(payload['roomCode'] ?? '');
    switch (event) {
      case 'party:settings':
        return this.mine(roomCode, 'settings', {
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
      case 'party:transferHost':
        return this.act(() => gameEngine.transferHost(roomCode, this.localPlayerId, payload['userId']));
      case 'party:close':
        return this.act(() => {
          gameEngine.closeByHost(roomCode, this.localPlayerId);
        });
      default:
        return Promise.resolve({ ok: false, error: NOT_OFFLINE });
    }
  }

  // ---- inside ----

  /** One game action as your seat. */
  private mine(roomCode: string, op: GuestOp, arg: unknown = null): Promise<SocketAck> {
    return this.act(() => this.perform(this.localPlayerId, roomCode, op, arg));
  }

  /**
   * One game action as `actor`'s seat: your own taps, and a LAN guest's
   * actions (run as the seat its link was given). The engine checks what
   * each seat may do, as it does for the server's sockets.
   */
  protected perform(actor: string, roomCode: string, op: GuestOp, arg: unknown): PartyState | void {
    switch (op) {
      case 'setBoard':
        return gameEngine.setLayout(roomCode, actor, arg as (number | null)[]);
      case 'setReady':
        return gameEngine.setReady(roomCode, actor);
      case 'setNotReady':
        return gameEngine.unsetReady(roomCode, actor);
      case 'startGame':
        return gameEngine.startGame(roomCode, actor);
      case 'holdAutoStart':
        return gameEngine.holdAutoStart(roomCode, actor);
      case 'callNumber':
        return gameEngine.callNumber(roomCode, actor, arg as number);
      case 'restartGame':
        return gameEngine.restartGame(roomCode, actor);
      case 'endGame':
        return gameEngine.endGame(roomCode, actor);
      case 'quitGame':
        return gameEngine.quitGame(roomCode, actor);
      case 'leaveParty':
        // The host's phone is the game: its leaving closes the room for everyone.
        if (actor === this.localPlayerId) return gameEngine.closeParty(gameEngine.requireParty(roomCode));
        return gameEngine.leaveParty(roomCode, actor);
      case 'kickPlayer':
        return gameEngine.kickPlayer(roomCode, actor, arg as string);
      case 'settings':
        return gameEngine.updateSettings(roomCode, actor, arg as RoomSettingsChange);
    }
  }

  /** Runs one engine command, then tells everyone (the page, the bots), like a socket handler. */
  protected act(command: () => PartyState | void, actor = this.localPlayerId): Promise<SocketAck> {
    return Promise.resolve(this.run(command, actor));
  }

  /** {@link act}, answered at once. */
  protected run(command: () => PartyState | void, actor = this.localPlayerId): SocketAck {
    try {
      this.touch(actor);
      const party = command();
      if (party) gameEngine.publishStateChange(party);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  }

  /** A seat is here: keeps it fresh, and brings it back after a restore or a dropped link. */
  protected touch(seat = this.localPlayerId): void {
    if (!this.roomCode) return;
    const party = gameEngine.heartbeat(this.roomCode, seat);
    if (party) gameEngine.publishStateChange(party);
  }

  /** After each change of this tab's room (a LAN host sends each guest its view). */
  protected afterChange(_party: PartyState): void {
    // Nothing else sees a bots game.
  }

  /** After the engine said something to some seats (null: everyone). */
  protected afterNotice(_message: string, _userIds: string[] | null): void {
    // Nobody else to tell in a bots game.
  }

  /** The room is closing (ended by its host, or replaced by a new one). */
  protected afterClosed(): void {
    // Nobody else to tell in a bots game.
  }

  /** Every 10 s while a room is open, after your own seat's heartbeat. */
  protected presenceTick(): void {
    // Only your seat to keep fresh in a bots game.
  }

  private onChange(party: PartyState): void {
    if (party.roomCode !== this.roomCode) return;
    this.state.set(gameEngine.toPublicState(party, this.localPlayerId) as PublicPartyState);
    this.afterChange(party);
    if (party.status === 'finished') {
      this.record(party);
      this.cancelSave();
      clearRoom(this.store);
    } else {
      this.scheduleSave();
    }
  }

  private record(party: PartyState): void {
    const entry: OfflineGameRecord | null = recordOf(party, this.localPlayerId);
    if (entry) appendHistory(this.store, entry);
  }

  /** The saved room comes back exactly as the server restores rooms after a restart, then your seat rejoins it. */
  private restore(): void {
    const party = loadRoom(this.store);
    if (!party) return;
    if (!party.players.has(this.localPlayerId) || party.status === 'finished' || partyStore.get(party.roomCode)) {
      clearRoom(this.store);
      return;
    }
    gameEngine.restoreParty(party);
    this.roomCode = party.roomCode;
    this.startPresence();
    this.touch();
    gameEngine.publishStateChange(party);
  }

  private dropRoom(): void {
    this.roomCode = null;
    this.cancelSave();
    clearRoom(this.store);
    this.stopPresence();
    this.state.set(null);
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.saveNow(), OFFLINE_SAVE_DEBOUNCE_MS);
  }

  private cancelSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }

  private saveNow(): void {
    this.cancelSave();
    const party = this.current();
    if (party && party.status !== 'finished') saveRoom(this.store, party);
  }

  private startPresence(): void {
    if (this.presence) return;
    this.presence = setInterval(() => {
      this.touch();
      this.presenceTick();
    }, PRESENCE_MS);
  }

  private stopPresence(): void {
    if (this.presence) clearInterval(this.presence);
    this.presence = null;
  }

  /** Tests only: the route's injector lives as long as the app. */
  private shutdown(): void {
    this.saveNow();
    this.stopPresence();
    this.win.removeEventListener?.('pagehide', this.flush);
    this.bots.shutdown();
    setGameRecorder(null);
    gameEngine.onStateChange(() => {});
    gameEngine.onNotice(() => {});
    gameEngine.onPartyClosed(() => {});
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong.';
}

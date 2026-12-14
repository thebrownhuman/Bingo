import { Injectable, Signal } from '@angular/core';
import { BotLevel, PublicPartyState, SocketAck } from './models';
import type { BadgesEarned, GameEnded, PartyNotice } from './socket.service';
import { SocketService } from './socket.service';

/** A hotspot game between phones (docs/offline-play.md §3): what the game room shows about the links. */
export interface LanInfo {
  readonly role: 'host' | 'guest';
  /** This room is a hotspot game (a host's phone also runs bots games). */
  readonly active: Signal<boolean>;
  /** Where phones are paired: the host adds phones, a guest scans the host again. */
  readonly pairUrl: string;
  /** A link problem to show over the room, or null. */
  readonly problem: Signal<string | null>;
}

/**
 * What the game-room page talks to: the room's state, and the actions a
 * player takes in it. `SocketService` fills it for games on the server (the
 * default everywhere). The offline routes provide `LocalGameTransport`
 * instead, which runs the shared engine and its bots in this tab.
 *
 * The method names and acks match the socket events, so the page reads the
 * same `{ ok, error }` replies either way.
 */
@Injectable({ providedIn: 'root', useExisting: SocketService })
export abstract class GameTransport {
  /** True for a game played in this tab, with no server. Unset for the server. */
  abstract readonly offline?: boolean;
  /** Where the page goes when you leave the room. Unset means the lobby. */
  abstract readonly homeUrl?: string;
  /** Your seat's id in an offline game. Unset: the signed-in account's id. */
  abstract readonly localPlayerId?: string;
  /** Set for a hotspot game's transports. */
  abstract readonly lan?: LanInfo;

  abstract readonly state: Signal<PublicPartyState | null>;
  abstract readonly connected: Signal<boolean>;
  abstract readonly clockOffset: Signal<number | null>;
  abstract readonly notice: Signal<PartyNotice | null>;
  abstract readonly gameEnded: Signal<GameEnded | null>;
  abstract readonly badgesEarned: Signal<BadgesEarned | null>;

  abstract connect(): void;
  abstract enterRoom(roomCode: string): void;
  abstract leaveRoomLocally(roomCode: string | null): void;
  abstract acknowledgeNotice(): void;
  abstract acknowledgeGameEnded(): void;
  abstract acknowledgeBadges(): void;

  abstract emitWithAck<T extends Record<string, unknown>>(event: string, payload: T): Promise<SocketAck>;
  abstract joinParty(roomCode: string): Promise<SocketAck>;
  abstract startDaily(): Promise<SocketAck>;
  abstract addBot(roomCode: string, level: BotLevel): Promise<SocketAck>;
  abstract setBoard(roomCode: string, layout: (number | null)[]): Promise<SocketAck>;
  abstract setReady(roomCode: string): Promise<SocketAck>;
  abstract setNotReady(roomCode: string): Promise<SocketAck>;
  abstract startGame(roomCode: string): Promise<SocketAck>;
  abstract holdAutoStart(roomCode: string): Promise<SocketAck>;
  abstract callNumber(roomCode: string, number: number): Promise<SocketAck>;
  abstract restartGame(roomCode: string): Promise<SocketAck>;
  abstract endGame(roomCode: string): Promise<SocketAck>;
  abstract quitGame(roomCode: string): Promise<SocketAck>;
  abstract leaveParty(roomCode: string): Promise<SocketAck>;
  abstract kickPlayer(roomCode: string, targetUserId: string): Promise<SocketAck>;
}

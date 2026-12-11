/**
 * In-process `BotSeat`: drives `gameEngine` directly, in the same process as
 * the game. One `InProcessHub` per process fans room changes out to every
 * seat subscribed to that room.
 *
 * The engine has a single `onStateChange` / `onPartyClosed` listener slot,
 * which the socket layer owns in the product. So the hub publishes after
 * every action that goes through it, and `attachToEngine()` (standalone
 * processes only: demo, tests) also forwards the engine's own timer-driven
 * changes (auto-calls, closes). Wiring this into the product needs one small
 * engine hook, see docs/bot-poc.md, phase 2.
 */
import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import type { PartyState } from '../types';
import { BotPublicState, BotSeat } from './bot.adapter';

type Listener = () => void;

export class InProcessHub {
  private readonly listeners = new Map<string, Set<Listener>>();

  /** Tell every seat in this room to look again. A listener that throws never stops the others. */
  publish(roomCode: string): void {
    const set = this.listeners.get(roomCode);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener();
      } catch (err) {
        console.error(`[bot] seat listener failed in ${roomCode}:`, err);
      }
    }
  }

  /** Standalone processes only: the socket layer owns these slots in the product. */
  attachToEngine(): void {
    gameEngine.onStateChange((party: PartyState) => this.publish(party.roomCode));
    gameEngine.onPartyClosed((roomCode) => this.publish(roomCode));
    gameEngine.onPlayerRemoved((roomCode) => this.publish(roomCode));
  }

  /** Subscribed rooms, for leak checks. */
  listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }

  seat(roomCode: string, userId: string): BotSeat {
    return new InProcessSeat(this, roomCode, userId);
  }

  /** @internal */
  addListener(roomCode: string, listener: Listener): () => void {
    let set = this.listeners.get(roomCode);
    if (!set) this.listeners.set(roomCode, (set = new Set()));
    set.add(listener);
    return () => {
      set!.delete(listener);
      if (set!.size === 0 && this.listeners.get(roomCode) === set) this.listeners.delete(roomCode);
    };
  }
}

class InProcessSeat implements BotSeat {
  constructor(private readonly hub: InProcessHub, readonly roomCode: string, readonly userId: string) {}

  private act(fn: () => void): Promise<void> {
    try {
      fn();
    } catch (err) {
      return Promise.reject(err);
    }
    this.hub.publish(this.roomCode);
    return Promise.resolve();
  }

  join(displayName: string): Promise<void> {
    // Bots join as plain players; phase 2 gives them a guest-style seat (no account, no history).
    return this.act(() => gameEngine.joinParty(this.roomCode, this.userId, displayName, 'player'));
  }

  setLayout(layout: number[]): Promise<void> {
    return this.act(() => gameEngine.setLayout(this.roomCode, this.userId, layout));
  }

  ready(): Promise<void> {
    return this.act(() => gameEngine.setReady(this.roomCode, this.userId));
  }

  start(): Promise<void> {
    return this.act(() => gameEngine.startGame(this.roomCode, this.userId));
  }

  call(n: number): Promise<void> {
    return this.act(() => gameEngine.callNumber(this.roomCode, this.userId, n));
  }

  leave(): Promise<void> {
    return this.act(() => {
      const party = partyStore.get(this.roomCode);
      if (!party || !party.players.has(this.userId)) return;
      if (party.status === 'in_progress') gameEngine.quitGame(this.roomCode, this.userId);
      else gameEngine.leaveParty(this.roomCode, this.userId);
    });
  }

  /**
   * The information boundary. Built only from `gameEngine.toPublicState` for
   * this seat's own user id (what this player's socket would receive), then
   * deep-copied so the bot holds no reference into live engine state. The
   * PartyState itself, `party.players` and other players' layouts never
   * leave this class.
   */
  snapshot(): BotPublicState | null {
    const party = partyStore.get(this.roomCode);
    if (!party) return null;
    const view = gameEngine.toPublicState(party, this.userId);
    if (!view.players.some((p) => p.userId === this.userId)) return null;
    return structuredClone(view);
  }

  subscribe(listener: (snapshot: BotPublicState | null) => void): () => void {
    return this.hub.addListener(this.roomCode, () => listener(this.snapshot()));
  }
}

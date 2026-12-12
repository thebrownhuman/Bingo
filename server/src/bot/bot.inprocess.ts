/**
 * In-process `BotSeat`: drives `gameEngine` directly, in the same process as
 * the game. One `InProcessHub` per process fans room changes out to every
 * seat subscribed to that room.
 *
 * Standalone (demo, phase-1 tests) the hub publishes after every action
 * that goes through it, and `attachToEngine()` forwards the engine's own
 * changes (auto-calls, closes). In the product (bot.service.ts) the hub is
 * built with `afterAction`, so a bot's action goes out through
 * `gameEngine.publishStateChange` like a player's: humans get the broadcast
 * and the bots hear it back through the engine's observer list.
 */
import { gameEngine } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import type { BotLevel, PartyState } from '../types';
import { BotPublicState, BotSeat } from './bot.adapter';

type Listener = () => void;

export interface InProcessHubOptions {
  /** Runs after each seat action instead of `publish(roomCode)`. */
  afterAction?: (roomCode: string) => void;
}

export class InProcessHub {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly detachers: (() => void)[] = [];

  constructor(private readonly options: InProcessHubOptions = {}) {}

  /** @internal Called by a seat after each action it takes. */
  afterAction(roomCode: string): void {
    if (this.options.afterAction) this.options.afterAction(roomCode);
    else this.publish(roomCode);
  }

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

  /** Listens to every engine change (as an observer, next to the socket layer). `detach()` undoes it. */
  attachToEngine(): void {
    this.detachers.push(
      gameEngine.subscribe({
        stateChange: (party: PartyState) => this.publish(party.roomCode),
        partyClosed: (roomCode) => this.publish(roomCode),
        playerRemoved: (roomCode) => this.publish(roomCode),
      })
    );
  }

  detach(): void {
    for (const d of this.detachers.splice(0)) d();
  }

  /** Subscribed rooms, for leak checks. */
  listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }

  /** `level` marks the seat as a bot of that level when it joins a room it is not in yet. */
  seat(roomCode: string, userId: string, level?: BotLevel): BotSeat {
    return new InProcessSeat(this, roomCode, userId, level);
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
  constructor(
    private readonly hub: InProcessHub,
    readonly roomCode: string,
    readonly userId: string,
    private readonly level?: BotLevel
  ) {}

  private act(fn: () => void): Promise<void> {
    try {
      fn();
    } catch (err) {
      return Promise.reject(err);
    }
    this.hub.afterAction(this.roomCode);
    return Promise.resolve();
  }

  /** In the product the seat already exists (`gameEngine.addBot`), so this only confirms it. */
  join(displayName: string): Promise<void> {
    return this.act(() => gameEngine.joinParty(this.roomCode, this.userId, displayName, 'player', this.level ? { bot: this.level } : {}));
  }

  setLayout(layout: number[]): Promise<void> {
    return this.act(() => gameEngine.setLayout(this.roomCode, this.userId, layout));
  }

  ready(): Promise<void> {
    return this.act(() => gameEngine.setReady(this.roomCode, this.userId));
  }

  unready(): Promise<void> {
    return this.act(() => gameEngine.unsetReady(this.roomCode, this.userId));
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

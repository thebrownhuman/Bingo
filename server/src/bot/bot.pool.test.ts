import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotPublicState, BotSeat } from './bot.adapter';
import type { PartyStatus } from '../types';
import { BotPool, BotPoolFullError } from './bot.pool';

/** A seat with no engine behind it: the test sets the room state and emits. */
class FakeSeat implements BotSeat {
  status: PartyStatus = 'setup';
  turnUserId: string | null = null;
  calledNumbers: number[] = [];
  private listeners = new Set<(s: BotPublicState | null) => void>();
  constructor(readonly roomCode: string, readonly userId: string) {}
  async join() {}
  async setLayout() {}
  async ready() {}
  async unready() {}
  async start() {}
  async call(n: number) {
    this.calledNumbers.push(n);
    this.turnUserId = 'human';
    this.emit();
  }
  left = 0;
  async leave() {
    this.left++;
  }
  snapshot(): BotPublicState {
    const player = (userId: string) => ({
      userId, displayName: userId, role: 'player' as const, ready: true, connected: true, away: false, linesCompleted: 0, quit: false, guest: false, bot: null,
    });
    return {
      roomCode: this.roomCode,
      adminUserId: 'human',
      status: this.status,
      maxPlayers: 8,
      players: [player('human'), player(this.userId)],
      currentTurnUserId: this.turnUserId,
      calledNumbers: this.calledNumbers,
      calls: [],
      winnerUserIds: [],
      // A running game has a turn deadline; null would mean paused (nobody connected).
      turnEndsAt: this.status === 'in_progress' ? Date.now() + 30_000 : null,
      practice: true,
      serverNow: Date.now(),
      yourLayout: Array.from({ length: 25 }, (_, i) => i + 1),
    };
  }
  subscribe(listener: (s: BotPublicState | null) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit() {
    for (const l of [...this.listeners]) l(this.snapshot());
  }
  get listenerCount() {
    return this.listeners.size;
  }
  /** Game running, bot to move. */
  botsTurn() {
    this.status = 'in_progress';
    this.turnUserId = this.userId;
    this.emit();
  }
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('BotPool', () => {
  it('starts with one warm house bot and nothing active', () => {
    const pool = new BotPool({ seed: 1 });
    expect(pool.metrics()).toMatchObject({ active: 0, idle: 1, size: 1, spawned: 1, peak: 0 });
  });

  it('scales up one bot per game, then back down to the single warm bot', async () => {
    const pool = new BotPool({ seed: 1, thinkMs: [1000, 1000] });
    const seats = Array.from({ length: 10 }, (_, i) => new FakeSeat(`G${i}`, `bot${i}`));
    seats.forEach((seat, i) => pool.acquire(`game${i}`, { seat, level: 'normal' }));
    await flush();
    expect(pool.metrics()).toMatchObject({ active: 10, idle: 1, size: 11, peak: 10, games: 10 });
    for (let i = 0; i < 10; i++) pool.release(`game${i}`);
    expect(pool.metrics()).toMatchObject({ active: 0, idle: 1, size: 1, peak: 10, released: 10, games: 0 });
    // The first acquire reused the warm bot: 1 warm + 10 spawned on demand.
    expect(pool.metrics().spawned).toBe(11);
  });

  it('a game can hold two bots, and release drops both', async () => {
    const pool = new BotPool({ seed: 1 });
    pool.acquire('g', { seat: new FakeSeat('G', 'a'), level: 'easy' });
    pool.acquire('g', { seat: new FakeSeat('G', 'b'), level: 'hard' });
    expect(pool.metrics()).toMatchObject({ active: 2, games: 1 });
    expect(pool.release('g')).toBe(2);
    expect(pool.release('g')).toBe(0);
    expect(pool.metrics()).toMatchObject({ active: 0, size: 1 });
  });

  it('refuses past the cap with a clear error, and accepts again after a release', () => {
    const pool = new BotPool({ seed: 1, maxActive: 3 });
    for (let i = 0; i < 3; i++) pool.acquire(`g${i}`, { seat: new FakeSeat(`G${i}`, `b${i}`), level: 'normal' });
    expect(() => pool.acquire('g3', { seat: new FakeSeat('G3', 'b3'), level: 'normal' })).toThrow(BotPoolFullError);
    expect(() => pool.acquire('g3', { seat: new FakeSeat('G3', 'b3'), level: 'normal' })).toThrow(/busy/);
    expect(pool.metrics()).toMatchObject({ active: 3, refused: 2 });
    pool.release('g0');
    expect(() => pool.acquire('g3', { seat: new FakeSeat('G3', 'b3'), level: 'normal' })).not.toThrow();
  });

  it('a bot thinks, then calls; release mid-think leaves no timer or subscription', async () => {
    const pool = new BotPool({ seed: 1, thinkMs: [1000, 1000] });
    const seats = [new FakeSeat('A', 'a'), new FakeSeat('B', 'b')];
    pool.acquire('ga', { seat: seats[0], level: 'normal' });
    pool.acquire('gb', { seat: seats[1], level: 'hard' });
    await flush();
    seats.forEach((s) => s.botsTurn());
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seats[0].calledNumbers).toHaveLength(1);
    expect(seats[1].calledNumbers).toHaveLength(1);
    seats.forEach((s) => s.botsTurn()); // both to move again: two think timers pending
    expect(vi.getTimerCount()).toBe(2);
    pool.release('ga');
    pool.release('gb');
    expect(vi.getTimerCount()).toBe(0);
    expect(seats.map((s) => s.listenerCount)).toEqual([0, 0]);
    expect(pool.agents()).toHaveLength(0);
  });

  it('releases a game by itself when it finishes', async () => {
    const pool = new BotPool({ seed: 1, thinkMs: [1000, 1000] });
    const seat = new FakeSeat('A', 'a');
    pool.acquire('ga', { seat, level: 'normal' });
    await flush();
    seat.botsTurn();
    seat.status = 'finished';
    seat.emit();
    await flush();
    expect(seat.left).toBe(1); // gave the seat back before releasing
    expect(pool.metrics()).toMatchObject({ active: 0, size: 1, released: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still releases when leaving the seat fails, and logs it', async () => {
    const log = vi.fn();
    const pool = new BotPool({ seed: 1, thinkMs: [1000, 1000], log });
    const seat = new FakeSeat('A', 'a');
    seat.leave = async () => {
      throw new Error('room gone');
    };
    pool.acquire('ga', { seat, level: 'normal' });
    await flush();
    seat.status = 'finished';
    seat.emit();
    await flush();
    expect(pool.metrics()).toMatchObject({ active: 0, released: 1 });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('could not leave ga: room gone'));
  });

  it('shutdown stops everything, drops the warm bot and refuses new work', async () => {
    const pool = new BotPool({ seed: 1, thinkMs: [1000, 1000] });
    const seat = new FakeSeat('A', 'a');
    pool.acquire('ga', { seat, level: 'normal' });
    await flush();
    seat.botsTurn();
    expect(vi.getTimerCount()).toBe(1);
    pool.shutdown();
    expect(vi.getTimerCount()).toBe(0);
    expect(pool.metrics()).toMatchObject({ active: 0, idle: 0, size: 0 });
    expect(() => pool.acquire('gb', { seat: new FakeSeat('B', 'b'), level: 'easy' })).toThrow(/shut down/);
  });
});

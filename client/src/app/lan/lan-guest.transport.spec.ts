import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { gameEngine, partyStore } from '@bingo/shared';
import { BROWSER_WINDOW } from '../core/browser-window';
import { GameEffectsService } from '../core/game-effects.service';
import { LocalGameTransport, OFFLINE_STORAGE } from '../offline/local-game.transport';
import { LanGuestTransport, LAN_GUEST_KEY } from './lan-guest.transport';
import { LanHostTransport } from './lan-host.transport';

const BOARD = Array.from({ length: 25 }, (_, i) => i + 1);

class MemoryStore {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('LanGuestTransport', () => {
  let hostInjector: EnvironmentInjector;
  let guestInjector: EnvironmentInjector | null;
  let host: LanHostTransport;
  let guestStore: MemoryStore;
  let navigated: string[];

  /** The guest's page (a reload makes a new one, with the same storage). */
  function openGuest(): LanGuestTransport {
    guestInjector?.destroy();
    guestInjector = createEnvironmentInjector(
      [LanGuestTransport, { provide: OFFLINE_STORAGE, useValue: guestStore }],
      TestBed.inject(EnvironmentInjector),
    );
    return guestInjector.get(LanGuestTransport);
  }

  /** Pairs the guest with the host phone by codes, as the two screens would. */
  async function join(guest: LanGuestTransport, name = 'Ben'): Promise<void> {
    const slot = await host.addPhone();
    const reply = await guest.pair(slot.offerCode()!, name);
    await host.acceptReply(slot, reply);
    await until(() => guest.joined() !== null || guest.farewell() !== null);
  }

  beforeEach(() => {
    guestStore = new MemoryStore();
    guestInjector = null;
    navigated = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: OFFLINE_STORAGE, useValue: new MemoryStore() },
        { provide: BROWSER_WINDOW, useValue: { addEventListener: () => {}, removeEventListener: () => {} } },
        { provide: GameEffectsService, useValue: { localGame: { set: () => {} } } },
      ],
    });
    spyOn(TestBed.inject(Router), 'navigateByUrl').and.callFake((url) => {
      navigated.push(String(url));
      return Promise.resolve(true);
    });
    hostInjector = createEnvironmentInjector(
      [LanHostTransport, { provide: LocalGameTransport, useExisting: LanHostTransport }],
      TestBed.inject(EnvironmentInjector),
    );
    host = hostInjector.get(LanHostTransport);
    host.newLanGame('Ava');
  });

  afterEach(() => {
    guestInjector?.destroy();
    hostInjector.destroy();
    for (const party of partyStore.all()) gameEngine.closeParty(party);
    gameEngine.stopAllTimers();
    partyStore.clear();
  });

  it('is an offline guest that goes back to the offline page', () => {
    const guest = openGuest();
    expect(guest.offline).toBeTrue();
    expect(guest.homeUrl).toBe('/offline');
    expect(guest.lan.role).toBe('guest');
    expect(guest.lan.active()).toBeFalse();
    expect(guest.connected()).toBeFalse();
  });

  it('joins the host phone\'s room with a seat of its own and renders what it is sent', async () => {
    const guest = openGuest();
    await join(guest);
    const room = host.state()!.roomCode;
    expect(guest.joined()).toBe(room);
    expect(guest.localPlayerId).toMatch(/^lan-/);
    expect(guest.state()!.players.map((p) => p.displayName)).toEqual(['Ava', 'Ben']);
    expect(guest.connected()).toBeTrue();
    expect(guest.clockOffset()).not.toBeNull();
    expect(guest.lan.active()).toBeTrue();
    expect(JSON.parse(guestStore.getItem(LAN_GUEST_KEY)!)).toEqual(jasmine.objectContaining({ room, seat: guest.localPlayerId }));
    expect((await guest.joinParty(room)).ok).toBeTrue();
    expect((await guest.joinParty('ZZZZ')).ok).toBeFalse();
  });

  it('sends its taps to the host and gets the engine\'s answers back', async () => {
    const guest = openGuest();
    await join(guest);
    const room = guest.joined()!;
    expect(await guest.setBoard(room, BOARD)).toEqual({ ok: true });
    await until(() => guest.state()!.yourLayout[0] === 1);
    const ack = await guest.kickPlayer(room, host.localPlayerId);
    expect(ack.ok).toBeFalse();
    expect(ack.error).toBeTruthy();
    expect((await guest.addBot(room, 'easy')).ok).toBeFalse();
    expect((await guest.emitWithAck('party:close', { roomCode: room })).ok).toBeFalse();
  });

  it('fails actions at once while it has no link', async () => {
    const guest = openGuest();
    const ack = await guest.setReady('ABCD');
    expect(ack.ok).toBeFalse();
    expect(ack.error).toContain("host's phone");
  });

  it('takes its seat back after the link drops', async () => {
    let guest = openGuest();
    await join(guest);
    const seat = guest.localPlayerId;
    // The guest's page reloads: the link is gone, the token is not.
    guest = openGuest();
    expect(guest.connected()).toBeFalse();
    await until(() => host.lan.problem() !== null);
    await join(guest);
    expect(guest.localPlayerId).toBe(seat);
    expect(host.state()!.players.length).toBe(2);
    await until(() => host.lan.problem() === null);
  });

  it('says why when the host removes it, and forgets the seat', async () => {
    const guest = openGuest();
    await join(guest);
    await host.kickPlayer(guest.joined()!, guest.localPlayerId!);
    await until(() => guest.farewell() !== null);
    expect(guest.farewell()!.reason).toBe('kicked');
    expect(guest.state()).toBeNull();
    expect(guest.lan.active()).toBeFalse();
    expect(guestStore.getItem(LAN_GUEST_KEY)).toBeNull();
    expect(navigated).toEqual(['/offline/join']);
  });

  it('leaves quietly when it asked to leave: the room page goes home, not back to pairing', async () => {
    const guest = openGuest();
    await join(guest);
    const room = guest.joined()!;
    const ack = await guest.leaveParty(room);
    expect(ack.ok).toBeTrue();
    await until(() => guest.lan.active() === false);
    await new Promise((r) => setTimeout(r, 50));
    expect(guest.farewell()).toBeNull();
    expect(navigated).toEqual([]);
    expect(guestStore.getItem(LAN_GUEST_KEY)).toBeNull();
    expect(host.current()!.players.size).toBe(1);
  });

  it('shows a lost link as a problem and freezes the board', async () => {
    const guest = openGuest();
    await join(guest);
    hostInjector.destroy();
    await until(() => !guest.connected());
    expect(guest.lan.problem()).toContain("host's phone");
    expect(guest.state()).not.toBeNull();
    hostInjector = createEnvironmentInjector([LanHostTransport], TestBed.inject(EnvironmentInjector));
  });
});

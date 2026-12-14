import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { gameEngine, partyStore } from '@bingo/shared';
import { BROWSER_WINDOW } from '../core/browser-window';
import { GameEffectsService } from '../core/game-effects.service';
import { LocalGameTransport, OFFLINE_STORAGE } from '../offline/local-game.transport';
import { LanHostTransport, LAN_HOST_KEY, MAX_LAN_PHONES } from './lan-host.transport';
import { LanLink } from './lan-link';
import { parseToGuest, ToGuest, ToHost } from './lan-protocol';

const BOARD = Array.from({ length: 25 }, (_, i) => i + 1);
const REVERSED = [...BOARD].reverse();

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

/** A guest's phone, as the host sees it from the other end of a link. */
class Phone {
  readonly link = new LanLink<ToGuest, ToHost>(parseToGuest);
  readonly got: ToGuest[] = [];
  private nextId = 1;
  constructor() {
    this.link.onMessage = (m) => this.got.push(m);
  }
  last<T extends ToGuest['t']>(t: T): Extract<ToGuest, { t: T }> | undefined {
    return [...this.got].reverse().find((m) => m.t === t) as Extract<ToGuest, { t: T }> | undefined;
  }
  get state() {
    return this.last('state')?.state as (ReturnType<typeof gameEngine.toPublicState> | undefined);
  }
  /** Sends one action and waits for the host's answer. */
  async do(op: string, arg: unknown = null, extra: Record<string, unknown> = {}) {
    const id = this.nextId++;
    this.link.send({ t: 'do', id, op, arg, ...extra } as unknown as ToHost);
    await until(() => this.got.some((m) => m.t === 'ack' && m.id === id));
    return (this.got.find((m) => m.t === 'ack' && m.id === id) as Extract<ToGuest, { t: 'ack' }>).ack;
  }
}

describe('LanHostTransport', () => {
  let store: MemoryStore;
  let injector: EnvironmentInjector | null;
  let phones: Phone[];

  function open(): LanHostTransport {
    injector?.destroy();
    injector = createEnvironmentInjector(
      [LanHostTransport, { provide: LocalGameTransport, useExisting: LanHostTransport }],
      TestBed.inject(EnvironmentInjector),
    );
    return injector.get(LanHostTransport);
  }

  /** Pairs a new phone by codes, as the two screens would, and says hello. */
  async function pair(host: LanHostTransport, name: string, rejoin?: { seat: string; token: string }): Promise<Phone> {
    const phone = new Phone();
    phones.push(phone);
    const slot = await host.addPhone();
    const reply = await phone.link.answer(slot.offerCode()!);
    await host.acceptReply(slot, reply);
    await until(() => phone.link.status() === 'open');
    phone.link.send({ t: 'hello', name, rejoin: rejoin ?? null });
    await until(() => phone.got.some((m) => m.t === 'welcome' || m.t === 'bye'));
    await until(() => phone.got.some((m) => m.t === 'bye') || !!phone.state);
    return phone;
  }

  beforeEach(() => {
    store = new MemoryStore();
    injector = null;
    phones = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: OFFLINE_STORAGE, useValue: store },
        { provide: BROWSER_WINDOW, useValue: { addEventListener: () => {}, removeEventListener: () => {} } },
        { provide: GameEffectsService, useValue: { localGame: { set: () => {} } } },
      ],
    });
  });

  afterEach(() => {
    for (const p of phones) p.link.close();
    injector?.destroy();
    for (const party of partyStore.all()) gameEngine.closeParty(party);
    gameEngine.stopAllTimers();
    partyStore.clear();
  });

  it('hosts a hotspot room: you alone, 8 seats, hints off, no bots', () => {
    const host = open();
    expect(host.lan.active()).toBeFalse();
    const ack = host.newLanGame('Ava');
    expect(ack.ok).toBeTrue();
    const s = host.state()!;
    expect(s.players.map((p) => p.displayName)).toEqual(['Ava']);
    expect(s.maxPlayers).toBe(8);
    expect(s.practice).toBeFalse();
    expect(partyStore.get(s.roomCode)?.hintsLocked).toBeTrue();
    expect(host.lan.active()).toBeTrue();
    expect(MAX_LAN_PHONES).toBe(7);
  });

  it('seats a paired phone and sends it its own view of the room, never your board', async () => {
    const host = open();
    host.newLanGame('Ava');
    await host.setBoard(host.state()!.roomCode, BOARD);
    const ben = await pair(host, 'Ben');
    const welcome = ben.last('welcome')!;
    expect(welcome.seat).toMatch(/^lan-/);
    expect(welcome.room).toBe(host.state()!.roomCode);
    expect(ben.state!.players.map((p) => p.displayName)).toEqual(['Ava', 'Ben']);
    expect(ben.state!.yourLayout.every((c) => c === null)).toBeTrue();
    expect(JSON.stringify(ben.got)).not.toContain(JSON.stringify(BOARD));
    // Its own board comes back to it, and only to it.
    expect((await ben.do('setBoard', REVERSED)).ok).toBeTrue();
    await until(() => ben.state!.yourLayout[0] === 25);
    expect(host.state()!.yourLayout).toEqual(BOARD);
    expect(JSON.stringify(host.state())).not.toContain(JSON.stringify(REVERSED));
  });

  it('runs a phone\'s actions as its own seat only', async () => {
    const host = open();
    host.newLanGame('Ava');
    const ben = await pair(host, 'Ben');
    const cara = await pair(host, 'Cara');
    const benSeat = ben.last('welcome')!.seat;
    const caraSeat = cara.last('welcome')!.seat;
    // Naming another seat changes nothing: the action is Ben's.
    expect((await ben.do('setReady', null, { as: caraSeat, userId: caraSeat })).ok).toBeFalse();
    expect(partyStore.get(host.state()!.roomCode)!.players.get(caraSeat)!.ready).toBeFalse();
    // Only the host may remove players, and nobody may remove the host's phone.
    expect((await ben.do('kickPlayer', caraSeat)).error).toContain('Only the host');
    expect((await ben.do('setBoard', BOARD)).ok).toBeTrue();
    expect((await ben.do('setReady')).ok).toBeTrue();
    expect(partyStore.get(host.state()!.roomCode)!.players.get(benSeat)!.ready).toBeTrue();
    // Messages a guest may never send are dropped unanswered.
    ben.link.send({ t: 'do', id: 99, op: 'transferHost', arg: benSeat } as unknown as ToHost);
    await new Promise((r) => setTimeout(r, 200));
    expect(ben.got.some((m) => m.t === 'ack' && m.id === 99)).toBeFalse();
    expect(host.state()!.adminUserId).toBe(host.localPlayerId);
  });

  it('plays a whole game with a phone and tells it when it is over', async () => {
    const host = open();
    host.newLanGame('Ava');
    const code = host.state()!.roomCode;
    const ben = await pair(host, 'Ben');
    await ben.do('setBoard', REVERSED);
    await ben.do('setReady');
    await host.setBoard(code, BOARD);
    await host.setReady(code);
    expect((await host.startGame(code)).ok).toBeTrue();
    await until(() => ben.state!.status === 'in_progress');
    // Take turns until someone wins.
    for (let i = 0; i < 25 && host.state()!.status === 'in_progress'; i++) {
      const s = host.state()!;
      const next = BOARD.find((n) => !s.calledNumbers.includes(n))!;
      if (s.currentTurnUserId === host.localPlayerId) expect((await host.callNumber(code, next)).ok).toBeTrue();
      else expect((await ben.do('callNumber', next)).ok).toBeTrue();
    }
    await until(() => ben.state!.status === 'finished');
    expect(ben.state!.winnerUserIds.length).toBeGreaterThan(0);
  });

  it('keeps a dropped phone\'s seat and gives it back to the same phone', async () => {
    const host = open();
    host.newLanGame('Ava');
    const code = host.state()!.roomCode;
    const ben = await pair(host, 'Ben');
    const { seat, token } = ben.last('welcome')!;
    ben.link.close();
    await until(() => host.state()!.players.find((p) => p.userId === seat)!.connected === false);
    expect(host.lan.problem()).toContain('Ben');
    // A wrong token gets a new seat, not Ben's.
    const impostor = await pair(host, 'Ben', { seat, token: 'guess' });
    expect(impostor.last('welcome')!.seat).not.toBe(seat);
    // The real token takes the seat back.
    const back = await pair(host, 'Ben', { seat, token });
    expect(back.last('welcome')).toEqual({ t: 'welcome', seat, token, room: code });
    await until(() => host.state()!.players.find((p) => p.userId === seat)!.connected);
    expect(host.lan.problem()).toBeNull();
    expect(host.state()!.players.filter((p) => p.displayName.startsWith('Ben')).length).toBe(2);
  });

  it('gives seats back after this phone reloads mid-game', async () => {
    let host = open();
    host.newLanGame('Ava');
    const code = host.state()!.roomCode;
    const ben = await pair(host, 'Ben');
    const { seat, token } = ben.last('welcome')!;
    await ben.do('setBoard', REVERSED);
    await ben.do('setReady');
    await host.setBoard(code, BOARD);
    await host.setReady(code);
    await host.startGame(code);
    // The page reloads: the engine's memory is gone, the snapshot is not.
    injector!.destroy();
    injector = null;
    for (const party of partyStore.all()) gameEngine.closeParty(party);
    gameEngine.stopAllTimers();
    partyStore.clear();
    expect(store.getItem(LAN_HOST_KEY)).toContain(seat);
    host = open();
    expect(host.state()?.status).toBe('in_progress');
    expect(host.lan.active()).toBeTrue();
    const back = await pair(host, 'Ben', { seat, token });
    expect(back.last('welcome')!.seat).toBe(seat);
    expect(back.state!.yourLayout).toEqual(REVERSED);
  });

  it('turns away a new phone once the game has started', async () => {
    const host = open();
    host.newLanGame('Ava');
    const code = host.state()!.roomCode;
    const ben = await pair(host, 'Ben');
    await ben.do('setBoard', REVERSED);
    await ben.do('setReady');
    await host.setBoard(code, BOARD);
    await host.setReady(code);
    await host.startGame(code);
    const late = await pair(host, 'Dan');
    expect(late.last('bye')?.reason).toBe('refused');
  });

  it('tells a removed phone, and every phone when the room closes', async () => {
    const host = open();
    host.newLanGame('Ava');
    const code = host.state()!.roomCode;
    const ben = await pair(host, 'Ben');
    const cara = await pair(host, 'Cara');
    expect((await host.kickPlayer(code, ben.last('welcome')!.seat)).ok).toBeTrue();
    await until(() => !!ben.last('bye'));
    expect(ben.last('bye')!.reason).toBe('kicked');
    expect(host.peers().length).toBe(1);
    await host.leaveParty(code);
    await until(() => !!cara.last('bye'));
    expect(cara.last('bye')!.reason).toBe('closed');
    expect(host.peers()).toEqual([]);
    expect(store.getItem(LAN_HOST_KEY)).toBeNull();
    expect(host.lan.active()).toBeFalse();
  });

  it('a phone that leaves gets its seat dropped and its link closed', async () => {
    const host = open();
    host.newLanGame('Ava');
    const ben = await pair(host, 'Ben');
    expect((await ben.do('leaveParty')).ok).toBeTrue();
    await until(() => ben.last('bye')?.reason === 'left');
    expect(host.state()!.players.length).toBe(1);
    expect(host.peers()).toEqual([]);
  });

  it('only pairs phones for a hotspot room it hosts, up to the seats left', async () => {
    const host = open();
    await expectAsync(host.addPhone()).toBeRejected();
    host.newGame('Ava', 'easy');
    await expectAsync(host.addPhone()).toBeRejected();
    host.newLanGame('Ava');
    const slots = [];
    for (let i = 0; i < MAX_LAN_PHONES; i++) slots.push(await host.addPhone());
    await expectAsync(host.addPhone()).toBeRejected();
    host.cancelPhone(slots[0]);
    expect(host.peers().length).toBe(MAX_LAN_PHONES - 1);
  });
});

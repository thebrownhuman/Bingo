import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { gameEngine, partyStore, setGodModeCheck } from '@bingo/shared';
import { BROWSER_WINDOW } from '../core/browser-window';
import { GameEffectsService } from '../core/game-effects.service';
import { LocalGameTransport, OFFLINE_SAVE_DEBOUNCE_MS, OFFLINE_STORAGE } from './local-game.transport';
import { loadHistory, OFFLINE_ROOM_KEY } from './offline-store';

/** A full board: 1 to 25 in order. */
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

describe('LocalGameTransport', () => {
  let store: MemoryStore;
  let injector: EnvironmentInjector | null;

  /** A fresh transport, as a page load makes one (the route's injector). */
  function open(): LocalGameTransport {
    injector?.destroy();
    injector = createEnvironmentInjector([LocalGameTransport], TestBed.inject(EnvironmentInjector));
    return injector.get(LocalGameTransport);
  }

  beforeEach(() => {
    store = new MemoryStore();
    injector = null;
    TestBed.configureTestingModule({
      providers: [
        { provide: OFFLINE_STORAGE, useValue: store },
        { provide: BROWSER_WINDOW, useValue: { addEventListener: () => {}, removeEventListener: () => {} } },
        { provide: GameEffectsService, useValue: { localGame: { set: () => {} } } },
      ],
    });
  });

  afterEach(() => {
    setGodModeCheck(() => false);
    injector?.destroy();
    for (const party of partyStore.all()) gameEngine.closeParty(party);
    gameEngine.stopAllTimers();
    partyStore.clear();
  });

  it('is an offline transport that returns to the offline page, with a local- seat', () => {
    const t = open();
    expect(t.offline).toBeTrue();
    expect(t.homeUrl).toBe('/offline');
    expect(t.localPlayerId).toMatch(/^local-/);
    expect(t.connected()).toBeTrue();
    expect(t.clockOffset()).toBe(0);
  });

  it('starts a game you host against one bot, with hints off', () => {
    const t = open();
    const ack = t.newGame('Ava', 'easy');
    expect(ack.ok).toBeTrue();
    const code = ack['roomCode'] as string;
    const s = t.state()!;
    expect(s.roomCode).toBe(code);
    expect(s.adminUserId).toBe(t.localPlayerId);
    expect(s.players.map((p) => p.displayName)).toEqual(['Ava', jasmine.stringMatching(/^Bot/)]);
    expect(s.players[1].bot?.level).toBe('easy');
    expect(s.practice).toBeTrue();
    expect(partyStore.get(code)?.hintsLocked).toBeTrue();
  });

  it('never deals God mode, even if a check was left on', async () => {
    setGodModeCheck(() => true);
    const t = open();
    const code = t.newGame('Ava', 'easy')['roomCode'] as string;
    await t.setBoard(code, BOARD);
    await t.setReady(code);
    expect((await t.startGame(code)).ok).toBeTrue();
    expect(t.state()!.status).toBe('in_progress');
    expect(t.state()!.yourGodMode).toBeUndefined();
    expect(t.state()!.yourSwapLog).toBeUndefined();
    expect(t.state()!.yourSuggestion).toBeUndefined();
  });

  it('refuses an unknown bot level', () => {
    expect(open().newGame('Ava', 'god' as never).ok).toBeFalse();
  });

  it('runs commands as your seat and turns engine errors into failed acks', async () => {
    const t = open();
    const code = t.newGame('Ava', 'easy')['roomCode'] as string;
    expect((await t.setReady(code)).ok).toBeFalse();
    expect((await t.setBoard(code, BOARD)).ok).toBeTrue();
    expect(t.state()!.yourLayout).toEqual(BOARD);
    expect((await t.setReady(code)).ok).toBeTrue();
    expect(t.state()!.players[0].ready).toBeTrue();
    expect(await t.callNumber(code, 5)).toEqual({ ok: false, error: jasmine.any(String) });
  });

  it('adds bots and changes settings through the named events', async () => {
    const t = open();
    const code = t.newGame('Ava', 'easy')['roomCode'] as string;
    expect((await t.addBot(code, 'hard')).ok).toBeTrue();
    expect(t.state()!.players.length).toBe(3);
    expect((await t.emitWithAck('party:settings', { roomCode: code, turnSeconds: 30 })).ok).toBeTrue();
    expect(t.state()!.settings?.turnSeconds).toBe(30);
    expect(await t.emitWithAck('party:invite', { roomCode: code })).toEqual({ ok: false, error: jasmine.any(String) });
    expect((await t.startDaily()).ok).toBeFalse();
  });

  it('only joins its own room', async () => {
    const t = open();
    const code = t.newGame('Ava', 'easy')['roomCode'] as string;
    expect((await t.joinParty(code.toLowerCase())).ok).toBeTrue();
    expect((await t.joinParty('ZZZZ')).ok).toBeFalse();
  });

  it('saves the room a moment after a change and brings it back on the next load', fakeAsync(() => {
    const t = open();
    const code = t.newGame('Ava', 'easy')['roomCode'] as string;
    void t.setBoard(code, BOARD);
    void t.setReady(code);
    expect(store.getItem(OFFLINE_ROOM_KEY)).toBeNull();
    tick(OFFLINE_SAVE_DEBOUNCE_MS);
    expect(store.getItem(OFFLINE_ROOM_KEY)).not.toBeNull();

    // A reload: the tab's engine starts empty, the saved room comes back.
    injector!.destroy();
    injector = null;
    gameEngine.stopAllTimers();
    partyStore.clear();
    const again = open();
    expect(again.state()?.roomCode).toBe(code);
    const me = again.state()!.players.find((p) => p.userId === again.localPlayerId)!;
    expect(me.connected).toBeTrue();
    expect(me.ready).toBeTrue();
    expect(again.state()!.yourLayout).toEqual(BOARD);
    gameEngine.stopAllTimers();
  }));

  it('keeps a finished game in the offline history and drops the saved room', fakeAsync(() => {
    const t = open();
    const code = t.newGame('Ava', 'easy')['roomCode'] as string;
    tick(OFFLINE_SAVE_DEBOUNCE_MS);
    const party = partyStore.get(code)!;
    gameEngine.finishGame(party, [t.localPlayerId]);
    gameEngine.publishStateChange(party);
    expect(t.state()?.status).toBe('finished');
    expect(store.getItem(OFFLINE_ROOM_KEY)).toBeNull();
    const [entry] = loadHistory(store);
    expect(entry).toEqual(jasmine.objectContaining({ offline: true, roomCode: code, you: t.localPlayerId, winnerUserIds: [t.localPlayerId] }));
    // Seen again: still one entry.
    gameEngine.publishStateChange(party);
    expect(loadHistory(store).length).toBe(1);
    gameEngine.stopAllTimers();
  }));

  it('leaving closes the room and forgets it', async () => {
    const t = open();
    const code = t.newGame('Ava', 'easy')['roomCode'] as string;
    expect((await t.leaveParty(code)).ok).toBeTrue();
    expect(partyStore.get(code)).toBeUndefined();
    expect(t.state()).toBeNull();
    expect(t.current()).toBeNull();
  });

  it('a new game closes the one still open', () => {
    const t = open();
    const first = t.newGame('Ava', 'easy')['roomCode'] as string;
    const second = t.newGame('Ava', 'normal')['roomCode'] as string;
    expect(partyStore.get(first)).toBeUndefined();
    expect(t.state()?.roomCode).toBe(second);
  });
});

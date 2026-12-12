import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import { BotDriver, DEFAULT_TIMING, IDLE_SETUP_BOTS_MS, JOIN_ERROR, configureTiming, gameEngine } from './game.engine';
import { GUEST_BOT_NAME_ERROR, GUEST_KICKED_ERROR, GUEST_NAME_TAKEN_ERROR, deviceKey, newGuestId } from '../guest/guest.identity';
import { partyStore } from '../party/party.store';
import { PartyState } from '../types';

/**
 * Party follow-ups: kicked guests stay out, names never clash, a room plays
 * on when its only account leaves, bots stay for the rematch and idle bots
 * give their slots back.
 */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);

const closed = vi.fn();
const removed = vi.fn();
const notices = vi.fn();

/** A bot driver that records attaches; `playing` is what isPlaying reports. */
const playing = new Set<string>();
const driver: BotDriver = {
  assertCapacity: () => {},
  attach: (roomCode, userId) => {
    playing.add(`${roomCode}:${userId}`);
  },
  isPlaying: (roomCode, userId) => playing.has(`${roomCode}:${userId}`),
};
let detachDriver: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  closed.mockReset();
  removed.mockReset();
  notices.mockReset();
  playing.clear();
  gameEngine.onPartyClosed(closed);
  gameEngine.onPlayerRemoved(removed);
  gameEngine.onNotice(notices);
  gameEngine.onStateChange(() => {});
  detachDriver = gameEngine.setBotDriver(driver);
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  detachDriver();
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

function hostParty(hostId = 'host', name = 'Host'): PartyState {
  return gameEngine.createParty(hostId, name, 'admin');
}

function addGuest(party: PartyState, name: string, device: string | null = null): string {
  const id = newGuestId();
  gameEngine.joinParty(party.roomCode, id, name, 'player', { guest: true, deviceKey: device === null ? null : deviceKey(device) });
  return id;
}

function readyAll(party: PartyState): void {
  for (const id of party.players.keys()) {
    gameEngine.setLayout(party.roomCode, id, IDENTITY);
    gameEngine.setReady(party.roomCode, id);
  }
}

function start(party: PartyState): void {
  readyAll(party);
  gameEngine.startGame(party.roomCode, party.adminUserId);
}

function names(party: PartyState): string[] {
  return [...party.players.values()].map((p) => p.displayName);
}

describe('a kicked guest stays out of the room', () => {
  it('is refused by pass id and by browser, with a fresh pass and any name', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor', 'device-a');
    gameEngine.kickPlayer(party.roomCode, 'host', guestId);
    expect(party.players.has(guestId)).toBe(false);

    // The same pass (a reload).
    expect(() => gameEngine.joinParty(party.roomCode, guestId, 'Visitor', 'player', { guest: true, deviceKey: deviceKey('device-a') })).toThrow(
      GUEST_KICKED_ERROR
    );
    // A fresh pass from the same browser, under a new name.
    expect(() => addGuest(party, 'Someone Else', 'device-a')).toThrow(GUEST_KICKED_ERROR);
    // Another browser is a new guest.
    expect(() => addGuest(party, 'Other', 'device-b')).not.toThrow();
  });

  it('a pass with no device id is still refused by its pass id', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor');
    gameEngine.kickPlayer(party.roomCode, 'host', guestId);
    expect(party.kickedGuests.deviceKeys.size).toBe(0);
    expect(() => gameEngine.joinParty(party.roomCode, guestId, 'Visitor', 'player', { guest: true })).toThrow(GUEST_KICKED_ERROR);
  });

  it('a guest kicked mid-game stays out after the game ends and the room is back in setup', () => {
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'amy', 'Amy', 'player');
    const guestId = addGuest(party, 'Visitor', 'device-a');
    start(party);
    gameEngine.kickPlayer(party.roomCode, 'host', guestId);
    gameEngine.endGame(party.roomCode, 'host');
    expect(party.status).toBe('setup');
    expect(() => addGuest(party, 'Visitor', 'device-a')).toThrow(GUEST_KICKED_ERROR);
    expect(() => gameEngine.joinParty(party.roomCode, guestId, 'Visitor', 'player', { guest: true })).toThrow(GUEST_KICKED_ERROR);
  });

  it('kicking an account adds nothing to the guest list (accounts follow the existing rules)', () => {
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'amy', 'Amy', 'player');
    gameEngine.kickPlayer(party.roomCode, 'host', 'amy');
    expect(party.kickedGuests.guestIds.size).toBe(0);
    expect(() => gameEngine.joinParty(party.roomCode, 'amy', 'Amy', 'player')).not.toThrow();
  });

  it('a refused kick on the results screen bans nobody; the guest rejoins on its pass after Play again', () => {
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'amy', 'Amy', 'player');
    const guestId = addGuest(party, 'Visitor', 'device-a');
    start(party);
    for (let n = 1; party.status === 'in_progress'; n++) {
      gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    }
    expect(party.status).toBe('finished');
    const before = party.lastHumanActivityAt;
    vi.advanceTimersByTime(1_000);

    expect(() => gameEngine.kickPlayer(party.roomCode, 'host', guestId)).toThrow('There is nobody to remove right now.');
    expect(party.kickedGuests.guestIds.size).toBe(0);
    expect(party.kickedGuests.deviceKeys.size).toBe(0);
    expect(party.lastHumanActivityAt).toBe(before);

    gameEngine.leaveParty(party.roomCode, guestId);
    gameEngine.restartGame(party.roomCode, 'host');
    expect(party.status).toBe('setup');
    gameEngine.joinParty(party.roomCode, guestId, 'Visitor', 'player', { guest: true, deviceKey: deviceKey('device-a') });
    expect(party.players.has(guestId)).toBe(true);
  });

  it('a refused kick of a guest who already quit mid-game bans nobody', () => {
    const party = hostParty();
    gameEngine.joinParty(party.roomCode, 'amy', 'Amy', 'player');
    const guestId = addGuest(party, 'Visitor', 'device-a');
    start(party);
    gameEngine.quitGame(party.roomCode, guestId);

    expect(() => gameEngine.kickPlayer(party.roomCode, 'host', guestId)).toThrow('That player already left the game.');
    expect(party.kickedGuests.guestIds.size).toBe(0);
    expect(party.kickedGuests.deviceKeys.size).toBe(0);

    gameEngine.endGame(party.roomCode, 'host');
    expect(party.status).toBe('setup');
    expect(() =>
      gameEngine.joinParty(party.roomCode, guestId, 'Visitor', 'player', { guest: true, deviceKey: deviceKey('device-a') })
    ).not.toThrow();
  });

  it('the device id is stored hashed, never as given', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Visitor', 'device-a');
    const key = party.players.get(guestId)!.deviceKey!;
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(key).not.toContain('device-a');
  });
});

describe('names never clash', () => {
  it("a guest cannot take another guest's name, any case or spacing", () => {
    const party = hostParty();
    addGuest(party, 'Sam');
    expect(() => addGuest(party, 'sam')).toThrow(GUEST_NAME_TAKEN_ERROR);
    expect(() => addGuest(party, '  SAM ')).toThrow(GUEST_NAME_TAKEN_ERROR);
  });

  it('a pass whose name only an account took since is seated as "(guest)" and told, not locked out', () => {
    const party = hostParty('host', 'Sam');
    const guestId = addGuest(party, 'sam');
    expect(party.players.get(guestId)!.displayName).toBe('sam (guest)');
    expect(notices).toHaveBeenCalledWith(party.roomCode, expect.stringContaining('"sam (guest)"'), [guestId]);
    const lower = names(party).map((n) => n.trim().toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
  });

  it('a renamed guest whose seat lapsed in setup rejoins on the same pass as "(guest)"', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Sam');
    gameEngine.joinParty(party.roomCode, 'sam-account', 'Sam', 'player');
    expect(party.players.get(guestId)!.displayName).toBe('Sam (guest)');
    gameEngine.leaveParty(party.roomCode, guestId);
    expect(party.players.has(guestId)).toBe(false);
    notices.mockReset();

    // Same pass, same pass name "Sam": taken by the account, so the seat is "Sam (guest)" again.
    gameEngine.joinParty(party.roomCode, guestId, 'Sam', 'player', { guest: true });
    expect(party.players.get(guestId)!.displayName).toBe('Sam (guest)');
    expect(notices).toHaveBeenCalledWith(party.roomCode, expect.stringContaining('"Sam (guest)"'), [guestId]);
    expect(party.players.get('sam-account')!.displayName).toBe('Sam');
  });

  it('a guest cannot pick a bot-style name', () => {
    const party = hostParty();
    expect(() => addGuest(party, 'Bot 3')).toThrow(GUEST_BOT_NAME_ERROR);
    expect(() => addGuest(party, 'bot7')).toThrow(GUEST_BOT_NAME_ERROR);
    expect(() => addGuest(party, 'Botany')).not.toThrow();
  });

  it('an account joining after a same-name guest keeps its name; the guest becomes "(guest)" and is told', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'sam');
    gameEngine.joinParty(party.roomCode, 'sam-account', 'Sam', 'player');
    expect(party.players.get('sam-account')!.displayName).toBe('Sam');
    expect(party.players.get(guestId)!.displayName).toBe('sam (guest)');
    expect(notices).toHaveBeenCalledWith(party.roomCode, expect.stringContaining('"sam (guest)"'), [guestId]);
  });

  it('a second account with a taken name becomes "(2)"', () => {
    const party = hostParty('host', 'Sam');
    gameEngine.joinParty(party.roomCode, 'other', 'SAM', 'player');
    expect(names(party)).toEqual(['Sam', 'SAM (2)']);
  });

  it('a bot holding the name moves to the next free bot name', () => {
    const party = hostParty();
    const { botUserId } = gameEngine.addBot(party.roomCode, 'host', 'normal');
    expect(party.players.get(botUserId)!.displayName).toBe('Bot 1');
    gameEngine.joinParty(party.roomCode, 'odd', 'bot 1', 'player');
    expect(party.players.get('odd')!.displayName).toBe('bot 1');
    expect(party.players.get(botUserId)!.displayName).toBe('Bot 2');
    const lower = names(party).map((n) => n.trim().toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
  });

  it('a renamed guest keeps the new name on reconnect', () => {
    const party = hostParty();
    const guestId = addGuest(party, 'Sam');
    gameEngine.joinParty(party.roomCode, 'sam-account', 'Sam', 'player');
    gameEngine.joinParty(party.roomCode, guestId, 'Sam', 'player', { guest: true });
    expect(party.players.get(guestId)!.displayName).toBe('Sam (guest)');
  });
});

describe('the room plays on when its only account leaves', () => {
  function hostWithGuests(): { party: PartyState; guests: string[] } {
    const party = hostParty();
    const guests = [addGuest(party, 'Gia'), addGuest(party, 'Gus')];
    return { party, guests };
  }

  it('host quits mid-game: no host, turns go on and the game finishes; no kick, end or rematch', () => {
    const { party, guests } = hostWithGuests();
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBe(party);
    expect(party.hostLeft).toBe(true);
    expect(party.adminUserId).toBe('');
    expect(closed).not.toHaveBeenCalled();
    expect(gameEngine.toPublicState(party, guests[0]).hostLeft).toBe(true);

    expect(() => gameEngine.kickPlayer(party.roomCode, guests[0], guests[1])).toThrow();
    expect(() => gameEngine.endGame(party.roomCode, guests[0])).toThrow();

    // Guests call numbers until someone wins.
    for (let n = 1; party.status === 'in_progress'; n++) {
      gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    }
    expect(party.status).toBe('finished');
    expect(party.winnerUserIds.length).toBeGreaterThan(0);
    expect(() => gameEngine.restartGame(party.roomCode, guests[0])).toThrow();
    expect(() => gameEngine.restartGame(party.roomCode, '')).toThrow();

    // The room closes once the last person leaves the results.
    gameEngine.leaveParty(party.roomCode, guests[0]);
    expect(partyStore.get(party.roomCode)).toBe(party);
    gameEngine.leaveParty(party.roomCode, guests[1]);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(closed).toHaveBeenCalledWith(party.roomCode, null);
  });

  it('auto-calls keep the host-less game moving with no one touching it', () => {
    configureTiming({ ...DEFAULT_TIMING, turnTimeoutMs: 1_000 });
    const { party } = hostWithGuests();
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    const before = party.calledNumbers.length;
    vi.advanceTimersByTime(3_500);
    expect(party.calledNumbers.length).toBeGreaterThan(before);
    expect(party.calls.every((c) => c.auto)).toBe(true);
  });

  it('an account still in the game takes over instead', () => {
    const { party } = hostWithGuests();
    gameEngine.joinParty(party.roomCode, 'amy', 'Amy', 'player');
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(party.adminUserId).toBe('amy');
    expect(party.hostLeft).toBe(false);
  });

  it('host leaves the results screen with a guest still there: host-less, then closes with the last guest', () => {
    const { party, guests } = hostWithGuests();
    start(party);
    gameEngine.quitGame(party.roomCode, guests[0]);
    gameEngine.quitGame(party.roomCode, guests[1]);
    expect(party.status).toBe('finished');
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(party.hostLeft).toBe(true);
    expect(partyStore.get(party.roomCode)).toBe(party);
    gameEngine.leaveParty(party.roomCode, guests[0]);
    gameEngine.leaveParty(party.roomCode, guests[1]);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });

  it('a finished host-less room is still swept by the finished-room TTL', () => {
    const { party, guests } = hostWithGuests();
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    gameEngine.quitGame(party.roomCode, guests[0]);
    expect(party.status).toBe('finished');
    expect(gameEngine.sweepFinishedParties(Date.now() + DEFAULT_TIMING.finishedPartyTtlMs + 1)).toBe(1);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });

  it('the host leaving setup with only guests still closes the room', () => {
    const { party } = hostWithGuests();
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });

  it('host quits mid-game with only bots left: the room closes', () => {
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });

  it('the last guest quitting a host-less game with bots in it closes the room', () => {
    const party = hostParty();
    const guest = addGuest(party, 'Gia');
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(party.hostLeft).toBe(true);
    gameEngine.quitGame(party.roomCode, guest);
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });

  it('no account can come in to a host-less room, and away migration leaves it alone', () => {
    const { party } = hostWithGuests();
    start(party);
    gameEngine.quitGame(party.roomCode, 'host');
    expect(() => gameEngine.joinParty(party.roomCode, 'late', 'Late', 'player')).toThrow(JOIN_ERROR);
    gameEngine.migrateHostFromAway(party);
    expect(party.adminUserId).toBe('');
  });
});

describe('bots stay for the rematch', () => {
  it('Play again keeps every bot at its level and starts it playing again', () => {
    const party = hostParty();
    const easy = gameEngine.addBot(party.roomCode, 'host', 'easy').botUserId;
    const hard = gameEngine.addBot(party.roomCode, 'host', 'hard').botUserId;
    start(party);
    for (let n = 1; party.status === 'in_progress'; n++) {
      gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    }
    playing.clear(); // the bots stopped at the finish
    gameEngine.restartGame(party.roomCode, 'host');
    expect(party.players.get(easy)!.bot).toEqual({ level: 'easy' });
    expect(party.players.get(hard)!.bot).toEqual({ level: 'hard' });
    expect(playing.has(`${party.roomCode}:${easy}`)).toBe(true);
    expect(playing.has(`${party.roomCode}:${hard}`)).toBe(true);
    expect(removed).not.toHaveBeenCalled();
  });

  it('a bot that cannot get a pool slot back leaves, and the room is told why', () => {
    const party = hostParty();
    const kept = gameEngine.addBot(party.roomCode, 'host', 'easy').botUserId;
    const dropped = gameEngine.addBot(party.roomCode, 'host', 'hard').botUserId;
    start(party);
    for (let n = 1; party.status === 'in_progress'; n++) {
      gameEngine.callNumber(party.roomCode, party.turnOrder[party.currentTurnIndex], n);
    }
    playing.clear();
    notices.mockReset();
    const capacity = vi
      .spyOn(driver, 'assertCapacity')
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('All practice bots are busy right now.');
      });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gameEngine.restartGame(party.roomCode, 'host');
    capacity.mockRestore();

    expect(party.players.has(kept)).toBe(true);
    expect(party.players.has(dropped)).toBe(false);
    expect(removed).toHaveBeenCalledWith(party.roomCode, dropped, expect.anything());
    expect(notices).toHaveBeenCalledWith(
      party.roomCode,
      "Bot 2 couldn't stay: practice bots are busy right now. Add one again later.",
      null
    );
  });

  it('a bot the host kicked mid-game does not come back', () => {
    const party = hostParty();
    const bot = gameEngine.addBot(party.roomCode, 'host', 'easy').botUserId;
    gameEngine.addBot(party.roomCode, 'host', 'easy');
    start(party);
    gameEngine.kickPlayer(party.roomCode, 'host', bot);
    gameEngine.endGame(party.roomCode, 'host');
    expect(party.players.has(bot)).toBe(false);
    expect(party.players.size).toBe(2);
  });
});

describe('idle setup bots give their slots back', () => {
  it('after the idle timeout with nobody acting, bots leave with a notice; the room stays', () => {
    const party = hostParty();
    const bot = gameEngine.addBot(party.roomCode, 'host', 'normal').botUserId;
    const t0 = Date.now();
    expect(gameEngine.sweepIdleSetupBots(t0 + IDLE_SETUP_BOTS_MS)).toBe(0);
    expect(gameEngine.sweepIdleSetupBots(t0 + IDLE_SETUP_BOTS_MS + 1)).toBe(1);
    expect(party.players.has(bot)).toBe(false);
    expect(removed).toHaveBeenCalledWith(party.roomCode, bot, 'timeout');
    expect(notices).toHaveBeenCalledWith(party.roomCode, expect.stringContaining('20 minutes'), null);
    expect(partyStore.get(party.roomCode)).toBe(party);
  });

  it('a person acting resets the clock; a bot acting does not', () => {
    const party = hostParty();
    const bot = gameEngine.addBot(party.roomCode, 'host', 'normal').botUserId;
    vi.advanceTimersByTime(IDLE_SETUP_BOTS_MS - 1_000);
    gameEngine.setLayout(party.roomCode, bot, IDENTITY);
    gameEngine.setReady(party.roomCode, bot);
    expect(gameEngine.sweepIdleSetupBots(Date.now() + 2_000)).toBe(1);

    gameEngine.addBot(party.roomCode, 'host', 'normal');
    vi.advanceTimersByTime(IDLE_SETUP_BOTS_MS - 1_000);
    gameEngine.randomizeLayout(party.roomCode, 'host');
    expect(gameEngine.sweepIdleSetupBots(Date.now() + 2_000)).toBe(0);
  });

  it('honours a configured timeout and leaves games in progress alone', () => {
    configureTiming({ ...DEFAULT_TIMING, idleSetupBotsMs: 1_000 });
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    start(party);
    expect(gameEngine.sweepIdleSetupBots(Date.now() + 5_000)).toBe(0);
  });

  it('the last person leaving setup closes the room (the bot service frees the slots on close)', () => {
    const party = hostParty();
    gameEngine.addBot(party.roomCode, 'host', 'normal');
    gameEngine.leaveParty(party.roomCode, 'host');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(closed).toHaveBeenCalledWith(party.roomCode, null);
  });
});

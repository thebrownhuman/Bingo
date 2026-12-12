import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/userStore', () => ({
  userStore: { recordGame: vi.fn() },
}));

import fs from 'fs';
import os from 'os';
import path from 'path';
import { DEFAULT_TIMING, GameError, JOIN_ERROR, configureTiming, gameEngine, missingRoomError } from './game.engine';
import { userStore } from '../db/userStore';
import { newGuestId } from '../guest/guest.identity';
import { newBotId } from '../bot/bot.identity';
import { CLOSED_ROOM_MEMORY_MS, MAX_CLOSED_ROOMS, partyStore } from '../party/party.store';
import { snapshotBody } from '../party/room.snapshot';
import { RoomPersistence } from '../party/room.persistence';
import {
  CLOSE_HOST_ONLY_ERROR,
  PARTY_CLOSED_ERROR,
  TRANSFER_AWAY_ERROR,
  TRANSFER_BOT_ERROR,
  TRANSFER_GUEST_ERROR,
  TRANSFER_HOST_ONLY_ERROR,
  TRANSFER_MISSING_ERROR,
  TRANSFER_QUIT_ERROR,
  TRANSFER_SELF_ERROR,
} from '../party/host.controls';
import { PartyState } from '../types';

/** Host controls: Make host and Close party. */

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const REVERSED = [...IDENTITY].reverse();

const notices = vi.fn();
const closed = vi.fn();
const removed = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  notices.mockReset();
  closed.mockReset();
  removed.mockReset();
  vi.mocked(userStore.recordGame).mockReset();
  gameEngine.onNotice(notices);
  gameEngine.onStateChange(() => {});
  gameEngine.onPartyClosed(closed);
  gameEngine.onPlayerRemoved(removed);
});

afterEach(() => {
  for (const party of partyStore.all()) gameEngine.closeParty(party);
  partyStore.clear();
  configureTiming(DEFAULT_TIMING);
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** Ben hosts; Maya and Cal join. */
function room(): PartyState {
  const party = gameEngine.createParty('ben', 'Ben', 'player');
  gameEngine.joinParty(party.roomCode, 'maya', 'Maya', 'player');
  gameEngine.joinParty(party.roomCode, 'cal', 'Cal', 'player');
  return party;
}

function start(party: PartyState, host = 'ben'): void {
  gameEngine.setLayout(party.roomCode, 'ben', IDENTITY);
  gameEngine.setLayout(party.roomCode, 'maya', REVERSED);
  gameEngine.setLayout(party.roomCode, 'cal', REVERSED);
  for (const id of ['ben', 'maya', 'cal']) gameEngine.setReady(party.roomCode, id);
  gameEngine.startGame(party.roomCode, host);
}

function currentTurn(party: PartyState): string {
  return party.turnOrder[party.currentTurnIndex];
}

function playToTheEnd(party: PartyState): void {
  for (let n = 1; party.status === 'in_progress'; n++) gameEngine.callNumber(party.roomCode, currentTurn(party), n);
}

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(GameError);
    return (err as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('Make host: who may hand it over, and to whom', () => {
  it('a non-host is refused, and so is a host-less room', () => {
    const party = room();
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'maya', 'cal'))).toBe(TRANSFER_HOST_ONLY_ERROR);
    expect(party.adminUserId).toBe('ben');
    party.hostLeft = true;
    party.adminUserId = '';
    expect(refusal(() => gameEngine.transferHost(party.roomCode, '', 'cal'))).toBe(TRANSFER_HOST_ONLY_ERROR);
  });

  it('refuses the host themselves', () => {
    const party = room();
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'ben'))).toBe(TRANSFER_SELF_ERROR);
  });

  it('refuses someone not in the room, and a non-string target', () => {
    const party = room();
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'zed'))).toBe(TRANSFER_MISSING_ERROR);
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', { id: 'maya' }))).toBe(TRANSFER_MISSING_ERROR);
  });

  it('refuses a guest', () => {
    const party = room();
    const guestId = newGuestId();
    gameEngine.joinParty(party.roomCode, guestId, 'Gus', 'player', { guest: true });
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', guestId))).toBe(TRANSFER_GUEST_ERROR);
  });

  it('refuses a bot', () => {
    const party = room();
    const botId = newBotId();
    gameEngine.joinParty(party.roomCode, botId, 'Bot Bea', 'player', { bot: 'normal' });
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', botId))).toBe(TRANSFER_BOT_ERROR);
  });

  it('refuses a player who quit or was kicked mid-game', () => {
    const party = room();
    start(party);
    gameEngine.quitGame(party.roomCode, 'maya');
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'maya'))).toBe(TRANSFER_QUIT_ERROR);
  });

  it('refuses a kicked player: gone in setup, quit mid-game', () => {
    const party = room();
    gameEngine.kickPlayer(party.roomCode, 'ben', 'cal');
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'cal'))).toBe(TRANSFER_MISSING_ERROR);
    gameEngine.joinParty(party.roomCode, 'cal', 'Cal', 'player');
    start(party);
    gameEngine.kickPlayer(party.roomCode, 'ben', 'cal');
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'cal'))).toBe(TRANSFER_QUIT_ERROR);
  });

  it('refuses an away or disconnected player', () => {
    const party = room();
    party.players.get('maya')!.connected = false;
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'maya'))).toBe(TRANSFER_AWAY_ERROR);
  });

  it('refuses a player marked away mid-game', () => {
    const party = room();
    start(party);
    const maya = party.players.get('maya')!;
    maya.away = true;
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'maya'))).toBe(TRANSFER_AWAY_ERROR);
    expect(party.adminUserId).toBe('ben');
    expect(notices).not.toHaveBeenCalled();
  });
});

describe('Make host: what happens', () => {
  it('in setup: the role moves, the old host stays a player, everyone hears the notice', () => {
    const party = room();
    gameEngine.transferHost(party.roomCode, 'ben', 'maya');
    expect(party.adminUserId).toBe('maya');
    expect(party.players.has('ben')).toBe(true);
    expect(notices).toHaveBeenCalledWith(party.roomCode, 'Ben made Maya the host.', null);
    expect(gameEngine.toPublicState(party, 'cal').adminUserId).toBe('maya');
  });

  it('in setup: the new host has every host power at once, and the old one has none', () => {
    const party = room();
    gameEngine.transferHost(party.roomCode, 'ben', 'maya');
    gameEngine.updateSettings(party.roomCode, 'maya', { turnSeconds: 15 });
    expect(party.settings.turnSeconds).toBe(15);
    expect(() => gameEngine.updateSettings(party.roomCode, 'ben', { turnSeconds: 60 })).toThrow(GameError);
    expect(() => gameEngine.kickPlayer(party.roomCode, 'ben', 'cal')).toThrow(GameError);
    gameEngine.kickPlayer(party.roomCode, 'maya', 'cal');
    expect(party.players.has('cal')).toBe(false);
    gameEngine.setLayout(party.roomCode, 'ben', IDENTITY);
    gameEngine.setLayout(party.roomCode, 'maya', REVERSED);
    gameEngine.setReady(party.roomCode, 'ben');
    gameEngine.setReady(party.roomCode, 'maya');
    expect(() => gameEngine.startGame(party.roomCode, 'ben')).toThrow(GameError);
    gameEngine.startGame(party.roomCode, 'maya');
    expect(party.status).toBe('in_progress');
  });

  it('mid-game: the role moves and the new host can end the game', () => {
    const party = room();
    start(party);
    gameEngine.transferHost(party.roomCode, 'ben', 'cal');
    expect(party.adminUserId).toBe('cal');
    expect(party.status).toBe('in_progress');
    expect(() => gameEngine.endGame(party.roomCode, 'ben')).toThrow(GameError);
    gameEngine.endGame(party.roomCode, 'cal');
    expect(party.status).toBe('setup');
    expect(party.adminUserId).toBe('cal');
  });

  it('on the results screen: the role moves and the new host can play again', () => {
    const party = room();
    start(party);
    playToTheEnd(party);
    expect(party.status).toBe('finished');
    gameEngine.transferHost(party.roomCode, 'ben', 'maya');
    expect(party.adminUserId).toBe('maya');
    expect(() => gameEngine.restartGame(party.roomCode, 'ben')).toThrow(GameError);
    gameEngine.restartGame(party.roomCode, 'maya');
    expect(party.status).toBe('setup');
  });

  it('updates the room snapshot', () => {
    const party = room();
    expect(snapshotBody(party).adminUserId).toBe('ben');
    gameEngine.transferHost(party.roomCode, 'ben', 'maya');
    expect(snapshotBody(party).adminUserId).toBe('maya');
    expect(snapshotBody(party).hostLeft).toBe(false);
  });

  it('uses each seat name as the room shows it', () => {
    const party = gameEngine.createParty('ben', 'Ben', 'player');
    gameEngine.joinParty(party.roomCode, 'ben2', 'Ben', 'player');
    const renamed = party.players.get('ben2')!.displayName;
    expect(renamed).not.toBe('Ben');
    gameEngine.transferHost(party.roomCode, 'ben', 'ben2');
    expect(notices).toHaveBeenLastCalledWith(party.roomCode, `Ben made ${renamed} the host.`, null);
  });
});

describe('Close party', () => {
  it('only the host may close it', () => {
    const party = room();
    expect(refusal(() => gameEngine.closeByHost(party.roomCode, 'maya'))).toBe(CLOSE_HOST_ONLY_ERROR);
    expect(partyStore.get(party.roomCode)).toBe(party);
    expect(closed).not.toHaveBeenCalled();
  });

  it('in setup: removes the room and says who closed it', () => {
    const party = room();
    gameEngine.closeByHost(party.roomCode, 'ben');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(closed).toHaveBeenCalledWith(party.roomCode, { userId: 'ben', displayName: 'Ben' });
    expect(partyStore.closedInfo(party.roomCode)).toMatchObject({ byUserId: 'ben', byName: 'Ben' });
  });

  it('mid-game: stops the game, clears its timers and records nothing for anyone', () => {
    const party = room();
    start(party);
    gameEngine.callNumber(party.roomCode, currentTurn(party), 1);
    expect(gameEngine.toPublicState(party, 'maya').turnEndsAt).not.toBeNull();
    gameEngine.closeByHost(party.roomCode, 'ben');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(gameEngine.toPublicState(party, 'maya').turnEndsAt).toBeNull();
    vi.advanceTimersByTime(10 * 60_000);
    expect(vi.mocked(userStore.recordGame)).not.toHaveBeenCalled();
    expect(gameEngine.findLiveParty('maya')).toBeUndefined();
  });

  it('mid-game: a loss already written for an earlier quit stays, and nothing more is written', () => {
    const party = room();
    start(party);
    gameEngine.quitGame(party.roomCode, 'cal');
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledTimes(1);
    gameEngine.closeByHost(party.roomCode, 'ben');
    expect(vi.mocked(userStore.recordGame)).toHaveBeenCalledTimes(1);
  });

  it('on the results screen: removes the room (the finished game was already recorded)', () => {
    const party = room();
    start(party);
    playToTheEnd(party);
    const written = vi.mocked(userStore.recordGame).mock.calls.length;
    gameEngine.closeByHost(party.roomCode, 'ben');
    expect(partyStore.get(party.roomCode)).toBeUndefined();
    expect(vi.mocked(userStore.recordGame).mock.calls.length).toBe(written);
  });

  it('a new host can close it, the old host cannot', () => {
    const party = room();
    gameEngine.transferHost(party.roomCode, 'ben', 'maya');
    expect(refusal(() => gameEngine.closeByHost(party.roomCode, 'ben'))).toBe(CLOSE_HOST_ONLY_ERROR);
    gameEngine.closeByHost(party.roomCode, 'maya');
    expect(closed).toHaveBeenCalledWith(party.roomCode, { userId: 'maya', displayName: 'Maya' });
  });

  it('afterwards: join (account or guest pass) and any action say "This party was closed."', () => {
    const party = room();
    gameEngine.closeByHost(party.roomCode, 'ben');
    expect(refusal(() => gameEngine.joinParty(party.roomCode, 'zed', 'Zed', 'player'))).toBe(PARTY_CLOSED_ERROR);
    expect(refusal(() => gameEngine.joinParty(party.roomCode.toLowerCase(), 'maya', 'Maya', 'player'))).toBe(PARTY_CLOSED_ERROR);
    expect(refusal(() => gameEngine.joinParty(party.roomCode, newGuestId(), 'Gus', 'player', { guest: true }))).toBe(PARTY_CLOSED_ERROR);
    expect(refusal(() => gameEngine.closeByHost(party.roomCode, 'ben'))).toBe(PARTY_CLOSED_ERROR);
    expect(refusal(() => gameEngine.transferHost(party.roomCode, 'ben', 'maya'))).toBe(PARTY_CLOSED_ERROR);
    expect(missingRoomError(party.roomCode)).toBe(PARTY_CLOSED_ERROR);
    // A presence ping naming the code can't bring it back either.
    expect(gameEngine.heartbeat(party.roomCode, 'maya')).toBeNull();
    expect(partyStore.get(party.roomCode)).toBeUndefined();
  });

  it('a room that closed by itself keeps the plain not-found answer', () => {
    const party = room();
    gameEngine.closeParty(party);
    expect(closed).toHaveBeenCalledWith(party.roomCode, null);
    expect(missingRoomError(party.roomCode)).toBe(JOIN_ERROR);
    expect(partyStore.closedInfo(party.roomCode)).toBeUndefined();
  });

  it('the closed code is not handed to a new room while remembered, and is forgotten later', () => {
    const party = room();
    const code = party.roomCode;
    gameEngine.closeByHost(code, 'ben');
    for (let i = 0; i < 50; i++) {
      const fresh = gameEngine.createParty(`host${i}`, `Host ${i}`, 'player');
      expect(fresh.roomCode).not.toBe(code);
    }
    vi.advanceTimersByTime(CLOSED_ROOM_MEMORY_MS + 1);
    expect(partyStore.closedInfo(code)).toBeUndefined();
    expect(missingRoomError(code)).toBe(JOIN_ERROR);
  });

  it('remembers at most MAX_CLOSED_ROOMS codes, forgetting the oldest', () => {
    partyStore.markClosed('AAAA', 'x', 'X');
    for (let i = 0; i < MAX_CLOSED_ROOMS; i++) partyStore.markClosed(`C${i}`, 'x', 'X');
    expect(partyStore.closedInfo('AAAA')).toBeUndefined();
    expect(partyStore.closedInfo(`C${MAX_CLOSED_ROOMS - 1}`)).toBeDefined();
  });
});

describe('Close party: the snapshot', () => {
  let dir: string;
  beforeEach(() => {
    vi.useRealTimers();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-close-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('Make host lands in the file, and Close party deletes it', async () => {
    const persistence = new RoomPersistence({ dir, rooms: () => partyStore.all(), log: { log() {}, warn() {}, error() {} } });
    const party = room();
    const file = path.join(dir, `${party.roomCode}.json`);
    await persistence.flush();
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).room.adminUserId).toBe('ben');

    gameEngine.transferHost(party.roomCode, 'ben', 'maya');
    await persistence.flush();
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).room.adminUserId).toBe('maya');

    start(party, 'maya');
    await persistence.flush();
    gameEngine.closeByHost(party.roomCode, 'maya');
    await persistence.flush();
    expect(fs.existsSync(file)).toBe(false);
    // Nothing left to restore after a restart.
    expect((await persistence.load()).rooms).toEqual([]);
    await persistence.close();
  });
});

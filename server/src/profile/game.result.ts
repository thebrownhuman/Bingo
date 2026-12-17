import { BotLevel, GameRecord, PartyState, PlayerState, PublicAvatar } from '../types';
import { boardSizeOf } from '../game/board.util';
import { patternOf, progressOn } from '../game/win.pattern';
import { isBlind } from '../party/blind';
import { isSpeed } from '../party/room.settings';
import { userStore } from '../db/userStore';
import { isGuestId } from '../guest/guest.identity';
import { isBotId } from '../bot/bot.identity';
import { guestAvatarStore } from './avatar';

/**
 * What a finished game (or a quit) writes for one account: the history
 * record with everything profiles and badges need, built from the room's
 * state at that moment. The engine only says who and whether they won.
 */

const isGuest = (p: PlayerState) => p.guest || isGuestId(p.userId);
const isBot = (p: PlayerState) => p.bot !== null || isBotId(p.userId);
const isAccount = (p: PlayerState) => !isGuest(p) && !isBot(p);

/** Called with an account and the badge ids a game just earned it (see `onBadgesEarned`). */
export type BadgesListener = (userId: string, roomCode: string, badgeIds: string[]) => void;
const badgeListeners: BadgesListener[] = [];

/** The socket layer tells players about new badges. Returns an unsubscribe. */
export function onBadgesEarned(listener: BadgesListener): () => void {
  badgeListeners.push(listener);
  return () => {
    const i = badgeListeners.indexOf(listener);
    if (i !== -1) badgeListeners.splice(i, 1);
  };
}

export function announce(userId: string, roomCode: string, ids: string[] | undefined): void {
  if (!Array.isArray(ids) || ids.length === 0) return;
  for (const listener of badgeListeners) {
    try {
      listener(userId, roomCode, ids);
    } catch (err) {
      console.error('[profile] badge listener failed:', err);
    }
  }
}

/**
 * The most lines `player` was ever behind the leader (pattern cells in a
 * pattern game), replaying the calls in order on everyone's board. Cheap: at
 * most 36 calls x 8 boards x 36 lines.
 */
export function mostLinesBehind(party: PartyState, player: PlayerState, upTo = party.calledNumbers.length): number {
  const others = [...party.players.values()].filter((p) => p.userId !== player.userId);
  const pattern = patternOf(party.settings);
  let worst = 0;
  for (let n = 1; n <= upTo; n++) {
    const called = party.calledNumbers.slice(0, n);
    const mine = progressOn(player.layout, called, pattern);
    for (const other of others) worst = Math.max(worst, progressOn(other.layout, called, pattern) - mine);
  }
  return worst;
}

/** The full record for `player`, who just finished (or left) the game. */
export function buildRecord(party: PartyState, player: PlayerState, won: boolean, quit: boolean, playedAt: string): GameRecord {
  const all = [...party.players.values()];
  const others = all.filter((p) => p.userId !== player.userId);
  const winners = all.filter((p) => party.winnerUserIds.includes(p.userId));
  // In a teams game every member of the winning team won; it is a co-win only
  // when both teams won on the same call (a draw).
  const sides = party.teams === true ? new Set(winners.map((p) => p.team)).size : winners.length;
  const record: GameRecord = {
    roomCode: party.roomCode,
    playedAt,
    opponents: others.map((p) => p.displayName),
    won,
    calls: party.calledNumbers.length,
    coWin: won && sides > 1,
    winners: winners.map((p) => p.displayName),
    winnerIds: winners.filter(isAccount).map((p) => p.userId),
    lines: progressOn(player.layout, party.calledNumbers, patternOf(party.settings)),
    opponentIds: others.filter(isAccount).map((p) => p.userId),
    turns: party.calls.filter((c) => c.byUserId === player.userId).length,
    trailedBy: mostLinesBehind(party, player),
    seats: all.length,
  };
  if (quit) record.quit = true;
  if (boardSizeOf(party.settings) === 6) record.boardSize = 6;
  if (isSpeed(party.settings)) record.speed = true;
  if (isBlind(party.settings)) record.blind = true;
  const pattern = patternOf(party.settings);
  if (pattern !== 'classic') record.pattern = pattern;
  return record;
}

/** Bot levels seated in this game, quit or kicked bots included. */
export function botLevelsIn(party: PartyState): BotLevel[] {
  return [...party.players.values()].filter(isBot).map((p) => p.bot?.level ?? 'normal');
}

/**
 * Records one account's result. A practice game (bots seated) only counts
 * toward its record against bots; anything else goes into history. Never
 * throws: it runs inside game-end handlers every room shares.
 */
export function recordResult(party: PartyState, player: PlayerState, won: boolean, quit: boolean, playedAt = new Date().toISOString()): void {
  if (!isAccount(player)) return;
  try {
    const levels = botLevelsIn(party);
    if (levels.length > 0) {
      announce(player.userId, party.roomCode, userStore.recordPractice?.(player.userId, levels, won, Date.parse(playedAt)));
      return;
    }
    announce(player.userId, party.roomCode, userStore.recordGame(player.userId, buildRecord(party, player, won, quit, playedAt)));
  } catch (err) {
    console.error(`[game] failed to record game for ${player.userId}:`, err);
  }
}

/** The avatar a seat shows: an account's choice, a guest's session pick, never one for a bot. */
export function seatAvatar(player: PlayerState): PublicAvatar | null {
  if (isBot(player)) return null;
  if (isGuest(player)) return guestAvatarStore.get(player.userId);
  return userStore.avatarOf?.(player.userId) ?? null;
}

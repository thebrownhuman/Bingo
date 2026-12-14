/**
 * Blind mode: while a game runs, nobody sees how many lines anyone else has.
 * The host turns it on in setup (`settings.blind`, stored only when on).
 * Each viewer gets their own count, and their teammates' in a teams game
 * (teammates already see each other's boards); every other count is null
 * until the game is over, when everything shows. A TV (no seat) sees none.
 *
 * This is the one place that decides who may see a line count. Everything
 * that sends counts out goes through it: the public state (players, bots,
 * the hotspot game's phones, the offline game), the TV state, and the fair
 * hint's view. God mode is outside it on purpose: its holder already sees
 * every board.
 *
 * Pure functions over the party: no timers, no I/O.
 */
import { PartyState, PlayerState, RoomSettings } from '../types';

/** A Blind room. Missing settings (a bare test party, an old client) read as off. */
export function isBlind(settings: Pick<RoomSettings, 'blind'> | null | undefined): boolean {
  return settings?.blind === true;
}

/** Line counts are hidden right now: a Blind room with its game in progress. */
export function linesHidden(party: Pick<PartyState, 'settings' | 'status'>): boolean {
  return isBlind(party.settings) && party.status === 'in_progress';
}

/**
 * Whether `viewerId` may see `player`'s line count: always outside a Blind
 * game in progress; inside one, only their own and their teammates'. A
 * viewer with no seat (a TV, '') sees nobody's.
 */
export function canSeeLines(party: Pick<PartyState, 'settings' | 'status' | 'teams' | 'players'>, viewerId: string, player: Pick<PlayerState, 'userId' | 'team'>): boolean {
  if (!linesHidden(party)) return true;
  if (player.userId === viewerId) return true;
  if (party.teams !== true || !player.team) return false;
  const viewer = party.players.get(viewerId);
  return viewer?.team === player.team;
}

/** `player`'s stored line count as `viewerId` may see it: the count, or null when hidden. */
export function linesSeenBy(party: Pick<PartyState, 'settings' | 'status' | 'teams' | 'players'>, viewerId: string, player: PlayerState): number | null {
  return canSeeLines(party, viewerId, player) ? player.linesCompleted : null;
}

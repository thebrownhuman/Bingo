import { PlayerState } from '../types';
import { isGuestId } from '../guest/guest.identity';
import { isBotId } from '../bot/bot.identity';

/**
 * Host controls beyond kick and End game (Among Us style):
 *  - Make host: the host hands the role to another seated account.
 *  - Close party: the host removes the room for everyone. Unlike End game
 *    (the round stops, everyone stays), nothing is left afterwards.
 */

export const TRANSFER_HOST_ONLY_ERROR = 'Only the host can make someone else the host.';
export const TRANSFER_SELF_ERROR = "You're already the host.";
export const TRANSFER_MISSING_ERROR = "That player isn't in this room.";
export const TRANSFER_GUEST_ERROR = "Guests can't be the host.";
export const TRANSFER_BOT_ERROR = "Bots can't be the host.";
export const TRANSFER_QUIT_ERROR = 'That player left the game.';
export const TRANSFER_AWAY_ERROR = 'That player is away right now.';

export const CLOSE_HOST_ONLY_ERROR = 'Only the host can close the party.';
/**
 * For any action on a code whose room the host closed, for 2 hours or until
 * the server restarts (see partyStore.closedInfo); after that, room not found.
 */
export const PARTY_CLOSED_ERROR = 'This party was closed.';

/**
 * Why this seat can't be handed the host role, or null when it can. The
 * same rules the client uses to show (or explain) "Make host": a seated
 * account that hasn't quit or been kicked and is here right now.
 */
export function hostTransferBlock(player: PlayerState): string | null {
  if (player.guest || isGuestId(player.userId)) return TRANSFER_GUEST_ERROR;
  if (player.bot !== null || isBotId(player.userId)) return TRANSFER_BOT_ERROR;
  if (player.quit) return TRANSFER_QUIT_ERROR;
  if (!player.connected || player.away) return TRANSFER_AWAY_ERROR;
  return null;
}

/** The room notice after a hand-over, e.g. "Ben made Maya the host." */
export function describeHostTransfer(fromName: string, toName: string): string {
  return `${fromName} made ${toName} the host.`;
}

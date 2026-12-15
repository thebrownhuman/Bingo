import { isBotId } from '../bot/bot.identity';
import { userStore } from '../db/userStore';
import { isGuestId } from '../guest/guest.identity';
import type { Contact } from './gamenight.types';

/** People listed at most. The game history is capped (see userStore), so this is far above what it can hold. */
export const MAX_CONTACTS = 100;

/**
 * The people a host may invite: the accounts they have played a real game
 * with ("friends", the same notion as the daily's Friends board), most
 * recent opponent first. Guests, bots, the host and accounts that no longer
 * exist are left out. Older history records carry opponents by name only;
 * those names are matched to accounts last.
 */
export function contactsOf(userId: string): Contact[] {
  const viewer = userStore.byId(userId);
  if (!viewer) return [];
  const out: Contact[] = [];
  const seen = new Set<string>([userId]);
  const add = (id: string): void => {
    if (seen.has(id) || isGuestId(id) || isBotId(id)) return;
    const user = userStore.byId(id);
    if (!user) return;
    seen.add(id);
    out.push({ id: user.id, displayName: user.displayName });
  };

  const unknownNames: string[] = [];
  for (const game of viewer.games) {
    if (game.opponentIds) for (const id of game.opponentIds) add(id);
    else unknownNames.push(...game.opponents);
  }
  if (unknownNames.length > 0) {
    const byName = new Map<string, string[]>();
    for (const user of userStore.all()) {
      const key = user.displayName.toLowerCase();
      byName.set(key, [...(byName.get(key) ?? []), user.id]);
    }
    for (const name of unknownNames) for (const id of byName.get(name.toLowerCase()) ?? []) add(id);
  }
  return out.slice(0, MAX_CONTACTS);
}

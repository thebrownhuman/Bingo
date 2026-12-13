import { userStore } from '../db/userStore';
import { isGuestId } from '../guest/guest.identity';
import { isBotId } from '../bot/bot.identity';
import type { SeriesResult } from '../party/series';
import { announce } from './game.result';

/**
 * Lifetime series records. The engine reports each won series once
 * (`gameEngine.onSeriesEnded`); every account at the final table gets the
 * series on its totals: a series win for the champions (the Series champion
 * badge) and a series together with each other account (series head-to-head).
 * Guests and bots have no account. A series with a bot in it is practice, so
 * it counts for nobody, like practice games.
 */
const isAccount = (seat: { userId: string; guest: boolean; bot: boolean }) =>
  !seat.guest && !seat.bot && !isGuestId(seat.userId) && !isBotId(seat.userId);

export function handleSeriesEnded(result: SeriesResult): void {
  try {
    if (result.practice || result.standings.some((s) => s.bot || isBotId(s.userId))) return;
    const accounts = result.standings.filter(isAccount).map((s) => s.userId);
    const champions = result.championUserIds.filter((id) => accounts.includes(id));
    for (const userId of accounts) {
      const fresh = userStore.recordSeries?.(userId, accounts, champions, result.endedAt);
      announce(userId, result.roomCode, fresh);
    }
  } catch (err) {
    console.error('[profile] failed to record a series:', err);
  }
}

/** Subscribes to the engine's series-ended event; returns the unsubscribe. */
export function wireSeriesWins(engine: { onSeriesEnded(listener: (result: SeriesResult) => void): () => void }): () => void {
  return engine.onSeriesEnded(handleSeriesEnded);
}

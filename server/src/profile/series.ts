import { userStore } from '../db/userStore';
import { isGuestId } from '../guest/guest.identity';
import { isBotId } from '../bot/bot.identity';
import { announce } from './game.result';

/**
 * Series wins for the Series champion badge. The engine reports each won
 * series once (`gameEngine.onSeriesEnded`, from the series feature); this
 * module only needs the room and its champions. Guests and bots have no
 * account, and a series with a bot seated is practice, so neither counts.
 */
export interface SeriesSeat {
  userId: string;
  guest?: boolean;
  bot?: boolean | object | null;
}

export interface SeriesEndedInfo {
  roomCode: string;
  champions: SeriesSeat[];
  standings?: SeriesSeat[];
}

const isAccount = (seat: SeriesSeat) => !seat.guest && !seat.bot && !isGuestId(seat.userId) && !isBotId(seat.userId);

export function handleSeriesEnded(info: SeriesEndedInfo): void {
  try {
    const seats = [...(info.standings ?? []), ...info.champions];
    if (seats.some((s) => !!s.bot || isBotId(s.userId))) return;
    for (const champ of info.champions) {
      if (!isAccount(champ)) continue;
      announce(champ.userId, info.roomCode, userStore.recordSeriesWin?.(champ.userId));
    }
  } catch (err) {
    console.error('[profile] failed to record a series win:', err);
  }
}

type SeriesSource = { onSeriesEnded?: (listener: (info: SeriesEndedInfo) => void) => unknown };

/**
 * Subscribes to the engine's series-ended event when the engine has one
 * (it arrives with the series feature); until then this does nothing.
 * Returns an unsubscribe when the engine gives one.
 */
export function wireSeriesWins(engine: unknown): () => void {
  const source = engine as SeriesSource;
  if (typeof source.onSeriesEnded !== 'function') return () => undefined;
  const stop = source.onSeriesEnded((info) => handleSeriesEnded(info));
  return typeof stop === 'function' ? (stop as () => void) : () => undefined;
}

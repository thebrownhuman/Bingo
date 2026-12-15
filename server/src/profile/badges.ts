import { BOT_LEVELS, BoardSize, BotLevel, BotRecord, PlayerTotals } from '../types';

/**
 * Badges, earned once and kept. Each is a pure test over an account's
 * running totals (which survive the history cap), so a badge can be
 * re-checked at any time and old files earn what their history shows.
 *
 * The fewest calls a BINGO can take is 16 on a 5x5 board (five complete
 * lines cover at least 16 of the 25 cells) and 24 on a 6x6 one (six lines,
 * 24 of the 36 cells). Speedster and Perfect card have a threshold per
 * size, read against that size's fastest win, set to the same rarity: the
 * share of games won that fast, in simulated tables of 2-4 seats
 * (`npm run badges:fast`, 100,000 games per size and table mix):
 *
 *   Perfect card: 5x5 <= 16 calls (the fewest possible) is 3.0% of games
 *     with human-like callers; 6x6 <= 24 (the fewest possible there) is
 *     2.9%. With bots in the mix 25 would match better (16.7% vs 13.6%),
 *     but "the fewest possible" reads the same on both sizes.
 *   Speedster: 5x5 <= 17 calls; 6x6 <= 26 is the nearest share with bots
 *     (80.1% vs 82.9%), human-like callers (14.0% vs 9.8%) and both mixed
 *     (28.9% vs 26.0%).
 */
export interface BadgeFacts {
  gamesPlayed: number;
  gamesWon: number;
  totals: PlayerTotals;
  botRecord: BotRecord;
}

export interface BadgeDef {
  id: string;
  name: string;
  icon: string;
  /** How to earn it, shown on a locked badge. */
  how: string;
  earned: (facts: BadgeFacts) => boolean;
}

/** The fewest calls a win can take, per board size. */
export const FEWEST_CALLS_TO_WIN: Readonly<Record<BoardSize, number>> = { 5: 16, 6: 24 };
/** Speedster: a win in this many calls or fewer, per board size. */
export const SPEEDSTER_CALLS: Readonly<Record<BoardSize, number>> = { 5: 17, 6: 26 };

/** Some board size's fastest win is within its threshold. */
const fastOnAnySize = (totals: PlayerTotals, limit: Readonly<Record<BoardSize, number>>): boolean =>
  (totals.fastestWin !== null && totals.fastestWin <= limit[5]) || (totals.fastestWin6 != null && totals.fastestWin6 <= limit[6]);

const botWins = (record: BotRecord, level: BotLevel): number => record[level]?.[1] ?? 0;
const mostGamesWithOne = (totals: PlayerTotals): number =>
  Object.values(totals.h2h).reduce((most, [, , games]) => Math.max(most, games), 0);

const BOT_BADGES: Record<BotLevel, { id: string; name: string; icon: string }> = {
  easy: { id: 'bot-easy', name: 'Bot tamer', icon: '🤖' },
  normal: { id: 'bot-normal', name: 'Bot breaker', icon: '🔧' },
  hard: { id: 'bot-hard', name: 'Bot slayer', icon: '⚔️' },
  lethal: { id: 'bot-lethal', name: 'Lethal weapon', icon: '☠️' },
};

/** In display order: firsts, skill, social, milestones, time of day, then bots with Lethal last. */
export const BADGES: readonly BadgeDef[] = [
  { id: 'first-bingo', name: 'First BINGO', icon: '🎉', how: 'Win a game.', earned: (f) => f.gamesWon >= 1 },
  { id: 'hat-trick', name: 'Hat-trick', icon: '🎩', how: 'Win 3 games in a row.', earned: (f) => f.totals.bestStreak >= 3 },
  { id: 'unstoppable', name: 'Unstoppable', icon: '🔥', how: 'Win 5 games in a row.', earned: (f) => f.totals.bestStreak >= 5 },
  {
    id: 'speedster',
    name: 'Speedster',
    icon: '⚡',
    how: `Win in ${SPEEDSTER_CALLS[5]} calls or fewer (${SPEEDSTER_CALLS[6]} on 6x6).`,
    earned: (f) => fastOnAnySize(f.totals, SPEEDSTER_CALLS),
  },
  {
    id: 'perfect-card',
    name: 'Perfect card',
    icon: '💎',
    how: `Win in ${FEWEST_CALLS_TO_WIN[5]} calls, the fewest possible (${FEWEST_CALLS_TO_WIN[6]} on 6x6).`,
    earned: (f) => fastOnAnySize(f.totals, FEWEST_CALLS_TO_WIN),
  },
  { id: 'comeback', name: 'Comeback kid', icon: '🪃', how: 'Win after being 2 or more lines behind.', earned: (f) => f.totals.comebacks >= 1 },
  { id: 'series-champ', name: 'Series champion', icon: '🏆', how: 'Win a series.', earned: (f) => f.totals.seriesWins >= 1 },
  { id: 'co-winner', name: 'Co-winner', icon: '🤝', how: 'Share a win: BINGO on the same call as someone else.', earned: (f) => f.totals.coWins >= 1 },
  { id: 'social', name: 'Social butterfly', icon: '🦋', how: 'Play with 5 different people.', earned: (f) => f.totals.opponents.length >= 5 },
  { id: 'party-animal', name: 'Party animal', icon: '🎈', how: 'Play a game with 6 or more seats filled.', earned: (f) => f.totals.bigGames >= 1 },
  { id: 'rivals', name: 'Rivals', icon: '🥊', how: 'Play 10 games with the same friend.', earned: (f) => mostGamesWithOne(f.totals) >= 10 },
  { id: 'regular', name: 'Regular', icon: '🎲', how: 'Play 10 games.', earned: (f) => f.gamesPlayed >= 10 },
  { id: 'veteran', name: 'Veteran', icon: '🏅', how: 'Play 50 games.', earned: (f) => f.gamesPlayed >= 50 },
  { id: 'century', name: 'Century', icon: '💯', how: 'Play 100 games.', earned: (f) => f.gamesPlayed >= 100 },
  { id: 'night-owl', name: 'Night owl', icon: '🦉', how: 'Finish a game between midnight and 5 am.', earned: (f) => f.totals.nightGames >= 1 },
  { id: 'early-bird', name: 'Early bird', icon: '🐦', how: 'Finish a game between 5 and 8 am.', earned: (f) => f.totals.earlyGames >= 1 },
  ...BOT_LEVELS.map((level) => ({
    ...BOT_BADGES[level],
    how: `Beat a ${level} practice bot.`,
    earned: (f: BadgeFacts) => botWins(f.botRecord, level) >= 1,
  })),
];

export const BADGE_IDS: readonly string[] = BADGES.map((b) => b.id);

/** Ids of every badge these facts earn. */
export function earnedBadges(facts: BadgeFacts): string[] {
  return BADGES.filter((b) => b.earned(facts)).map((b) => b.id);
}

/**
 * Adds badges the facts now earn to `held` (id -> earned at), and returns
 * the ids that are new. `at` 0 marks badges backfilled from old history.
 */
export function awardBadges(held: Record<string, number>, facts: BadgeFacts, at: number): string[] {
  const fresh: string[] = [];
  for (const id of earnedBadges(facts)) {
    if (id in held) continue;
    held[id] = at;
    fresh.push(id);
  }
  return fresh;
}

export function badgeById(id: string): BadgeDef | undefined {
  return BADGES.find((b) => b.id === id);
}

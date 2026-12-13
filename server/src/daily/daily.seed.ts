/**
 * What a day's seed fixes, so everyone plays the same daily. Pure and
 * deterministic: the same day (and secret) always gives the same plan.
 *
 * - The opponents: three bots whose levels rotate by weekday.
 * - Their boards: each from its own seeded stream.
 * - The turn order, by seat (seat 0 is the player, 1-3 the bots).
 * - Their calling randomness: a bot's call draws from a stream seeded by
 *   (day, seat, how many numbers were called before it), so given the same
 *   calls so far a bot calls the same number for everyone, however the
 *   earlier turns were timed.
 *
 * The lethal bot's sampling normally stops on a wall-clock budget, which
 * would make it depend on the machine; here it runs a fixed number of
 * samples instead (`DAILY_LETHAL`).
 */
import { BotView, Level, chooseCall, chooseLayout, layoutStyleFor } from '../bot/bot.strategy';
import { Rng, seededRng, shuffleWith } from '../bot/bot.rng';
import type { LethalOptions } from '../bot/bot.lethal';
import { weekday } from './daily.calendar';

/** Seats in a daily: the player and three bots. */
export const DAILY_BOTS = 3;
export const DAILY_SEATS = DAILY_BOTS + 1;

/**
 * The opponents for each day of the week (0 = Sunday). Easier early in the
 * week, the strongest at the weekend.
 */
export const DAILY_LINEUPS: readonly (readonly Level[])[] = [
  ['normal', 'hard', 'lethal'], // Sunday
  ['easy', 'normal', 'normal'], // Monday
  ['easy', 'normal', 'hard'], // Tuesday
  ['normal', 'normal', 'hard'], // Wednesday
  ['normal', 'hard', 'hard'], // Thursday
  ['easy', 'hard', 'lethal'], // Friday
  ['hard', 'hard', 'lethal'], // Saturday
];

/** Lethal's sampling for the daily: a fixed count and no clock, so it is the same on any machine. */
export const DAILY_LETHAL: LethalOptions = { budgetMs: Number.POSITIVE_INFINITY, maxSamples: 48 };

export interface DailyBotPlan {
  /** 1..3: the bot's seat. */
  seat: number;
  level: Level;
  /** The board, as the number in each cell. */
  layout: number[];
}

export interface DailyPlan {
  day: string;
  seed: number;
  bots: DailyBotPlan[];
  /** Seats in turn order (0 is the player). */
  order: number[];
}

/** FNV-1a, 32-bit. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mixes a few small integers into one 32-bit seed (murmur3's finaliser per step). */
export function mixSeed(...parts: number[]): number {
  let h = 0x9e3779b9;
  for (const part of parts) {
    h ^= part >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}

/**
 * The day's seed. `secret` (env `BINGO_DAILY_SECRET` in the product) keeps
 * anyone with the source code from working out the bots' boards ahead of time.
 */
export function dailySeed(day: string, secret = ''): number {
  return fnv1a(`bingo-daily/v1|${day}|${secret}`);
}

/** Streams per purpose, so adding one never shifts another. */
const BOARD_STREAM = 1;
const ORDER_STREAM = 2;
const CALL_STREAM = 3;

export function dailyPlan(day: string, secret = ''): DailyPlan {
  const seed = dailySeed(day, secret);
  const levels = DAILY_LINEUPS[weekday(day)];
  // Each bot faces the player and two other bots.
  const opponents = [false, ...Array<boolean>(DAILY_BOTS - 1).fill(true)];
  const bots = levels.map((level, i) => {
    const seat = i + 1;
    const layout = chooseLayout(seededRng(mixSeed(seed, BOARD_STREAM, seat)), layoutStyleFor(level, opponents));
    return { seat, level, layout };
  });
  const order = shuffleWith(
    Array.from({ length: DAILY_SEATS }, (_, seat) => seat),
    seededRng(mixSeed(seed, ORDER_STREAM))
  );
  return { day, seed, bots, order };
}

/** The randomness for one bot call: fixed by the day, the seat and the calls made so far. */
export function dailyCallRng(seed: number, seat: number, callsSoFar: number): Rng {
  return seededRng(mixSeed(seed, CALL_STREAM, seat, callsSoFar));
}

/** A daily bot's call, from the same public view every bot gets. */
export function dailyBotCall(view: BotView, selfId: string, level: Level, seed: number, seat: number): number {
  return chooseCall(view, selfId, level, dailyCallRng(seed, seat, view.calledNumbers.length), DAILY_LETHAL);
}

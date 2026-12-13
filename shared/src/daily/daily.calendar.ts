/**
 * The daily challenge's calendar. Pure: every function takes the time it
 * works from, so tests pin it.
 *
 * A "day" is the calendar date in India (Asia/Kolkata, UTC+05:30 all year,
 * no daylight saving), written `YYYY-MM-DD`. The day changes at 00:00 IST,
 * which is 18:30 UTC the evening before.
 */

/** India Standard Time is UTC+05:30 all year. */
export const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** The first daily: Daily #1. */
export const DAILY_LAUNCH_DAY = '2026-12-13';

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `value` is a real `YYYY-MM-DD` date (not 2026-02-30). */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DAY_PATTERN.exec(value);
  if (!m) return false;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}

/** The IST day `now` (epoch ms) falls in. */
export function istDay(now: number): string {
  return new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Epoch ms of 00:00 IST at the start of `day`. */
export function dayStartMs(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - IST_OFFSET_MS;
}

/** Epoch ms when the next daily starts: the coming 00:00 IST. */
export function nextDayStartMs(now: number): number {
  return dayStartMs(istDay(now)) + DAY_MS;
}

/** `day` moved by `delta` whole days. */
export function addDays(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

/** Day of the week, 0 = Sunday ... 6 = Saturday. */
export function weekday(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The daily's number: #1 on the launch day, counting up one a day. */
export function dailyNumber(day: string): number {
  return Math.round((dayStartMs(day) - dayStartMs(DAILY_LAUNCH_DAY)) / DAY_MS) + 1;
}

export interface Streak {
  /** Days in a row with a ranked attempt, ending today, or yesterday when today's is still to play. */
  current: number;
  /** Longest such run ever. */
  best: number;
  /** The newest day with a ranked attempt, or null. */
  lastDay: string | null;
}

/**
 * Streak math over the days a player made a ranked attempt (any order,
 * duplicates fine). A streak stays alive through today until today's daily
 * is played: it breaks only once a whole day goes by without one.
 */
export function streakFrom(days: Iterable<string>, today: string): Streak {
  const set = new Set([...days].filter(isDay));
  const sorted = [...set].sort();
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const day of sorted) {
    run = prev !== null && addDays(prev, 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
    prev = day;
  }
  let current = 0;
  let cursor = set.has(today) ? today : addDays(today, -1);
  while (set.has(cursor)) {
    current += 1;
    cursor = addDays(cursor, -1);
  }
  return { current, best, lastDay: sorted.length ? sorted[sorted.length - 1] : null };
}

/**
 * Mixed into every day's seed (env `BINGO_DAILY_SECRET`), so nobody can work
 * out the bots' boards from the source code. Empty in dev and tests.
 */
export function dailySecret(): string {
  return process.env.BINGO_DAILY_SECRET ?? '';
}

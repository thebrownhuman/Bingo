import { createHmac } from 'node:crypto';

/**
 * Mixed into every day's seed, so nobody can work out the bots' boards from
 * the source code. In order:
 * - `BINGO_DAILY_SECRET`, when set;
 * - else HMAC-SHA256(`JWT_SECRET`, 'bingo-daily-seed') as hex, so a deploy
 *   needs no new env var (production always sets JWT_SECRET) and the daily
 *   seed never reveals the JWT secret itself;
 * - else '' (dev and tests).
 */
export function dailySecret(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BINGO_DAILY_SECRET) return env.BINGO_DAILY_SECRET;
  if (env.JWT_SECRET) return createHmac('sha256', env.JWT_SECRET).update('bingo-daily-seed').digest('hex');
  return '';
}

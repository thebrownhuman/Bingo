import { parseKey, seasonLabel } from './season.time';

/**
 * Season badges, one per podium place per season: `season-2026-11-1` is the
 * champion of November 2026, `-2` second, `-3` third. They sit in the same
 * `badges` map as every other badge (id -> when it was earned: the season's
 * last instant) but are handed out by the season sweep, not worked out from
 * an account's totals, so they are not in `BADGES`.
 */
export const SEASON_BADGE_PATTERN = /^season-(\d{4}-(?:0[1-9]|1[0-2]))-([123])$/;

const NAMES = { 1: 'Season champion', 2: 'Season runner-up', 3: 'Season third place' } as const;
const ICONS = { 1: '🥇', 2: '🥈', 3: '🥉' } as const;

export function seasonBadgeId(key: string, place: 1 | 2 | 3): string {
  return `season-${key}-${place}`;
}

/** A held badge map's season badges, shaped like the profile's other badges, newest season first. */
export function seasonBadgesHeld(held: Record<string, number>): { id: string; name: string; icon: string; how: string; earnedAt: number }[] {
  const out: { id: string; name: string; icon: string; how: string; earnedAt: number; key: string }[] = [];
  for (const [id, earnedAt] of Object.entries(held)) {
    const m = SEASON_BADGE_PATTERN.exec(id);
    if (!m || !parseKey(m[1])) continue;
    const place = Number(m[2]) as 1 | 2 | 3;
    out.push({
      id,
      key: m[1],
      name: `${NAMES[place]} ${seasonLabel(m[1])}`,
      icon: ICONS[place],
      how: 'Finish a monthly season in the top 3.',
      earnedAt,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : a.id < b.id ? -1 : 1)).map(({ key: _key, ...badge }) => badge);
}

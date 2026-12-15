import { PublicPlayer, TEAM_IDS, TeamId } from './models';
import { translate } from '../i18n/translate';
import { Lang } from '../i18n/types';

/**
 * Teams mode on the client (the rules live in shared/src/party/teams.ts):
 * two teams, Red and Blue. The first teammate to finish wins for the whole
 * team; both teams finishing on the same call is a draw.
 */
export const TEAM_NAMES: Readonly<Record<TeamId, string>> = { red: 'Red', blue: 'Blue' };

export function teamName(team: TeamId, lang: Lang = 'en'): string {
  return translate(lang, team === 'red' ? 'team.red' : 'team.blue');
}

/** "Red team" / "लाल टीम". */
export function teamTag(team: TeamId, lang: Lang = 'en'): string {
  return translate(lang, 'team.tag', { team: teamName(team, lang) });
}

/** The other team. */
export function otherTeam(team: TeamId): TeamId {
  return team === 'red' ? 'blue' : 'red';
}

/** A player's team, or null outside teams (and on older servers). */
export function teamOf(players: readonly PublicPlayer[], userId: string | null | undefined): TeamId | null {
  if (!userId) return null;
  return players.find((p) => p.userId === userId)?.team ?? null;
}

/** A team's players in join order, quitters included. */
export function teamMembers(players: readonly PublicPlayer[], team: TeamId): PublicPlayer[] {
  return players.filter((p) => p.team === team);
}

/** The first team with nobody on it, or null: the game can't start until both teams have a player. */
export function emptyTeam(players: readonly PublicPlayer[]): TeamId | null {
  return TEAM_IDS.find((t) => !players.some((p) => p.team === t)) ?? null;
}

/** The teams the winners are on, Red first: one team, or both for a draw. Empty outside teams. */
export function winningTeams(players: readonly PublicPlayer[], winnerUserIds: readonly string[]): TeamId[] {
  const ids = new Set(winnerUserIds);
  return TEAM_IDS.filter((t) => players.some((p) => p.team === t && ids.has(p.userId)));
}

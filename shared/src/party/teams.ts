/**
 * Teams mode: the room plays as two teams, Red and Blue. The host turns it
 * on in setup (`party:settings` `{ teams: 'on' }`) and arranges the seats
 * (shuffle, or move one seat at a time). Everyone plays their own board;
 * the first teammate to finish wins for the whole team, and finishers on
 * both teams on the same call make both teams winners (a draw). Teammates
 * see each other's boards during the game (`teammateBoards`); opponents
 * never do. The engine calls into here; the contract is on PublicPartyState.
 *
 * Pure functions over the party: no timers, no I/O.
 */
import { PartyState, PlayerState, TEAM_IDS, TEAMS_SETTINGS, TeamId, TeammateBoard, TeamsSetting } from '../types';

export const TEAMS_SETTING_ERROR = 'Teams must be on or off.';
export const TEAM_MOVE_ERROR = 'Pick a player in this room and the Red or Blue team.';
export const TEAMS_OFF_ERROR = 'Turn teams on first.';
export const TEAMS_EMPTY_ERROR = 'Each team needs at least one player.';
export const TEAMS_MIXED_ERROR = 'Change teams on their own, not with other settings.';

export const TEAM_NAMES: Readonly<Record<TeamId, string>> = { red: 'Red', blue: 'Blue' };

/** The `party:settings` keys that change teams. A patch with one of them carries nothing else. */
const TEAM_KEYS = ['teams', 'shuffleTeams', 'teamMove'] as const;

/** One change to the teams, from a `party:settings` patch. */
export type TeamsChange = { kind: 'set'; on: boolean } | { kind: 'shuffle' } | { kind: 'move'; userId: string; team: TeamId };

export function isTeamId(value: unknown): value is TeamId {
  return TEAM_IDS.includes(value as TeamId);
}

export function isTeamsSetting(value: unknown): value is TeamsSetting {
  return TEAMS_SETTINGS.includes(value as TeamsSetting);
}

export function teamsSettingOf(party: Pick<PartyState, 'teams'>): TeamsSetting {
  return party.teams === true ? 'on' : 'off';
}

/**
 * The teams change a settings patch asks for, or null when it names no team
 * key. Throws `makeError(message)` for an unknown value, or a patch that
 * mixes a team key with anything else (each change is its own event).
 */
export function parseTeamsPatch(input: Record<string, unknown>, makeError: (message: string) => Error): TeamsChange | null {
  const given = Object.keys(input).filter((key) => input[key] !== undefined);
  const teamKeys = given.filter((key) => (TEAM_KEYS as readonly string[]).includes(key));
  if (teamKeys.length === 0) return null;
  if (given.length > 1) throw makeError(TEAMS_MIXED_ERROR);
  const value = input[teamKeys[0]];
  switch (teamKeys[0]) {
    case 'teams':
      if (!isTeamsSetting(value)) throw makeError(TEAMS_SETTING_ERROR);
      return { kind: 'set', on: value === 'on' };
    case 'shuffleTeams':
      if (value !== true) throw makeError(TEAMS_SETTING_ERROR);
      return { kind: 'shuffle' };
    default: {
      const move = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      if (typeof move['userId'] !== 'string' || !isTeamId(move['team'])) throw makeError(TEAM_MOVE_ERROR);
      return { kind: 'move', userId: move['userId'], team: move['team'] };
    }
  }
}

/** Seats per team, quitters included. */
function sizes(players: Iterable<PlayerState>): Record<TeamId, number> {
  const count: Record<TeamId, number> = { red: 0, blue: 0 };
  for (const p of players) if (p.team) count[p.team] += 1;
  return count;
}

/** Where a new seat goes: the team with fewer seats, Red on a tie. */
export function smallerTeam(players: Iterable<PlayerState>): TeamId {
  const count = sizes(players);
  return count.red <= count.blue ? 'red' : 'blue';
}

/** Splits the seats Red, Blue, Red... in the order given. */
export function splitTeams(players: PlayerState[]): void {
  players.forEach((p, i) => {
    p.team = TEAM_IDS[i % 2];
  });
}

/** Turns teams on (split in join order) or off (every team cleared). */
export function setTeams(party: PartyState, on: boolean): void {
  if (on) {
    party.teams = true;
    splitTeams([...party.players.values()]);
    return;
  }
  delete party.teams;
  for (const p of party.players.values()) delete p.team;
}

/** A random split: sizes differ by at most one. */
export function shuffleTeams(party: PartyState, shuffle: <T>(items: T[]) => T[]): void {
  splitTeams(shuffle([...party.players.values()]));
}

/** Why the game can't start as the teams stand, or null. */
export function teamsStartBlock(party: PartyState): string | null {
  if (party.teams !== true) return null;
  const count = sizes(party.players.values());
  return count.red === 0 || count.blue === 0 ? TEAMS_EMPTY_ERROR : null;
}

/** What auto-start keys on: the teams and who is on which. */
export function teamsKey(party: PartyState): string {
  if (party.teams !== true) return 'off';
  return [...party.players.values()].map((p) => `${p.userId}:${p.team ?? ''}`).join(',');
}

/**
 * The turn order for a teams game: each team in its own shuffled order,
 * then alternating, Red, Blue, Red... The bigger team goes first, so an
 * uneven split still alternates as long as it can (3 v 2: R B R B R); with
 * even teams a random one goes first. Leftovers of the bigger team go last.
 */
export function teamTurnOrder(party: PartyState, shuffle: <T>(items: T[]) => T[]): string[] {
  const ids = (team: TeamId) => shuffle([...party.players.values()].filter((p) => p.team === team).map((p) => p.userId));
  const red = ids('red');
  const blue = ids('blue');
  const [first, second] = red.length > blue.length ? [red, blue] : blue.length > red.length ? [blue, red] : shuffle([red, blue]);
  const order: string[] = [];
  for (let i = 0; i < first.length || i < second.length; i++) {
    if (i < first.length) order.push(first[i]);
    if (i < second.length) order.push(second[i]);
  }
  return order;
}

/**
 * Who wins when `finisherUserIds` completed their boards on the same call:
 * outside teams, exactly them (co-winners); in a teams game, every player
 * still in the game on a finisher's team, both teams when both have one.
 * Join order, like the finishers.
 */
export function winnersFor(party: PartyState, finisherUserIds: string[]): string[] {
  if (party.teams !== true) return finisherUserIds;
  const teams = new Set(finisherUserIds.map((id) => party.players.get(id)?.team));
  return [...party.players.values()]
    .filter((p) => finisherUserIds.includes(p.userId) || (!p.quit && p.team !== undefined && teams.has(p.team)))
    .map((p) => p.userId);
}

/**
 * The side left alone after a quit or kick, which wins by default: the last
 * player outside teams, every player still in on the only team left in a
 * teams game. Null while both sides still have someone.
 */
export function lastSideStanding(party: PartyState): string[] | null {
  const remaining = [...party.players.values()].filter((p) => !p.quit);
  if (party.teams !== true) return remaining.length === 1 ? [remaining[0].userId] : null;
  if (remaining.length === 0) return null;
  const teams = new Set(remaining.map((p) => p.team));
  return teams.size === 1 ? remaining.map((p) => p.userId) : null;
}

/**
 * A player's board as their teammates see it: as it stood at the last call.
 * A God mode swap made since (see `swapOwnCells`) shows only after the next
 * call, like the public line count; once a call is made the swap's numbers
 * show where they are. With no swaps this is simply the board.
 */
export function boardAtLastCall(player: PlayerState, callsMade: number): (number | null)[] {
  const history = player.layoutHistory;
  const pending = history?.swaps.filter((s) => s.afterCalls >= callsMade) ?? [];
  if (!history || pending.length === 0) return [...player.layout];
  const board = [...player.layout];
  // Undo the newest swaps first.
  for (const swap of [...pending].reverse()) [board[swap.a], board[swap.b]] = [board[swap.b], board[swap.a]];
  return board;
}

/**
 * The boards `viewerId` may see besides their own: their teammates', in a
 * teams game that has started (in progress or finished). Empty for anyone
 * else and in setup. Never an opponent's. A bot seat gets them too, exactly
 * as a person in that seat would (as of the last call): team-aware bots and
 * hints play for the team from them (bot.strategy.ts, bot.lethal.ts).
 */
export function teammateBoards(party: PartyState, viewerId: string): TeammateBoard[] {
  const viewer = party.players.get(viewerId);
  if (party.teams !== true || party.status === 'setup' || !viewer || !viewer.team) return [];
  return [...party.players.values()]
    .filter((p) => p.userId !== viewerId && p.team === viewer.team)
    .map((p) => ({ userId: p.userId, layout: boardAtLastCall(p, party.calls.length) }));
}

/** "Ann turned teams on." and the like, for the settings notice. */
export function describeTeamsChange(hostName: string, change: TeamsChange, party: PartyState): string {
  switch (change.kind) {
    case 'set':
      return `${hostName} turned teams ${change.on ? 'on' : 'off'}.`;
    case 'shuffle':
      return `${hostName} shuffled the teams.`;
    case 'move': {
      const name = party.players.get(change.userId)?.displayName ?? 'a player';
      return `${hostName} moved ${name} to the ${TEAM_NAMES[change.team]} team.`;
    }
  }
}

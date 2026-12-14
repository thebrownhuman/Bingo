import { PublicPlayer, TeamId } from './models';
import { emptyTeam, otherTeam, teamMembers, teamName, teamOf, winningTeams } from './teams';

function player(userId: string, team: TeamId | null, extra: Partial<PublicPlayer> = {}): PublicPlayer {
  return {
    userId,
    displayName: userId,
    role: 'player',
    ready: true,
    connected: true,
    away: false,
    linesCompleted: 0,
    quit: false,
    team,
    ...extra,
  };
}

describe('teams', () => {
  const players = [player('ann', 'red'), player('bob', 'blue'), player('cat', 'red'), player('dan', 'blue', { quit: true })];

  it('names the two teams', () => {
    expect(teamName('red')).toBe('Red');
    expect(teamName('blue')).toBe('Blue');
    expect(otherTeam('red')).toBe('blue');
    expect(otherTeam('blue')).toBe('red');
  });

  it("finds a player's team, and none outside teams", () => {
    expect(teamOf(players, 'cat')).toBe('red');
    expect(teamOf(players, 'dan')).toBe('blue');
    expect(teamOf(players, 'zed')).toBeNull();
    expect(teamOf(players, null)).toBeNull();
    expect(teamOf([player('ann', null)], 'ann')).toBeNull();
    // An older server sends no team at all.
    const old: Partial<PublicPlayer> = player('ann', 'red');
    delete old.team;
    expect(teamOf([old as PublicPlayer], 'ann')).toBeNull();
  });

  it('lists a team in join order, quitters included', () => {
    expect(teamMembers(players, 'red').map((p) => p.userId)).toEqual(['ann', 'cat']);
    expect(teamMembers(players, 'blue').map((p) => p.userId)).toEqual(['bob', 'dan']);
  });

  it('spots an empty team', () => {
    expect(emptyTeam(players)).toBeNull();
    expect(emptyTeam([player('ann', 'red'), player('cat', 'red')])).toBe('blue');
    expect(emptyTeam([player('bob', 'blue')])).toBe('red');
  });

  it('names the winning team, or both for a draw', () => {
    expect(winningTeams(players, ['ann', 'cat'])).toEqual(['red']);
    expect(winningTeams(players, ['bob'])).toEqual(['blue']);
    expect(winningTeams(players, ['bob', 'ann', 'cat'])).toEqual(['red', 'blue']);
    expect(winningTeams(players, [])).toEqual([]);
    expect(winningTeams([player('ann', null)], ['ann'])).toEqual([]);
  });
});

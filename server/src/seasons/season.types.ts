/** One ranked player of a season: the row the leaderboard shows, without the viewer flag or avatar. */
export interface SeasonRow {
  rank: number;
  userId: string;
  /** The name the leaderboard showed when the season was frozen. */
  displayName: string;
  games: number;
  wins: number;
  /** Wins in a row, counting back from the season's last game. */
  streak: number;
}

/** A top-three finish. Ties share a place, so one place can have several holders. */
export interface Podium {
  userId: string;
  place: 1 | 2 | 3;
}

/** A season frozen at rollover. Written once, never changed. */
export interface ArchivedSeason {
  key: string;
  /** Epoch ms the standings were frozen. */
  frozenAt: number;
  /** The final standings, best first (at most SEASON_MAX_ROWS). */
  rows: SeasonRow[];
  /** Who earned a season badge. */
  podium: Podium[];
}

export interface SeasonFile {
  version: 1;
  /** Epoch ms of the oldest counted game ever seen; only ever moves back. Bounds which season keys are valid. */
  firstGameAt: number | null;
  seasons: ArchivedSeason[];
}

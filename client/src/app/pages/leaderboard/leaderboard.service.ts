import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { serverUrl } from '../../core/server.config';
import { PublicAvatar } from '../../core/avatars';

export type LeaderboardPeriod = 'all' | 'month' | 'week';

/** One ranked player, as `GET /api/leaderboard` sends it. */
export interface LeaderboardRow {
  rank: number;
  /** Opens their profile. Older servers leave it out. */
  userId?: string;
  avatar?: PublicAvatar | null;
  displayName: string;
  games: number;
  wins: number;
  /** wins / games, 0 to 1. */
  winRate: number;
  /** Wins in a row up to the newest game of the period. */
  streak: number;
  /** This row is the signed-in player. */
  you: boolean;
}

export interface Leaderboard {
  period: LeaderboardPeriod;
  generatedAt: number;
  rows: LeaderboardRow[];
  /** Your own row, even when it is past the rows sent; null with no game in the period. */
  me: LeaderboardRow | null;
}

/** One season's board, as `GET /api/leaderboard/seasons/:key` sends it. Rows have the leaderboard's shape; rank 0 is "not ranked yet". */
export interface SeasonBoard {
  key: string;
  /** English name of the month; the page names it in the player's language from `key`. */
  label: string;
  /** The running season (its numbers move) as opposed to a frozen past one. */
  current: boolean;
  /** Games a player needs to be ranked. */
  minGames: number;
  generatedAt: number;
  rows: LeaderboardRow[];
  me: LeaderboardRow | null;
}

/** `GET /api/leaderboard/seasons`: the running season and the past ones that had games, newest first. */
export interface SeasonList {
  current: string;
  minGames: number;
  seasons: { key: string; label: string }[];
}

/** The IST calendar month of an instant, `YYYY-MM`: how the server draws season edges (IST is a fixed UTC+05:30). */
export function istMonthKey(ms: number): string {
  const d = new Date(ms + (5 * 60 + 30) * 60 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Lives in the leaderboard chunk: only the lazy page uses it. */
@Injectable({ providedIn: 'root' })
export class LeaderboardService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  get(period: LeaderboardPeriod): Promise<Leaderboard> {
    const headers = new HttpHeaders({ Authorization: `Bearer ${this.auth.token}` });
    return firstValueFrom(this.http.get<Leaderboard>(`${serverUrl()}/api/leaderboard`, { headers, params: { period } }));
  }

  seasons(): Promise<SeasonList> {
    return firstValueFrom(this.http.get<SeasonList>(`${serverUrl()}/api/leaderboard/seasons`, { headers: this.headers() }));
  }

  /** One season's board; `key` is `YYYY-MM`, and null asks for the running season. */
  season(key: string | null, current: string | null = null): Promise<SeasonBoard> {
    // The running season is asked for by its key too; before the list has said which it is, the month in IST works it out.
    const k = key ?? current ?? istMonthKey(Date.now());
    return firstValueFrom(this.http.get<SeasonBoard>(`${serverUrl()}/api/leaderboard/seasons/${encodeURIComponent(k)}`, { headers: this.headers() }));
  }

  private headers(): HttpHeaders {
    return new HttpHeaders({ Authorization: `Bearer ${this.auth.token}` });
  }
}

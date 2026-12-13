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

/** Lives in the leaderboard chunk: only the lazy page uses it. */
@Injectable({ providedIn: 'root' })
export class LeaderboardService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  get(period: LeaderboardPeriod): Promise<Leaderboard> {
    const headers = new HttpHeaders({ Authorization: `Bearer ${this.auth.token}` });
    return firstValueFrom(this.http.get<Leaderboard>(`${serverUrl()}/api/leaderboard`, { headers, params: { period } }));
  }
}

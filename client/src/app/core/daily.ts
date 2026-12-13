import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { serverUrl } from './server.config';
import { BotLevel } from './models';

/**
 * The daily challenge: everyone plays the same seeded game against the same
 * three bots each day (IST), racing to win in the fewest calls. One ranked
 * attempt a day per account; later games that day and guests' games are
 * practice. See server/src/daily.
 */

export type DailyOutcome = 'playing' | 'won' | 'lost' | 'left';
export type DailyScope = 'all' | 'friends';

export interface DailyStreak {
  current: number;
  best: number;
  lastDay: string | null;
}

/** `GET /api/daily`. */
export interface DailyStatus {
  day: string;
  number: number;
  /** Epoch ms of the next daily (00:00 IST). */
  nextAt: number;
  serverNow: number;
  lineup: BotLevel[];
  you: { outcome: DailyOutcome; calls: number | null; rank: number | null } | null;
  streak: DailyStreak | null;
  canRank: boolean;
}

export interface DailyBoardRow {
  rank: number | null;
  displayName: string;
  outcome: DailyOutcome;
  calls: number | null;
  finishedAt: number | null;
  you: boolean;
}

/** `GET /api/daily/board`. */
export interface DailyBoard {
  day: string;
  number: number;
  scope: DailyScope;
  rows: DailyBoardRow[];
  me: DailyBoardRow | null;
  players: number;
  winners: number;
}

@Injectable({ providedIn: 'root' })
export class DailyService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  private headers(): HttpHeaders {
    const token = this.auth.token;
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  status(): Promise<DailyStatus> {
    return firstValueFrom(this.http.get<DailyStatus>(`${serverUrl()}/api/daily`, { headers: this.headers() }));
  }

  board(day: string, scope: DailyScope = 'all'): Promise<DailyBoard> {
    return firstValueFrom(this.http.get<DailyBoard>(`${serverUrl()}/api/daily/board`, { headers: this.headers(), params: { day, scope } }));
  }
}

/** "Won in 17", "Lost", "Left", "Playing": what a ranked attempt came to. */
export function outcomeLabel(outcome: DailyOutcome, calls: number | null): string {
  switch (outcome) {
    case 'won':
      return `Won in ${calls}`;
    case 'lost':
      return 'Lost';
    case 'left':
      return 'Left';
    default:
      return 'Playing';
  }
}

/** The plain-text share line: "Bingo Daily #42: won in 17 calls 🔥5". */
export function dailyShareLine(number: number, outcome: DailyOutcome, calls: number | null, streak: number): string {
  const result = outcome === 'won' ? `won in ${calls} ${calls === 1 ? 'call' : 'calls'}` : outcome === 'left' ? 'left early' : 'lost';
  return `Bingo Daily #${number}: ${result}${streak > 0 ? ` 🔥${streak}` : ''}`;
}

/** "5h 03m" / "12m 09s" / "45s" until the next daily. */
export function countdownLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h}h ${pad(m)}m`;
  if (m > 0) return `${m}m ${pad(s)}s`;
  return `${s}s`;
}

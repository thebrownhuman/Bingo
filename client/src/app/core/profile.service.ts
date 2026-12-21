import { Injectable, inject, signal } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';
import { serverUrl } from './server.config';
import { PublicAvatar } from './avatars';
import { BotLevel, WinPattern } from './models';

export interface ProfileBadge {
  id: string;
  name: string;
  icon: string;
  how: string;
  /** Epoch ms; 0 for one earned before badges were tracked; null while locked. */
  earnedAt: number | null;
}

export interface ProfileRecentGame {
  playedAt: string;
  won: boolean;
  coWin: boolean;
  quit: boolean;
  calls: number | null;
  lines: number | null;
  opponents: string[];
  winners: string[] | null;
  /** Only on a 6x6 game (6 lines win); absent means 5x5. */
  boardSize?: 6;
  /** Only on a Speed game (10 s turns, fast bots). */
  speed?: true;
  /** Only on a Blind mode game. */
  blind?: true;
  /** Only on a pattern game (`lines` is then pattern cells marked); absent means Classic. */
  pattern?: Exclude<WinPattern, 'classic'>;
}

export interface ProfileRival {
  userId: string;
  displayName: string;
  avatar: PublicAvatar | null;
  wins: number;
  losses: number;
  games: number;
}

/** GET /api/profile/:userId (server/src/profile/profile.routes.ts). */
export interface Profile {
  userId: string;
  displayName: string;
  avatar: PublicAvatar | null;
  memberSince: number | null;
  you: boolean;
  stats: {
    games: number;
    wins: number;
    coWins: number;
    winRate: number;
    currentStreak: number;
    bestStreak: number;
    /** Fewest calls in a 5x5 win. */
    fastestWin: number | null;
    /** Fewest calls in a 6x6 win; missing from servers before 6x6 had its own. */
    fastestWin6?: number | null;
    bots: Record<BotLevel, { games: number; wins: number }>;
  };
  badges: ProfileBadge[];
  recent: ProfileRecentGame[];
  /** You against this player: your wins, their wins, games together. Null on your own profile or before you've met. */
  versus: { wins: number; losses: number; games: number } | null;
  /** Best-of series together, from your side; missing from servers before series records. */
  seriesVersus?: { wins: number; losses: number; series: number } | null;
  rivals: ProfileRival[];
}

/**
 * Profiles and your own avatar. `myAvatar` is loaded once per session (and
 * kept in step with every change you make), so the lobby and anything else
 * that shows you can use it without asking again.
 */
@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  /** Your avatar; undefined until loaded, null for the default look. */
  readonly myAvatar = signal<PublicAvatar | null | undefined>(undefined);
  private loading: Promise<void> | null = null;

  private headers(): HttpHeaders {
    return new HttpHeaders({ Authorization: `Bearer ${this.auth.token}` });
  }

  async get(userId: string): Promise<Profile> {
    const id = encodeURIComponent(userId);
    const profile = await firstValueFrom(this.http.get<Profile>(`${serverUrl()}/api/profile/${id}`, { headers: this.headers() }));
    if (profile.you) this.myAvatar.set(profile.avatar);
    return profile;
  }

  /** Loads your avatar once (signed-in accounts only); later calls reuse it. Never throws. */
  loadMine(): Promise<void> {
    if (!this.auth.user || this.auth.isGuest) return Promise.resolve();
    this.loading ??= this.get('me').then(
      () => undefined,
      () => {
        // Leave the default look; a later call can try again.
        this.loading = null;
      },
    );
    return this.loading;
  }

  async setEmoji(emoji: string, color: string): Promise<PublicAvatar | null> {
    const res = await firstValueFrom(
      this.http.put<{ avatar: PublicAvatar | null }>(`${serverUrl()}/api/profile/me/avatar`, { emoji, color }, { headers: this.headers() }),
    );
    this.myAvatar.set(res.avatar);
    return res.avatar;
  }

  async uploadPhoto(photo: Blob): Promise<PublicAvatar | null> {
    const headers = this.headers().set('Content-Type', photo.type || 'application/octet-stream');
    const res = await firstValueFrom(this.http.post<{ avatar: PublicAvatar | null }>(`${serverUrl()}/api/profile/me/photo`, photo, { headers }));
    this.myAvatar.set(res.avatar);
    return res.avatar;
  }

  async removePhoto(): Promise<PublicAvatar | null> {
    const res = await firstValueFrom(this.http.delete<{ avatar: PublicAvatar | null }>(`${serverUrl()}/api/profile/me/photo`, { headers: this.headers() }));
    this.myAvatar.set(res.avatar);
    return res.avatar;
  }

  async resetAvatar(): Promise<void> {
    await firstValueFrom(this.http.delete(`${serverUrl()}/api/profile/me/avatar`, { headers: this.headers() }));
    this.myAvatar.set(null);
  }

  /** Forget everything on sign-out. */
  reset(): void {
    this.myAvatar.set(undefined);
    this.loading = null;
  }
}

import { Injectable, Signal, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthService } from './auth.service';
import { BROWSER_WINDOW } from './browser-window';
import { HapticsService } from './haptics.service';
import { PartyStatus, PublicPartyState } from './models';
import { SocketService } from './socket.service';
import { SoundService } from './sound.service';
import { WakeLockService } from './wake-lock.service';

interface Snapshot {
  roomCode: string;
  status: PartyStatus;
  turnUserId: string | null;
  playerIds: string[];
}

/**
 * Phone-side effects of the live game, driven only by the room state the
 * socket already keeps (so the game screen itself needs no hooks):
 *
 * - keeps the screen on while you play a game in progress on its screen,
 *   and lets it sleep when the game ends or you leave;
 * - vibrates when your turn comes up (while the tab is on screen) and when you win;
 * - chimes when a player joins the room you are setting up.
 *
 * The other game sounds (number called, your turn, line, win/lose) and the
 * spoken calls are played by the game room. Created at app start (see app.config).
 *
 * An offline game (`/offline/room/:code`, or a hotspot guest's
 * `/offline/join/room/:code`) has no socket: its transport hands its state
 * and your seat to `localGame`, read instead of the socket there.
 */
@Injectable({ providedIn: 'root' })
export class GameEffectsService {
  private readonly socket = inject(SocketService);
  /** The game on this tab's offline screens, set by the offline transports; read under `/offline/` only. */
  readonly localGame = signal<{ state: Signal<PublicPartyState | null>; meId: string } | null>(null);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly haptics = inject(HapticsService);
  private readonly sound = inject(SoundService);
  private readonly wakeLock = inject(WakeLockService);
  private readonly browser = inject(BROWSER_WINDOW);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  /** The room code in `/room/:code`, upper-cased; null on any other screen. */
  private readonly roomOnScreen = computed(() => roomCodeFromUrl(this.url()));
  private last: Snapshot | null = null;

  constructor() {
    effect(() => {
      const offline = this.url().startsWith('/offline/');
      const local = offline ? this.localGame() : null;
      const state = offline ? (local?.state() ?? null) : this.socket.state();
      const onScreen = this.roomOnScreen();
      const myId = offline ? (local?.meId ?? null) : (this.auth.current()?.user.userId ?? null);
      untracked(() => this.update(state, onScreen, myId));
    });
  }

  private update(state: PublicPartyState | null, onScreen: string | null, myId: string | null): void {
    const shown = state && onScreen === state.roomCode.toUpperCase() ? state : null;
    const me = shown?.players.find((p) => p.userId === myId);
    if (!shown || !me || me.quit || myId === null) {
      // Not playing on this screen (another page, left, quit, signed out).
      this.wakeLock.hold(false);
      this.last = null;
      return;
    }
    this.wakeLock.hold(shown.status === 'in_progress');

    const next: Snapshot = {
      roomCode: shown.roomCode,
      status: shown.status,
      turnUserId: shown.status === 'in_progress' ? shown.currentTurnUserId : null,
      playerIds: shown.players.map((p) => p.userId),
    };
    const prev = this.last;
    this.last = next;
    if (!prev || prev.roomCode !== next.roomCode) return;

    if (prev.status === 'in_progress' && next.status === 'finished') {
      if (shown.winnerUserIds.includes(myId)) this.haptics.win();
      return;
    }
    if (next.status === 'in_progress' && next.turnUserId === myId && prev.turnUserId !== myId && this.visible()) {
      this.haptics.yourTurn();
    }
    if (prev.status === 'setup' && next.status === 'setup') {
      const joined = next.playerIds.some((id) => id !== myId && !prev.playerIds.includes(id));
      if (joined) this.sound.playerJoined();
    }
  }

  /** The tab is on screen (a buzz for a hidden tab is left to push alerts). */
  private visible(): boolean {
    try {
      return this.browser.document.visibilityState !== 'hidden';
    } catch {
      return true;
    }
  }
}

/** `/room/7k4p?x=1` (or `/offline/room/7k4p`, `/offline/join/room/7k4p`) → `7K4P`; null for any other route. */
export function roomCodeFromUrl(url: string): string | null {
  const match = /^\/(?:offline\/(?:join\/)?)?room\/([^/?#]+)/.exec(url);
  return match ? decodeURIComponent(match[1]).toUpperCase() : null;
}

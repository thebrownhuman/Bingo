import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { pickBotLevel } from '../components/bot-level/bot-level-dialog.component';
import { AuthService } from '../core/auth.service';
import { BROWSER_WINDOW } from '../core/browser-window';
import { FlashService } from '../core/flash.service';
import { GUEST_NAME_HINT, GUEST_NAME_MAX, guestNameError, tidyGuestName } from '../core/guest-name';
import { ThemeService } from '../core/theme.service';
import { AppDialog } from '../ui/app-dialog.service';
import { FieldComponent, FieldInputDirective } from '../ui/field.component';
import { IconComponent } from '../ui/icon.component';
import { LocalGameTransport, OFFLINE_STORAGE } from './local-game.transport';
import { loadHistory, loadOfflinePlayer, OfflineGameRecord, saveOfflineName } from './offline-store';

/**
 * `/offline`: start or resume a game against bots on this device, host or
 * join a game with phones nearby, and the games played here. Nothing on this
 * page needs the network or an account.
 */
@Component({
  selector: 'app-offline-home',
  imports: [FormsModule, FieldComponent, FieldInputDirective, IconComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <button type="button" class="icon-btn icon-btn--plain js-offline-back" [attr.aria-label]="signedIn ? 'Back to lobby' : 'Back to sign in'"
              (click)="back()">
        <svg icon="back" />
      </button>
      <span class="spacer"></span>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="Switch light or dark theme"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>
    <main class="main auth js-offline-home">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <h1 class="logo__word">Play offline</h1>
        <p class="logo__tag">Bots on this device, or friends on one Wi-Fi. No internet needed.</p>
      </section>

      @if (!online()) {
        <p class="notice js-offline-hint" role="status"><svg icon="wifi-off" /><span>You're offline. Games with bots and with phones nearby still work.</span></p>
      }
      @if (errorMessage(); as err) {
        <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err }}</span></p>
      }

      @if (resumable(); as code) {
        <section class="card js-resume" aria-labelledby="resume-h">
          <h2 class="card__title" id="resume-h">Game in progress</h2>
          <p class="muted">Room {{ code }} is where you left it.</p>
          <button type="button" class="btn btn--primary btn--block js-resume-game" (click)="resume(code)">Resume game</button>
        </section>
      }

      <form class="card auth__form" aria-labelledby="offline-h" (ngSubmit)="start()" novalidate>
        <h2 class="card__title" id="offline-h">Play with bots</h2>
        <app-field label="Your name" [hint]="hint" [error]="nameError()">
          <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                 spellcheck="false" [attr.maxlength]="maxLength" />
        </app-field>
        <button type="submit" class="btn btn--primary btn--block js-offline-start">
          <svg icon="bolt" />{{ resumable() ? 'Start a new game' : 'Start game' }}
        </button>
        <p class="auth__foot">Offline games stay on this device. They don't count toward your stats or the leaderboard.</p>
      </form>

      <section class="card js-lan-entry" aria-labelledby="lan-h">
        <h2 class="card__title" id="lan-h">Play with friends nearby</h2>
        <p class="muted">Up to 8 phones on one Wi-Fi or one phone's hotspot. Nothing goes over the internet.</p>
        <button type="button" class="btn btn--block js-lan-host" (click)="go('/offline/host')"><svg icon="devices" />Host on this phone</button>
        <button type="button" class="btn btn--block js-lan-join" (click)="go('/offline/join')"><svg icon="qr" />Join a phone</button>
      </section>

      <section class="card js-offline-history" aria-labelledby="history-h">
        <h2 class="card__title" id="history-h">Offline games</h2>
        @if (history().length === 0) {
          <p class="muted js-history-empty">Games you finish here show up in this list.</p>
        } @else {
          <ul class="history">
            @for (game of history(); track game.roomCode + game.finishedAt) {
              <li class="history__row js-history-row">
                <span class="history__when">{{ when(game) }}</span>
                <span class="history__what"><b>{{ outcome(game) }}</b> · {{ opponents(game) }} · {{ game.calls }} calls</span>
              </li>
            }
          </ul>
        }
      </section>
    </main>
  `,
  styles: `
    .history{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
    .history__row{display:flex;flex-direction:column;gap:2px;padding:8px 0;border-top:var(--bw-line) solid var(--line)}
    .history__row:first-child{border-top:0}
    .history__when{font-size:var(--fs-xs);color:var(--ink-2)}
    .history__what{font-size:var(--fs-sm)}
  `,
})
export class OfflineHomeComponent implements OnInit {
  private readonly transport = inject(LocalGameTransport);
  private readonly store = inject(OFFLINE_STORAGE);
  private readonly router = inject(Router);
  private readonly dialogs = inject(AppDialog);
  private readonly flash = inject(FlashService);
  private readonly win = inject(BROWSER_WINDOW);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  readonly theme = inject(ThemeService);
  readonly hint = GUEST_NAME_HINT;
  readonly maxLength = GUEST_NAME_MAX;
  /** Signed in with an account (not a guest pass): Back goes to the lobby. */
  readonly signedIn = !!this.auth.user && !this.auth.isGuest;
  private readonly accountName = this.signedIn ? (this.auth.user?.displayName ?? null) : null;

  name = loadOfflinePlayer(this.store).name ?? this.accountName ?? '';
  readonly nameError = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);
  readonly online = signal(this.win.navigator?.onLine !== false);
  readonly history = signal<OfflineGameRecord[]>(loadHistory(this.store));
  readonly resumable = computed(() => {
    const s = this.transport.state();
    return s && s.status !== 'finished' ? s.roomCode : null;
  });

  ngOnInit(): void {
    const carried = this.flash.consume();
    if (carried) this.errorMessage.set(carried);
    const sync = () => this.online.set(this.win.navigator?.onLine !== false);
    this.win.addEventListener?.('online', sync);
    this.win.addEventListener?.('offline', sync);
    this.destroyRef.onDestroy(() => {
      this.win.removeEventListener?.('online', sync);
      this.win.removeEventListener?.('offline', sync);
    });
  }

  back(): void {
    void this.router.navigate([this.signedIn ? '/lobby' : '/login']);
  }

  go(url: string): void {
    void this.router.navigateByUrl(url);
  }

  resume(code: string): void {
    void this.router.navigate(['/offline/room', code]);
  }

  async start(): Promise<void> {
    const name = tidyGuestName(this.name);
    // An account's own name is always fine; a typed one follows the guest name rules.
    const problem = name === this.accountName ? null : guestNameError(name);
    this.nameError.set(problem);
    this.errorMessage.set(null);
    if (problem) return;
    const level = await pickBotLevel(this.dialogs, {
      heading: 'Play with bots',
      body: 'A game against a bot on this device. It works with no connection and is kept here only. Add more bots in the room.',
      confirmLabel: 'Start game',
    });
    if (!level) return;
    saveOfflineName(this.store, name);
    const ack = this.transport.newGame(name, level);
    const code = ack['roomCode'];
    if (!ack.ok || typeof code !== 'string') {
      this.errorMessage.set(ack.error ?? "Couldn't start the game.");
      return;
    }
    await this.router.navigate(['/offline/room', code]);
  }

  when(game: OfflineGameRecord): string {
    return new Date(game.finishedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }

  outcome(game: OfflineGameRecord): string {
    const won = game.winnerUserIds.includes(game.you);
    if (game.winnerUserIds.length === 0) return 'No winner';
    if (won) return game.winnerUserIds.length > 1 ? 'You tied' : 'You won';
    const names = game.players.filter((p) => game.winnerUserIds.includes(p.userId)).map((p) => p.displayName);
    return `${names.join(' and ') || 'A bot'} won`;
  }

  opponents(game: OfflineGameRecord): string {
    const others = game.players.filter((p) => p.userId !== game.you);
    return `vs ${others.map((p) => p.displayName).join(', ') || 'nobody'}`;
  }
}

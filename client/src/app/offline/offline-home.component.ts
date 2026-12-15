import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { pickBotLevel } from '../components/bot-level/bot-level-dialog.component';
import { AuthService } from '../core/auth.service';
import { BROWSER_WINDOW } from '../core/browser-window';
import { FlashService } from '../core/flash.service';
import { GUEST_NAME_MAX, guestNameError, guestNameHint, tidyGuestName } from '../core/guest-name';
import { I18nService } from '../i18n/i18n.service';
import { LangSwitchComponent } from '../i18n/lang-switch.component';
import { TPipe, TnPipe, TrPipe } from '../i18n/t.pipe';
import { joinNamesIn, localeOf } from '../i18n/translate';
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
  imports: [TPipe, TnPipe, TrPipe, LangSwitchComponent, FormsModule, FieldComponent, FieldInputDirective, IconComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <button type="button" class="icon-btn icon-btn--plain js-offline-back" [attr.aria-label]="(signedIn ? 'go.backLobby' : 'login.backToSignIn') | t"
              (click)="back()">
        <svg icon="back" />
      </button>
      <span class="spacer"></span>
      <app-lang-switch />
      <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'common.theme' | t"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>
    <main class="main auth js-offline-home">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <h1 class="logo__word">{{ 'off.title' | t }}</h1>
        <p class="logo__tag">{{ 'off.tag' | t }}</p>
      </section>

      @if (!online()) {
        <p class="notice js-offline-hint" role="status"><svg icon="wifi-off" /><span>{{ 'off.offlineHint' | t }}</span></p>
      }
      @if (errorMessage(); as err) {
        <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err | tr }}</span></p>
      }

      @if (resumable(); as code) {
        <section class="card js-resume" aria-labelledby="resume-h">
          <h2 class="card__title" id="resume-h">{{ 'off.inProgress' | t }}</h2>
          <p class="muted">{{ 'off.leftIt' | t: { code } }}</p>
          <button type="button" class="btn btn--primary btn--block js-resume-game" (click)="resume(code)">{{ 'off.resume' | t }}</button>
        </section>
      }

      <form class="card auth__form" aria-labelledby="offline-h" (ngSubmit)="start()" novalidate>
        <h2 class="card__title" id="offline-h">{{ 'login.bots' | t }}</h2>
        <app-field [label]="'gj.name' | t" [hint]="hint()" [error]="nameError()">
          <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                 spellcheck="false" [attr.maxlength]="maxLength" />
        </app-field>
        <button type="submit" class="btn btn--primary btn--block js-offline-start">
          <svg icon="bolt" />{{ (resumable() ? 'off.startNew' : 'room.startGame') | t }}
        </button>
        <p class="auth__foot">{{ 'off.stays' | t }}</p>
      </form>

      <section class="card js-lan-entry" aria-labelledby="lan-h">
        <h2 class="card__title" id="lan-h">{{ 'off.nearby' | t }}</h2>
        <p class="muted">{{ 'off.nearbyHelp' | t }}</p>
        <button type="button" class="btn btn--block js-lan-host" (click)="go('/offline/host')"><svg icon="devices" />{{ 'off.host' | t }}</button>
        <button type="button" class="btn btn--block js-lan-join" (click)="go('/offline/join')"><svg icon="qr" />{{ 'off.join' | t }}</button>
      </section>

      <section class="card js-offline-history" aria-labelledby="history-h">
        <h2 class="card__title" id="history-h">{{ 'off.games' | t }}</h2>
        @if (history().length === 0) {
          <p class="muted js-history-empty">{{ 'off.empty' | t }}</p>
        } @else {
          <ul class="history">
            @for (game of history(); track game.roomCode + game.finishedAt) {
              <li class="history__row js-history-row">
                <span class="history__when">{{ when(game) }}</span>
                <span class="history__what"><b>{{ outcome(game) }}</b> · {{ opponents(game) }} · {{ 'off.calls' | tn: game.calls }}</span>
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
  private readonly i18n = inject(I18nService);
  readonly hint = computed(() => guestNameHint(this.i18n.lang()));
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
    const problem = name === this.accountName ? null : guestNameError(name, this.i18n.lang());
    this.nameError.set(problem);
    this.errorMessage.set(null);
    if (problem) return;
    const level = await pickBotLevel(this.dialogs, {
      heading: this.i18n.t('login.bots'),
      body: this.i18n.t('off.botBody'),
      confirmLabel: this.i18n.t('room.startGame'),
    });
    if (!level) return;
    saveOfflineName(this.store, name);
    const ack = this.transport.newGame(name, level);
    const code = ack['roomCode'];
    if (!ack.ok || typeof code !== 'string') {
      this.errorMessage.set(this.i18n.tr(ack.error ?? "Couldn't start the game."));
      return;
    }
    await this.router.navigate(['/offline/room', code]);
  }

  when(game: OfflineGameRecord): string {
    return new Date(game.finishedAt).toLocaleString(localeOf(this.i18n.lang()), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }

  outcome(game: OfflineGameRecord): string {
    const won = game.winnerUserIds.includes(game.you);
    if (game.winnerUserIds.length === 0) return this.i18n.t('off.noWinner');
    if (won) return this.i18n.t(game.winnerUserIds.length > 1 ? 'off.tied' : 'off.won');
    const names = game.players.filter((p) => game.winnerUserIds.includes(p.userId)).map((p) => p.displayName);
    return this.i18n.t('off.xWon', { names: names.length ? joinNamesIn(this.i18n.lang(), names) : this.i18n.t('off.aBot') });
  }

  opponents(game: OfflineGameRecord): string {
    const others = game.players.filter((p) => p.userId !== game.you);
    return this.i18n.t('off.vs', { names: others.map((p) => p.displayName).join(', ') || this.i18n.t('off.nobody') });
  }
}

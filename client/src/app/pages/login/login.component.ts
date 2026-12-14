import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { FlashService } from '../../core/flash.service';
import { safeRedirect } from '../../core/invite';
import { ThemeService } from '../../core/theme.service';
import { openHowToPlay } from '../../components/how-to-play/how-to-play.component';
import { openQrScanner } from '../../components/qr-scanner/open-qr-scanner';
import { AppDialog } from '../../ui/app-dialog.service';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { guestCodeError, normalizeGuestCode } from './guest-code';

/** Cells of the decorative hero card, and which of them are stamped. */
const HERO_CELLS = [7, 19, 3, 24, 12, 15, 1, 22, 9, 18, 4, 25, 13, 6, 21, 11, 8, 17, 20, 2, 23, 14, 5, 16, 10];
const HERO_HITS = new Set([7, 19, 3, 24, 12, 1, 9, 4, 25, 13, 6, 21, 8, 17, 16]);

@Component({
  selector: 'app-login',
  imports: [FormsModule, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent, ConnectionBannerComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Here, not in the global stylesheet: global CSS counts towards the initial bundle.
  styles: [`
    .guest-or{display:flex;align-items:center;gap:10px;color:var(--ink-2);font-size:var(--fs-sm)}
    .guest-or::before,.guest-or::after{content:'';flex:1;border-top:1.5px solid var(--line)}
    .guest-code{font:700 24px/1 var(--font-display);letter-spacing:.35em;text-transform:uppercase}
  `],
  template: `
    <header class="topbar">
      <span class="spacer"></span>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="How to play" aria-haspopup="dialog" (click)="howToPlay()">
        <svg icon="help" />
      </button>
      <button type="button" class="icon-btn icon-btn--plain" aria-label="Switch light or dark theme"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>
    <app-connection-banner />
    <main class="main auth">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <h1 class="logo__word">Bingo Party</h1>
        <p class="logo__tag">Five lines wins. Bring friends and phones.</p>
        <div class="auth__art" aria-hidden="true">
          <div class="mini">
            @for (n of heroCells; track n) {<i [class.h]="heroHits.has(n)">{{ n }}</i>}
          </div>
          <div class="letters">
            <span class="letter is-on">B</span><span class="letter is-on">I</span><span class="letter">N</span><span class="letter">G</span><span class="letter">O</span>
          </div>
        </div>
      </section>
      @if (guestStep()) {
        <form class="card auth__form js-guest-step" aria-labelledby="guest-code-h" (ngSubmit)="goToRoom()" novalidate>
          <h2 class="card__title" id="guest-code-h">Play as guest</h2>
          <p class="auth__foot">Enter the room code from your friend's invite. Guests play in that room only; nothing is saved.</p>
          <app-field label="Room code" hint="4 characters, like 7K4P. You can paste the invite link." [error]="codeError()">
            <input #codeInput fieldInput name="roomCode" class="guest-code" [value]="code()" (input)="onCodeInput($event)"
                   autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" />
          </app-field>
          <button type="submit" class="btn btn--primary btn--block js-code-next">Next</button>
          <button type="button" class="btn btn--block js-scan" (click)="scanToJoin()"><svg icon="qr" />Scan to join</button>
          <button type="button" class="btn btn--ghost btn--block js-code-back" (click)="closeGuest()">Back to sign in</button>
        </form>
      } @else {
        <form class="card auth__form" aria-labelledby="signin-h" (ngSubmit)="submit()" novalidate>
          @if (errorMessage(); as err) {
            <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err }}</span></p>
          } @else if (notice(); as note) {
            <p class="notice notice--warn" role="status"><svg icon="lock" /><span>{{ note }}</span></p>
          } @else if (inviteCode) {
            <p class="notice notice--ticket" role="status"><span class="k">Invite</span><span>Sign in to join room <b>{{ inviteCode }}</b></span></p>
          }
          <h2 class="card__title" id="signin-h">Sign in</h2>
          <app-field label="Username">
            <input fieldInput name="username" [(ngModel)]="username" autocomplete="username" autocapitalize="none"
                   spellcheck="false" [readonly]="loading()" [attr.aria-disabled]="loading() ? 'true' : null" />
          </app-field>
          <app-field label="Password" [revealable]="true">
            <input fieldInput type="password" name="password" [(ngModel)]="password" autocomplete="current-password"
                   [readonly]="loading()" [attr.aria-disabled]="loading() ? 'true' : null" />
          </app-field>
          <label class="check"><input type="checkbox" name="rememberMe" [(ngModel)]="rememberMe" />Remember me on this device</label>
          <button type="submit" class="btn btn--primary btn--block" [busy]="loading()">
            {{ loading() ? 'Signing in…' : 'Sign in' }}
          </button>
          <p class="auth__foot">No account? Your host adds players.</p>
          <p class="guest-or" aria-hidden="true">or</p>
          <button #guestButton type="button" class="btn btn--block js-play-guest" (click)="openGuest()">Play as guest</button>
          <button type="button" class="btn btn--block js-scan" (click)="scanToJoin()"><svg icon="qr" />Scan to join</button>
          <button type="button" class="btn btn--block js-daily-guest-link" (click)="playDaily()"><svg icon="bolt" />Today's daily challenge</button>
          <button type="button" class="btn btn--block js-offline" (click)="playOffline()"><svg icon="users" />Play with bots</button>
          <p class="auth__foot">Have a room code from a friend? Guests play in that room only; nothing is saved.</p>
        </form>
      }
    </main>
  `,
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(AppDialog);
  readonly theme = inject(ThemeService);

  readonly heroCells = HERO_CELLS;
  readonly heroHits = HERO_HITS;

  username = '';
  password = '';
  rememberMe = false;
  readonly loading = signal(false);
  /** Carried in from elsewhere, e.g. "Session expired, please sign in again." */
  readonly notice = signal<string | null>(inject(FlashService).consume());
  readonly errorMessage = signal<string | null>(null);

  /** Where to go after signing in, e.g. `/join/7K4P` from an invite link. */
  private readonly redirect = safeRedirect(inject(ActivatedRoute).snapshot.queryParamMap.get('redirect'));
  /** Shown above the form when the visitor arrived through an invite link. */
  readonly inviteCode = this.redirect?.match(/^\/join\/([A-Za-z0-9]{4})$/)?.[1]?.toUpperCase() ?? null;

  /** "Play as guest": the room-code step shown in place of the sign-in form. `?guest=1` opens it (with `&code=` filled in). */
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly injector = inject(Injector);
  private readonly codeInput = viewChild<ElementRef<HTMLInputElement>>('codeInput');
  private readonly guestButton = viewChild<ElementRef<HTMLButtonElement>>('guestButton');
  readonly guestStep = signal(this.query.get('guest') === '1');
  readonly code = signal(normalizeGuestCode(this.query.get('code') ?? ''));
  readonly codeError = signal<string | null>(guestCodeError(this.code(), false));

  /** Today's daily challenge as a guest: its own screen asks for a name. */
  playDaily(): void {
    void this.router.navigate(['/daily']);
  }

  /** A game against bots on this device: works with no network at all. */
  playOffline(): void {
    void this.router.navigate(['/offline']);
  }

  howToPlay(): void {
    openHowToPlay(this.dialogs);
  }

  openGuest(): void {
    this.guestStep.set(true);
    this.focusAfterRender(() => this.codeInput());
  }

  closeGuest(): void {
    this.guestStep.set(false);
    this.focusAfterRender(() => this.guestButton());
  }

  /**
   * "Scan to join" for signed-out visitors: a good scan goes to the invite
   * link's screen (name, or sign in). "Type instead" opens the room-code step.
   */
  async scanToJoin(): Promise<void> {
    const outcome = await openQrScanner(this.dialogs);
    if (outcome === 'type' || outcome === 'unavailable') this.openGuest();
  }

  /** Typed or pasted: tidy it in place (a pasted invite link becomes its code) and flag bad characters at once. */
  onCodeInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const code = normalizeGuestCode(input.value);
    input.value = code;
    this.code.set(code);
    this.codeError.set(guestCodeError(code, false));
  }

  /** On to the invite link's screen, which asks for a name and checks the code with the server. */
  goToRoom(): void {
    const problem = guestCodeError(this.code(), true);
    this.codeError.set(problem);
    if (problem) {
      this.codeInput()?.nativeElement.focus();
      return;
    }
    this.router.navigate(['/join', this.code()]);
  }

  private focusAfterRender(target: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
  }

  async submit(): Promise<void> {
    if (this.loading()) return;
    if (!this.username.trim() || !this.password) {
      this.errorMessage.set('Enter a username and password.');
      return;
    }
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      await this.auth.login(this.username.trim(), this.password, this.rememberMe);
      this.router.navigateByUrl(this.redirect ?? '/lobby');
    } catch (err) {
      const unreachable = (err as { status?: number })?.status === 0;
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ??
        (unreachable
          ? "Couldn't reach Bingo Party. Check your connection and try again."
          : "Couldn't sign in. Check your username and password.");
      this.errorMessage.set(message);
    } finally {
      this.loading.set(false);
    }
  }
}

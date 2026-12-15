import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { FlashService } from '../../core/flash.service';
import { safeRedirect } from '../../core/invite';
import { SignInService, isWebAuthnCancel } from '../../core/sign-in.service';
import { ThemeService } from '../../core/theme.service';
import { openHowToPlay } from '../../components/how-to-play/how-to-play.component';
import { openQrScanner } from '../../components/qr-scanner/open-qr-scanner';
import { AppDialog } from '../../ui/app-dialog.service';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { guestCodeError, normalizeGuestCode } from './guest-code';
import { TPipe, TrPipe } from '../../i18n/t.pipe';
import { LangSwitchComponent } from '../../i18n/lang-switch.component';

/** What the login page says for each error code the Google redirect can bring back. */
const GOOGLE_ERRORS: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled.',
  expired: 'That Google sign-in expired. Try again.',
  unverified_email: "Your Google account's email isn't verified, so it can't be used to sign in.",
  busy: 'The server is busy. Try again in a moment.',
  failed: "Couldn't sign in with Google. Try again, or sign in with your password.",
};

/** Cells of the decorative hero card, and which of them are stamped. */
const HERO_CELLS = [7, 19, 3, 24, 12, 15, 1, 22, 9, 18, 4, 25, 13, 6, 21, 11, 8, 17, 20, 2, 23, 14, 5, 16, 10];
const HERO_HITS = new Set([7, 19, 3, 24, 12, 1, 9, 4, 25, 13, 6, 21, 8, 17, 16]);

@Component({
  selector: 'app-login',
  imports: [TPipe, TrPipe, LangSwitchComponent, FormsModule, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent, ConnectionBannerComponent],
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Here, not in the global stylesheet: global CSS counts towards the initial bundle.
  styles: [`
    .guest-or{display:flex;align-items:center;gap:10px;color:var(--ink-2);font-size:var(--fs-sm)}
    .guest-or::before,.guest-or::after{content:'';flex:1;border-top:1.5px solid var(--line)}
    .guest-code{font:700 24px/1 var(--font-display);letter-spacing:.35em;text-transform:uppercase}
    .alt-signin{display:flex;gap:var(--s-2)}
    .alt-signin .btn{flex:1 1 0;min-width:0}
    .g-logo{width:18px;height:18px;flex:none}
  `],
  template: `
    <header class="topbar">
      <span class="spacer"></span>
      <app-lang-switch />
      <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'common.howToPlay' | t" aria-haspopup="dialog" (click)="howToPlay()">
        <svg icon="help" />
      </button>
      <button type="button" class="icon-btn icon-btn--plain" [attr.aria-label]="'common.theme' | t"
              [attr.aria-pressed]="theme.mode() === 'dark'" (click)="theme.toggle()">
        <svg icon="moon" />
      </button>
    </header>
    <app-connection-banner />
    <main class="main auth">
      <section class="auth__hero">
        <div class="logo" aria-hidden="true"><span>B</span><span>I</span><span class="d">N</span><span>G</span><span>O</span></div>
        <h1 class="logo__word">Bingo Party</h1>
        <p class="logo__tag">{{ 'login.tagline' | t }}</p>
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
          <h2 class="card__title" id="guest-code-h">{{ 'login.playGuest' | t }}</h2>
          <p class="auth__foot">{{ 'login.guestIntro' | t }}</p>
          <app-field [label]="'login.roomCode' | t" [hint]="'login.roomCodeHint' | t" [error]="codeError() | tr">
            <input #codeInput fieldInput name="roomCode" class="guest-code" [value]="code()" (input)="onCodeInput($event)"
                   autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" />
          </app-field>
          <button type="submit" class="btn btn--primary btn--block js-code-next">{{ 'common.next' | t }}</button>
          <button type="button" class="btn btn--block js-scan" (click)="scanToJoin()"><svg icon="qr" />{{ 'login.scan' | t }}</button>
          <button type="button" class="btn btn--ghost btn--block js-code-back" (click)="closeGuest()">{{ 'login.backToSignIn' | t }}</button>
        </form>
      } @else {
        <form class="card auth__form" aria-labelledby="signin-h" (ngSubmit)="submit()" novalidate>
          @if (errorMessage(); as err) {
            <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err | tr }}</span></p>
          } @else if (notice(); as note) {
            <p class="notice notice--warn" role="status"><svg icon="lock" /><span>{{ note | tr }}</span></p>
          } @else if (inviteCode) {
            <p class="notice notice--ticket" role="status"><span class="k">{{ 'login.invite' | t }}</span><span>{{ 'login.inviteJoinA' | t }} <b>{{ inviteCode }}</b> {{ 'login.inviteJoinB' | t }}</span></p>
          }
          <h2 class="card__title" id="signin-h">{{ 'login.signIn' | t }}</h2>
          <app-field [label]="'login.username' | t">
            <input fieldInput name="username" [(ngModel)]="username" autocomplete="username webauthn" autocapitalize="none"
                   spellcheck="false" [readonly]="loading()" [attr.aria-disabled]="loading() ? 'true' : null" />
          </app-field>
          <app-field [label]="'login.password' | t" [revealable]="true">
            <input fieldInput type="password" name="password" [(ngModel)]="password" autocomplete="current-password"
                   [readonly]="loading()" [attr.aria-disabled]="loading() ? 'true' : null" />
          </app-field>
          <label class="check"><input type="checkbox" name="rememberMe" [(ngModel)]="rememberMe" />{{ 'login.remember' | t }}</label>
          <button type="submit" class="btn btn--primary btn--block" [busy]="loading()">
            {{ (loading() ? 'login.signingIn' : 'login.signIn') | t }}
          </button>
          @if (showPasskey() || showGoogle()) {
            <div class="alt-signin">
              @if (showPasskey()) {
                <button type="button" class="btn js-passkey" [attr.aria-label]="'login.passkeyAria' | t" [busy]="passkeyBusy()"
                        (click)="passkeySignIn()"><svg icon="key" />{{ 'login.passkey' | t }}</button>
              }
              @if (showGoogle()) {
                <button type="button" class="btn js-google" [attr.aria-label]="'login.googleAria' | t" [busy]="googleBusy()" (click)="googleSignIn()">
                  <svg class="g-logo" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
                  </svg>Google</button>
              }
            </div>
          }
          <p class="auth__foot">{{ 'login.noAccount' | t }}</p>
          <p class="guest-or" aria-hidden="true">{{ 'common.or' | t }}</p>
          <button #guestButton type="button" class="btn btn--block js-play-guest" (click)="openGuest()">{{ 'login.playGuest' | t }}</button>
          <button type="button" class="btn btn--block js-scan" (click)="scanToJoin()"><svg icon="qr" />{{ 'login.scan' | t }}</button>
          <button type="button" class="btn btn--block js-daily-guest-link" (click)="playDaily()"><svg icon="bolt" />{{ 'login.daily' | t }}</button>
          <button type="button" class="btn btn--block js-offline" (click)="playOffline()"><svg icon="users" />{{ 'login.bots' | t }}</button>
          <p class="auth__foot">{{ 'login.guestFoot' | t }}</p>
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

  private readonly signIn = inject(SignInService);
  /**
   * The passkey button shows from the first paint when this browser can do
   * passkeys, and goes only if the server turns out to have them off, so the
   * form doesn't jump. Google sits beside it in the same row and only once
   * the server says it is on.
   */
  readonly showPasskey = signal(this.signIn.passkeysSupported);
  readonly showGoogle = signal(false);
  readonly passkeyBusy = signal(false);
  readonly googleBusy = signal(false);
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      void this.signIn.cancelPasskey();
    });
    const back = this.signIn.takeGoogleReturn();
    if (back) void this.finishGoogle(back);
    void this.signIn.methods().then((m) => {
      if (this.destroyed) return;
      if (!m.passkeys) this.showPasskey.set(false);
      this.showGoogle.set(m.google);
      if (m.passkeys && !back) afterNextRender(() => void this.startAutofill(), { injector: this.injector });
    });
  }

  /**
   * Passkey autofill: the browser lists this site's passkeys in the username
   * field's suggestions. The request stays pending until one is picked; it
   * starts again after a failure, a cancel or a passkey button attempt.
   */
  private async startAutofill(): Promise<void> {
    if (this.destroyed || this.guestStep() || !(await this.signIn.autofillSupported())) return;
    try {
      await this.signIn.signInWithPasskey(this.rememberMe, true);
      this.done();
    } catch (err) {
      if (this.destroyed || this.passkeyBusy()) return;
      // Aborted: another ceremony (the button) took over, or the page is leaving.
      if ((err as { name?: string })?.name === 'AbortError') return;
      // Only a passkey the player picked and the server refused is worth a message; a
      // failed challenge request on page load stays quiet (the button still works).
      const picked = String((err as { url?: string })?.url ?? '').endsWith('/passkey/verify');
      if (picked) this.errorMessage.set(this.passkeyError(err));
      this.autofillRetries += 1;
      if (this.autofillRetries <= 3) setTimeout(() => void this.startAutofill(), 1000 * this.autofillRetries);
    }
  }
  private autofillRetries = 0;

  /** "Passkey": the browser's own passkey prompt. */
  async passkeySignIn(): Promise<void> {
    if (this.passkeyBusy() || this.loading()) return;
    this.passkeyBusy.set(true);
    this.errorMessage.set(null);
    try {
      await this.signIn.signInWithPasskey(this.rememberMe);
      this.done();
      return;
    } catch (err) {
      if (!isWebAuthnCancel(err)) this.errorMessage.set(this.passkeyError(err));
    } finally {
      this.passkeyBusy.set(false);
    }
    this.autofillRetries = 0;
    void this.startAutofill();
  }

  /** "Google": off to Google, back to this page with a ticket in the URL fragment. */
  async googleSignIn(): Promise<void> {
    if (this.googleBusy() || this.loading()) return;
    this.googleBusy.set(true);
    this.errorMessage.set(null);
    try {
      await this.signIn.startGoogleSignIn(this.rememberMe, this.redirect);
      // The page is navigating away; leave the button busy.
    } catch (err) {
      this.googleBusy.set(false);
      this.errorMessage.set(this.apiMessage(err, "Couldn't reach Google sign-in. Try again."));
    }
  }

  private async finishGoogle(back: { ticket: string } | { error: string }): Promise<void> {
    if ('error' in back) {
      this.errorMessage.set(GOOGLE_ERRORS[back.error] ?? GOOGLE_ERRORS['failed']);
      return;
    }
    this.loading.set(true);
    try {
      const redirect = await this.signIn.completeGoogleSignIn(back.ticket);
      this.done(safeRedirect(redirect));
    } catch (err) {
      this.errorMessage.set(this.apiMessage(err, GOOGLE_ERRORS['failed']));
    } finally {
      this.loading.set(false);
    }
  }

  /** Signed in: the forced password change if one is due (the guard sees to that), else on to where the visitor was going. */
  private done(redirect: string | null = this.redirect): void {
    void this.router.navigateByUrl(redirect ?? '/lobby');
  }

  private passkeyError(err: unknown): string {
    return this.apiMessage(err, "That passkey didn't work. Try again, or sign in with your password.");
  }

  private apiMessage(err: unknown, fallback: string): string {
    if ((err as { status?: number })?.status === 0) return "Couldn't reach Bingo Party. Check your connection and try again.";
    return (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? fallback;
  }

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

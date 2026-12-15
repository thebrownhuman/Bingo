import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LocationStrategy } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, UrlTree } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { ConnectionBannerComponent } from '../../core/connection-banner.component';
import { FlashService } from '../../core/flash.service';
import { isHostClosedNotice } from '../../core/party-closed';
import { GUEST_NAME_MAX, guestNameError, guestNameHint, tidyGuestName } from '../../core/guest-name';
import { joinPath, parseJoinCode } from '../../core/invite';
import { ThemeService } from '../../core/theme.service';
import { openHowToPlay } from '../../components/how-to-play/how-to-play.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { AvatarComponent } from '../../ui/avatar.component';
import { EmojiChoice, EmojiPickerComponent } from '../../components/avatar-picker/emoji-picker.component';
import { PublicAvatar, randomAvatar } from '../../core/avatars';
import { I18nService } from '../../i18n/i18n.service';
import { LangSwitchComponent } from '../../i18n/lang-switch.component';
import { TPipe, TrPipe } from '../../i18n/t.pipe';

/**
 * The invite link's screen for a signed-out visitor (`/join/<code>`): sign
 * in with an account, or join this one room as a guest with just a name.
 * Both the invite link and the login page's "Play as guest" code step land here.
 * A guest pass lasts a few hours, works for this room only and saves nothing.
 */
@Component({
  selector: 'app-guest-join',
  imports: [TPipe, TrPipe, LangSwitchComponent, FormsModule, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent, ConnectionBannerComponent, AvatarComponent, EmojiPickerComponent],
  styles: `
    .gj__look{border:var(--bw-line) solid var(--line);border-radius:var(--r-md);background:var(--inset)}
    .gj__look[open]{padding-bottom:var(--s-3)}
    .gj__look[open] > app-emoji-picker{padding:0 var(--s-3)}
    .gj__sum{display:flex;align-items:center;gap:var(--s-3);padding:var(--s-2) var(--s-3);cursor:pointer;list-style:none;min-height:56px}
    .gj__sum::-webkit-details-marker{display:none}
    .gj__sum-t{flex:1;display:flex;flex-direction:column;gap:2px;line-height:1.2}
    .gj__sum-t small{color:var(--ink-2);font-size:var(--fs-sm)}
    .gj__chg{font-size:var(--fs-sm);font-weight:700;color:var(--ink-2);text-decoration:underline;text-underline-offset:3px}
    .gj__look[open] .gj__chg{visibility:hidden}
  `,
  host: { style: 'display:contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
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
        <p class="logo__tag">{{ 'gj.tag' | t }}</p>
      </section>
      @if (closed) {
        <section class="card auth__form js-closed" aria-labelledby="closed-h">
          <p class="notice notice--ticket"><span class="k">{{ 'gj.invite' | t }}</span><span>{{ 'gj.room' | t }} <b class="js-code">{{ code }}</b></span></p>
          <h2 class="card__title" id="closed-h">{{ notice() ?? '' | tr }}</h2>
          <p>{{ 'gj.gone' | t: { code } }}</p>
          <a class="btn btn--block js-signin" [href]="signInHref" (click)="signIn($event)">{{ 'gj.signIn' | t }}</a>
        </section>
      } @else {
      <form class="card auth__form" aria-labelledby="guest-h" (ngSubmit)="submit()" novalidate>
        @if (errorMessage(); as err) {
          <p class="notice notice--error js-error" role="alert"><svg icon="alert" /><span>{{ err | tr }}</span></p>
        } @else if (notice(); as note) {
          <p class="notice notice--warn js-notice" role="status"><svg icon="info" /><span>{{ note | tr }}</span></p>
        }
        <p class="notice notice--ticket"><span class="k">{{ 'gj.invite' | t }}</span><span>{{ 'gj.room' | t }} <b class="js-code">{{ code }}</b></span></p>
        <h2 class="card__title" id="guest-h">{{ 'gj.title' | t }}</h2>
        <app-field [label]="'gj.name' | t" [hint]="hint()" [error]="nameError()">
          <input fieldInput name="displayName" [(ngModel)]="name" autocomplete="nickname" autocapitalize="words"
                 spellcheck="false" [attr.maxlength]="maxLength" [readonly]="loading()"
                 [attr.aria-disabled]="loading() ? 'true' : null" />
        </app-field>
        <details class="gj__look js-guest-look">
          <summary class="gj__sum">
            <app-avatar size="md" [name]="name || ('pl.guest' | t)" [avatar]="lookAvatar()" />
            <span class="gj__sum-t"><b>{{ 'gj.look' | t }}</b><small>{{ 'gj.lookSub' | t }}</small></span>
            <span class="gj__chg" aria-hidden="true">{{ 'gj.change' | t }}</span>
          </summary>
          <app-emoji-picker name="guest" [value]="look()" (changed)="look.set($event)" />
        </details>
        <button type="submit" class="btn btn--primary btn--block js-guest" [busy]="loading()">
          {{ (loading() ? 'gj.joining' : 'gj.join') | t }}
        </button>
        <p class="auth__foot">{{ 'gj.foot' | t }}</p>
        @if (errorMessage()) {
          <a class="btn btn--ghost btn--block js-other-code" [href]="otherCodeHref" (click)="otherCode($event)">{{ 'gj.otherCode' | t }}</a>
        }
        <a class="btn btn--block js-signin" [href]="signInHref" (click)="signIn($event)">{{ 'gj.signIn' | t }}</a>
      </form>
      }
    </main>
  `,
})
export class GuestJoinComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(AppDialog);
  readonly theme = inject(ThemeService);
  private readonly i18n = inject(I18nService);

  /** joinGuard only lets a valid code through. */
  readonly code = parseJoinCode(inject(ActivatedRoute).snapshot.paramMap.get('code')) ?? '';
  readonly joinUrl = joinPath(this.code);
  /** Login, coming back here after. A plain link: RouterLink would add ~8 kB to the initial bundle. */
  private readonly signInUrl = this.router.createUrlTree(['/login'], { queryParams: { redirect: this.joinUrl } });
  private readonly location = inject(LocationStrategy);
  readonly signInHref = this.location.prepareExternalUrl(this.router.serializeUrl(this.signInUrl));
  /** Back to the login page's guest code step with this code filled in, after the server turned it down. */
  private readonly otherCodeUrl = this.router.createUrlTree(['/login'], { queryParams: { guest: 1, code: this.code } });
  readonly otherCodeHref = this.location.prepareExternalUrl(this.router.serializeUrl(this.otherCodeUrl));
  readonly hint = computed(() => guestNameHint(this.i18n.lang()));
  readonly maxLength = GUEST_NAME_MAX;

  name = '';
  /** A guest's avatar for this game only; starts as a random pick. */
  readonly look = signal<EmojiChoice>(randomAvatar());
  readonly lookAvatar = computed<PublicAvatar>(() => ({ ...this.look(), photoUrl: null }));
  readonly loading = signal(false);
  readonly nameError = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);
  /** Carried in from the room, e.g. "The host removed you from room 7K4P." */
  readonly notice = signal<string | null>(inject(FlashService).consume());
  /** Sent here because the host closed the party: a short closed screen instead of the join form. */
  readonly closed = isHostClosedNotice(this.notice());

  /** In-app navigation for a plain click; modified clicks (new tab etc.) follow the href. */
  signIn(event: MouseEvent): void {
    this.followInApp(event, this.signInUrl);
  }

  otherCode(event: MouseEvent): void {
    this.followInApp(event, this.otherCodeUrl);
  }

  private followInApp(event: MouseEvent, url: UrlTree): void {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    this.router.navigateByUrl(url);
  }

  howToPlay(): void {
    openHowToPlay(this.dialogs);
  }

  async submit(): Promise<void> {
    if (this.loading()) return;
    const problem = guestNameError(this.name, this.i18n.lang());
    this.nameError.set(problem);
    this.errorMessage.set(null);
    if (problem) return;
    this.loading.set(true);
    try {
      await this.auth.joinAsGuest(this.code, tidyGuestName(this.name), this.look());
      this.router.navigate(['/room', this.code]);
    } catch (err) {
      const unreachable = (err as { status?: number })?.status === 0;
      const message =
        (err as { error?: { error?: { message?: string } } })?.error?.error?.message ??
        (unreachable ? "Couldn't reach Bingo Party. Check your connection and try again." : "Couldn't join that room.");
      this.errorMessage.set(message);
    } finally {
      this.loading.set(false);
    }
  }
}

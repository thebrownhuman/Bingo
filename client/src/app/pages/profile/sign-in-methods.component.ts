import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MySignInMethods, PasskeyInfo, SignInService, isWebAuthnCancel } from '../../core/sign-in.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { ButtonComponent } from '../../ui/button.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { I18nService } from '../../i18n/i18n.service';
import { localeOf } from '../../i18n/translate';
import { TPipe, TrPipe } from '../../i18n/t.pipe';

/** What each error code on the way back from Google means here. */
const GOOGLE_LINK_ERRORS: Record<string, string> = {
  cancelled: 'Linking Google was cancelled.',
  expired: 'That Google link expired. Try again.',
  unverified_email: "Your Google account's email isn't verified, so it can't be linked.",
  busy: 'The server is busy. Try again in a moment.',
  failed: "Couldn't link Google. Try again.",
};

function apiMessage(err: unknown, fallback: string): string {
  if ((err as { status?: number })?.status === 0) return "Couldn't reach Bingo Party. Check your connection and try again.";
  return (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? fallback;
}

/** A first guess at a name for a new passkey: the kind of device it is on. */
export function guessDeviceName(userAgent: string): string {
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/iPad/.test(userAgent)) return 'iPad';
  if (/Android/.test(userAgent)) return 'Android phone';
  if (/Macintosh/.test(userAgent)) return 'Mac';
  if (/Windows/.test(userAgent)) return 'Windows PC';
  if (/CrOS/.test(userAgent)) return 'Chromebook';
  return 'This device';
}

/**
 * Your profile's "Sign-in methods": passkeys (add, list, remove) and the
 * Google link. The server refuses removing your last way in; the message it
 * sends back is shown as is.
 */
@Component({
  selector: 'app-sign-in-methods',
  imports: [TPipe, TrPipe, FormsModule, ButtonComponent, FieldComponent, FieldInputDirective, IconComponent],
  template: `
    <section class="card pf__card sim" aria-labelledby="pf-signin">
      <h2 class="card__title" id="pf-signin">{{ 'sim.title' | t }}</h2>
      <p class="sm muted">{{ 'sim.sub' | t }}</p>
      @if (error(); as e) {
        <p class="notice notice--error js-signin-error" role="alert"><svg icon="alert" /><span>{{ e | tr }}</span></p>
      }
      @if (methods(); as m) {
        @if (m.passkeysAvailable) {
          <h3 class="sim__h">{{ 'sim.passkeys' | t }}</h3>
          @if (m.passkeys.length) {
            <ul class="sim__list">
              @for (k of m.passkeys; track k.id) {
                <li class="sim__row js-passkey-row">
                  <svg icon="key" />
                  <span class="sim__t"><b class="js-passkey-name">{{ k.name }}</b><small class="muted">{{ passkeyLine(k) }}</small></span>
                  <button type="button" class="btn btn--ghost btn--sm js-passkey-remove" [attr.aria-label]="'sim.removePasskey' | t: { name: k.name }"
                          [busy]="removing() === k.id" (click)="removePasskey(k)">{{ 'sim.remove' | t }}</button>
                </li>
              }
            </ul>
          } @else {
            <p class="sm muted js-no-passkeys">{{ 'sim.none' | t }}</p>
          }
          @if (supported) {
            <form class="sim__add" (ngSubmit)="addPasskey()">
              <app-field [label]="'sim.newName' | t">
                <input fieldInput class="js-passkey-name-input" name="passkeyName" [(ngModel)]="newName" maxlength="40" autocomplete="off" />
              </app-field>
              <button type="submit" class="btn btn--primary js-passkey-add" [busy]="adding()"><svg icon="plus" />{{ 'sim.add' | t }}</button>
            </form>
          } @else {
            <p class="sm muted">{{ 'sim.unsupported' | t }}</p>
          }
        }
        @if (m.googleAvailable || m.google) {
          <h3 class="sim__h">Google</h3>
          @if (m.google; as g) {
            <div class="sim__row js-google-row">
              <span class="sim__t"><b>{{ 'sim.linked' | t }}</b><small class="muted js-google-email">{{ g.email ?? ('sim.googleAccount' | t) }}</small></span>
              <button type="button" class="btn btn--ghost btn--sm js-google-unlink" [busy]="googleBusy()" (click)="unlinkGoogle()">{{ 'sim.unlink' | t }}</button>
            </div>
          } @else {
            <button type="button" class="btn js-google-link" [busy]="googleBusy()" (click)="linkGoogle()">{{ 'sim.linkGoogle' | t }}</button>
          }
        }
      } @else if (!error()) {
        <p class="sm muted">{{ 'common.loading' | t }}</p>
      }
    </section>`,
  styles: `
    .sim__h{font-size:var(--fs-sm);font-weight:700;margin:var(--s-2) 0 0}
    .sim__list{display:flex;flex-direction:column}
    .sim__row{display:flex;align-items:center;gap:var(--s-3);min-height:52px;border-bottom:var(--bw-line) dashed var(--line)}
    li:last-child.sim__row{border-bottom:0}
    .sim__t{display:flex;flex-direction:column;flex:1;min-width:0}
    .sim__t b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .sim__add{display:flex;flex-direction:column;gap:var(--s-2);align-items:stretch}
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SignInMethodsComponent {
  private readonly signIn = inject(SignInService);
  private readonly dialogs = inject(AppDialog);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(I18nService);

  readonly supported = this.signIn.passkeysSupported;
  readonly methods = signal<MySignInMethods | null>(null);
  readonly error = signal<string | null>(null);
  readonly adding = signal(false);
  readonly removing = signal<string | null>(null);
  readonly googleBusy = signal(false);
  newName = guessDeviceName(typeof navigator === 'undefined' ? '' : navigator.userAgent);

  constructor() {
    const back = this.signIn.takeGoogleReturn();
    void this.load().then(() => back && this.finishGoogleLink(back));
  }

  private async load(): Promise<void> {
    try {
      this.methods.set(await this.signIn.mine());
    } catch (err) {
      this.error.set(apiMessage(err, "Couldn't load your sign-in methods."));
    }
  }

  passkeyLine(k: PasskeyInfo): string {
    const loc = localeOf(this.i18n.lang());
    const parts = [this.i18n.t('sim.added', { date: new Date(k.createdAt).toLocaleDateString(loc) })];
    if (k.lastUsedAt) parts.push(this.i18n.t('sim.lastUsed', { date: new Date(k.lastUsedAt).toLocaleDateString(loc) }));
    if (k.backedUp) parts.push(this.i18n.t('sim.synced'));
    return parts.join(' · ');
  }

  async addPasskey(): Promise<void> {
    if (this.adding()) return;
    const name = this.newName.trim();
    if (!name) {
      this.error.set('Give the passkey a name, like "Work laptop".');
      return;
    }
    this.adding.set(true);
    this.error.set(null);
    try {
      const passkey = await this.signIn.addPasskey(name);
      this.methods.update((m) => (m ? { ...m, passkeys: [...m.passkeys, passkey] } : m));
      this.toasts.show(this.i18n.t('sim.addedToast'), { kind: 'success', detail: this.i18n.t('sim.addedDetail') });
    } catch (err) {
      if ((err as { name?: string })?.name === 'InvalidStateError') this.error.set('This device already has a passkey for your account.');
      else if (!isWebAuthnCancel(err)) this.error.set(apiMessage(err, "Couldn't add the passkey."));
    } finally {
      this.adding.set(false);
    }
  }

  async removePasskey(k: PasskeyInfo): Promise<void> {
    const yes = await this.dialogs.confirm({
      title: this.i18n.t('sim.removeTitle', { name: k.name }),
      body: this.i18n.t('sim.removeBody'),
      confirmLabel: this.i18n.t('sim.remove'),
      destructive: true,
    });
    if (!yes) return;
    this.removing.set(k.id);
    this.error.set(null);
    try {
      await this.signIn.removePasskey(k.id);
      this.methods.update((m) => (m ? { ...m, passkeys: m.passkeys.filter((p) => p.id !== k.id) } : m));
    } catch (err) {
      this.error.set(apiMessage(err, "Couldn't remove the passkey."));
    } finally {
      this.removing.set(null);
    }
  }

  async linkGoogle(): Promise<void> {
    if (this.googleBusy()) return;
    this.googleBusy.set(true);
    this.error.set(null);
    try {
      await this.signIn.startGoogleLink();
      // Navigating to Google; stay busy.
    } catch (err) {
      this.googleBusy.set(false);
      this.error.set(apiMessage(err, "Couldn't reach Google. Try again."));
    }
  }

  private async finishGoogleLink(back: { ticket: string } | { error: string }): Promise<void> {
    if ('error' in back) {
      this.error.set(GOOGLE_LINK_ERRORS[back.error] ?? GOOGLE_LINK_ERRORS['failed']);
      return;
    }
    this.googleBusy.set(true);
    try {
      const google = await this.signIn.completeGoogleLink(back.ticket);
      this.methods.update((m) => (m ? { ...m, google } : m));
      this.toasts.show(this.i18n.t('sim.googleLinked'), { kind: 'success', detail: this.i18n.t('sim.googleLinkedDetail') });
    } catch (err) {
      this.error.set(apiMessage(err, GOOGLE_LINK_ERRORS['failed']));
    } finally {
      this.googleBusy.set(false);
    }
  }

  async unlinkGoogle(): Promise<void> {
    const yes = await this.dialogs.confirm({
      title: this.i18n.t('sim.unlinkTitle'),
      body: this.i18n.t('sim.unlinkBody'),
      confirmLabel: this.i18n.t('sim.unlink'),
      destructive: true,
    });
    if (!yes) return;
    this.googleBusy.set(true);
    this.error.set(null);
    try {
      await this.signIn.unlinkGoogle();
      this.methods.update((m) => (m ? { ...m, google: null } : m));
    } catch (err) {
      this.error.set(apiMessage(err, "Couldn't unlink Google."));
    } finally {
      this.googleBusy.set(false);
    }
  }
}

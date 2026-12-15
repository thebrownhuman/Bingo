import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DialogShellComponent } from '../ui/dialog-shell.component';
import { ButtonComponent } from '../ui/button.component';
import { PartyRemoval } from './socket.service';
import type { ToastService } from '../ui/toast.service';
import { I18nService } from '../i18n/i18n.service';
import { TPipe } from '../i18n/t.pipe';
import { translate } from '../i18n/translate';
import { Lang } from '../i18n/types';

/**
 * Session-level dialogs (signed in elsewhere, signed out, removed from a
 * party). The app shell opens them through AppDialog and owns what each
 * answer does; these only render and return the choice.
 */

export type ConflictChoice = 'takeover' | 'decline';

@Component({
  selector: 'app-session-conflict-dialog',
  imports: [TPipe, DialogShellComponent, ButtonComponent],
  template: `
    <app-dialog-shell center [heading]="'sess.conflictTitle' | t" icon="devices">
      {{ 'sess.conflictBody' | t }}
      <button dialogAction type="button" class="btn" [disabled]="taking()" (click)="ref.close('decline')">{{ 'sess.dontLogIn' | t }}</button>
      <button dialogAction type="button" class="btn btn--primary" [busy]="taking()" (click)="takeOver()">{{ 'sess.logInHere' | t }}</button>
    </app-dialog-shell>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionConflictDialogComponent {
  protected readonly ref = inject<DialogRef<ConflictChoice>>(DialogRef);
  private readonly onTakeOver = inject<() => void>(DIALOG_DATA);
  /** Stays open (busy) until the server confirms with `session:ready`; the shell then closes it. */
  protected readonly taking = signal(false);

  protected takeOver(): void {
    if (this.taking()) return;
    this.taking.set(true);
    this.onTakeOver();
  }
}

@Component({
  selector: 'app-session-revoked-dialog',
  imports: [TPipe, DialogShellComponent],
  template: `
    <app-dialog-shell center [heading]="'sess.revokedTitle' | t" icon="lock" tone="quiet">
      {{ 'sess.revokedBody' | t }}
      <button dialogAction type="button" class="btn btn--primary" (click)="ref.close()">{{ 'sess.signInAgain' | t }}</button>
    </app-dialog-shell>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionRevokedDialogComponent {
  protected readonly ref = inject<DialogRef<void>>(DialogRef);
}

/** What the removal dialog says for each reason, and whether it offers a way back in. */
export interface RemovalCopy {
  title: string;
  body: string;
  /** Rejoining makes sense: the room still exists and is (back) in setup. */
  canRejoin: boolean;
}

export function removalCopy(removal: PartyRemoval, lang: Lang = 'en'): RemovalCopy {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate(lang, key, params);
  const code = removal.roomCode ?? '';
  const room = removal.roomCode ? t('sess.roomCode', { code }) : t('sess.theRoom');
  const Room = removal.roomCode ? t('sess.RoomCode', { code }) : t('sess.TheRoom');
  const host = removal.hostName ?? t('sess.theHost');
  const rejoin = !!removal.roomCode;
  switch (removal.reason) {
    case 'ended':
      return {
        title: removal.roomCode ? t('sess.endedIn', { code }) : t('sess.ended'),
        body: t('sess.endedBody', { host }),
        canRejoin: rejoin,
      };
    case 'restart':
      return {
        title: t('sess.left', { room }),
        body: t('sess.restartBody', { host }),
        canRejoin: rejoin,
      };
    case 'timeout':
      return { title: t('sess.left', { room }), body: t('sess.timeoutBody'), canRejoin: rejoin };
    case 'kicked':
      return {
        title: t('sess.removed'),
        body: removal.hostName ? t('sess.kickedBy', { host: removal.hostName, room }) : t('sess.kickedByHost', { room }),
        canRejoin: false,
      };
    case 'hostClosed':
      return {
        title: removal.hostName ? t('sess.hostClosedBy', { host: removal.hostName }) : t('sess.partyClosed'),
        body: t('sess.hostClosedBody', { Room }),
        canRejoin: false,
      };
    case 'closed':
      return { title: t('sess.roomClosed', { Room }), body: t('sess.closedBody'), canRejoin: false };
    case 'gone':
      return { title: t('sess.noLonger', { room }), body: t('sess.goneBody'), canRejoin: false };
    default:
      return { title: t('sess.removed'), body: t('sess.removedBody'), canRejoin: false };
  }
}

/**
 * A guest has no lobby to land in, so a removal ends their guest pass and
 * this line goes on the room's join screen instead of a dialog.
 */
export function guestRemovalMessage(removal: PartyRemoval, lang: Lang = 'en'): string {
  if (removal.reason === 'hostClosed') return translate(lang, 'sess.hostClosedGuest');
  const copy = removalCopy(removal, lang);
  if (removal.reason === 'kicked') return copy.body;
  return translate(lang, copy.canRejoin ? 'sess.guestRejoin' : 'sess.guestTitle', { title: copy.title });
}

/**
 * An account player whose host closed the party lands in the lobby with a
 * toast, not a dialog: there is no room to go back to. True when it showed one.
 */
export function toastRemoval(removal: PartyRemoval, toasts: ToastService, lang: Lang = 'en'): boolean {
  if (removal.reason !== 'hostClosed') return false;
  const copy = removalCopy(removal, lang);
  toasts.info(translate(lang, 'sess.guestTitle', { title: copy.title }), { icon: 'x', detail: copy.body });
  return true;
}

/** 'rejoin' sends the player back into the room; anything else just acknowledges. */
export type RemovalChoice = 'rejoin' | 'ok';

@Component({
  selector: 'app-party-removed-dialog',
  imports: [TPipe, DialogShellComponent],
  template: `
    <app-dialog-shell center [heading]="copy.title" icon="info" tone="quiet">
      {{ copy.body }}
      @if (copy.canRejoin) {
        <ng-container ngProjectAs="[dialogAction]">
          <button type="button" class="btn" (click)="ref.close('ok')">{{ (removal.reason === 'ended' ? 'sess.notNow' : 'common.ok') | t }}</button>
          <button type="button" class="btn btn--primary" (click)="ref.close('rejoin')">{{ 'sess.rejoin' | t: { code: removal.roomCode } }}</button>
        </ng-container>
      } @else {
        <button dialogAction type="button" class="btn btn--primary" (click)="ref.close('ok')">{{ 'common.ok' | t }}</button>
      }
    </app-dialog-shell>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PartyRemovedDialogComponent {
  protected readonly ref = inject<DialogRef<RemovalChoice>>(DialogRef);
  protected readonly removal = inject<PartyRemoval>(DIALOG_DATA);
  private readonly i18n = inject(I18nService);
  protected readonly copy = removalCopy(this.removal, this.i18n.lang());
}

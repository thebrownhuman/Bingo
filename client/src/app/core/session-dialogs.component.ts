import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DialogShellComponent } from '../ui/dialog-shell.component';
import { ButtonComponent } from '../ui/button.component';
import { PartyRemoval } from './socket.service';
import { GUEST_HOST_CLOSED_MESSAGE } from './party-closed';
import type { ToastService } from '../ui/toast.service';

/**
 * Session-level dialogs (signed in elsewhere, signed out, removed from a
 * party). The app shell opens them through AppDialog and owns what each
 * answer does; these only render and return the choice.
 */

export type ConflictChoice = 'takeover' | 'decline';

@Component({
  selector: 'app-session-conflict-dialog',
  imports: [DialogShellComponent, ButtonComponent],
  template: `
    <app-dialog-shell center heading="Already signed in elsewhere" icon="devices">
      This account is open on another device or tab. Log in here instead? That signs the other one out.
      <button dialogAction type="button" class="btn" [disabled]="taking()" (click)="ref.close('decline')">Don't log in</button>
      <button dialogAction type="button" class="btn btn--primary" [busy]="taking()" (click)="takeOver()">Log in here</button>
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
  imports: [DialogShellComponent],
  template: `
    <app-dialog-shell center heading="You've been signed out" icon="lock" tone="quiet">
      Your account was signed in on another device, so this session ended.
      <button dialogAction type="button" class="btn btn--primary" (click)="ref.close()">Sign in again</button>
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

export function removalCopy(removal: PartyRemoval): RemovalCopy {
  const room = removal.roomCode ? `room ${removal.roomCode}` : 'the room';
  const Room = removal.roomCode ? `Room ${removal.roomCode}` : 'The room';
  const host = removal.hostName ?? 'The host';
  const rejoin = !!removal.roomCode;
  switch (removal.reason) {
    case 'ended':
      return {
        title: removal.roomCode ? `The game in ${removal.roomCode} ended` : 'The game ended',
        body: `${host} ended it, and players who were offline or had quit left the room. You can join again from setup.`,
        canRejoin: rejoin,
      };
    case 'restart':
      return {
        title: `You left ${room}`,
        body: `${host} started a new round, and players who were offline or had quit left the room. You can join again from setup.`,
        canRejoin: rejoin,
      };
    case 'timeout':
      return {
        title: `You left ${room}`,
        body: 'You were offline for more than 30 seconds before the game started, so your seat was freed.',
        canRejoin: rejoin,
      };
    case 'kicked':
      return {
        title: 'Removed from party',
        body: removal.hostName ? `${removal.hostName} removed you from ${room}.` : `The host removed you from ${room}.`,
        canRejoin: false,
      };
    case 'hostClosed':
      return {
        title: removal.hostName ? `${removal.hostName} closed the party` : 'This party was closed',
        body: `${Room} is closed. An unfinished game there counts as neither a win nor a loss.`,
        canRejoin: false,
      };
    case 'closed':
      return {
        title: `${Room} closed`,
        body: 'Everyone had left or was offline for too long, so the room was closed. An unfinished game there counts as neither a win nor a loss.',
        canRejoin: false,
      };
    case 'gone':
      return {
        title: `You're no longer in ${room}`,
        body: 'The room closed, the host removed you, you were offline too long, or it could not be brought back after a server update. You are back in the lobby.',
        canRejoin: false,
      };
    default:
      return { title: 'Removed from party', body: 'You are no longer in that party.', canRejoin: false };
  }
}

/**
 * A guest has no lobby to land in, so a removal ends their guest pass and
 * this line goes on the room's join screen instead of a dialog.
 */
export function guestRemovalMessage(removal: PartyRemoval): string {
  if (removal.reason === 'hostClosed') return GUEST_HOST_CLOSED_MESSAGE;
  const copy = removalCopy(removal);
  if (removal.reason === 'kicked') return copy.body;
  return copy.canRejoin ? `${copy.title}. You can join again below.` : `${copy.title}.`;
}

/**
 * An account player whose host closed the party lands in the lobby with a
 * toast, not a dialog: there is no room to go back to. True when it showed one.
 */
export function toastRemoval(removal: PartyRemoval, toasts: ToastService): boolean {
  if (removal.reason !== 'hostClosed') return false;
  const copy = removalCopy(removal);
  toasts.info(`${copy.title}.`, { icon: 'x', detail: copy.body, durationMs: 8_000 });
  return true;
}

/** 'rejoin' sends the player back into the room; anything else just acknowledges. */
export type RemovalChoice = 'rejoin' | 'ok';

@Component({
  selector: 'app-party-removed-dialog',
  imports: [DialogShellComponent],
  template: `
    <app-dialog-shell center [heading]="copy.title" icon="info" tone="quiet">
      {{ copy.body }}
      @if (copy.canRejoin) {
        <ng-container ngProjectAs="[dialogAction]">
          <button type="button" class="btn" (click)="ref.close('ok')">{{ removal.reason === 'ended' ? 'Not now' : 'OK' }}</button>
          <button type="button" class="btn btn--primary" (click)="ref.close('rejoin')">Rejoin {{ removal.roomCode }}</button>
        </ng-container>
      } @else {
        <button dialogAction type="button" class="btn btn--primary" (click)="ref.close('ok')">OK</button>
      }
    </app-dialog-shell>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PartyRemovedDialogComponent {
  protected readonly ref = inject<DialogRef<RemovalChoice>>(DialogRef);
  protected readonly removal = inject<PartyRemoval>(DIALOG_DATA);
  protected readonly copy = removalCopy(this.removal);
}

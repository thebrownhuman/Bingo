import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { DialogModule } from '@progress/kendo-angular-dialog';
import { SocketService } from './socket.service';

/**
 * Session-level dialogs (signed in elsewhere, signed out, removed from a
 * party). Split out of the app shell and rendered in a `@defer` block so the
 * Kendo dialog/button code isn't part of the initial bundle; the shell still
 * owns what each answer does.
 */
@Component({
  selector: 'app-session-dialogs',
  standalone: true,
  imports: [ButtonsModule, DialogModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './session-dialogs.component.html',
})
export class SessionDialogsComponent {
  readonly socket = inject(SocketService);
  readonly declineTakeover = output<void>();
  readonly takeOver = output<void>();
  readonly acknowledgeKicked = output<void>();
  readonly acknowledgeRemoved = output<void>();
}

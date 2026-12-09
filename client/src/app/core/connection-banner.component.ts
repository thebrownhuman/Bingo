import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { SocketService } from './socket.service';

/**
 * "Reconnecting…" strip under the top bar while the socket is down and
 * retrying. Each page places it right after its own top bar.
 */
@Component({
  selector: 'app-connection-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (socket.reconnecting()) {
      <div class="banner" role="status">
        <span class="spin" aria-hidden="true"></span>
        <span>Reconnecting…@if (inGame()) {<small>Your board is safe. If your turn comes up, we'll call a number for you.</small>}</span>
      </div>
    }
  `,
  host: { style: 'display:contents' },
})
export class ConnectionBannerComponent {
  readonly socket = inject(SocketService);
  /** In a game in progress: reassure that the board is kept and turns get auto-called. */
  readonly inGame = input(false);
}

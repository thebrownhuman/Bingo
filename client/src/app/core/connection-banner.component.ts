import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { IconComponent } from '../ui/icon.component';
import { NetworkService } from './network.service';
import { SocketService } from './socket.service';
import { TPipe } from '../i18n/t.pipe';

/**
 * Strip under the top bar while the device is offline ("You're offline")
 * or the socket is down and retrying ("Reconnecting…"). Each page places it
 * right after its own top bar.
 */
@Component({
  selector: 'app-connection-banner',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!network.online()) {
      <div class="banner" role="status">
        <svg icon="wifi-off"></svg>
        <span>{{ 'net.offline' | t }}@if (inGame()) {<small>{{ 'net.boardSafe' | t }}</small>} @else {<small>{{ 'net.offlineSub' | t }}</small>}</span>
      </div>
    } @else if (socket.reconnecting()) {
      <div class="banner" role="status">
        <span class="spin" aria-hidden="true"></span>
        <span>{{ 'net.reconnecting' | t }}@if (inGame()) {<small>{{ 'net.boardSafe' | t }}</small>}</span>
      </div>
    }
  `,
  host: { style: 'display:contents' },
})
export class ConnectionBannerComponent {
  readonly socket = inject(SocketService);
  readonly network = inject(NetworkService);
  /** In a game in progress: reassure that the board is kept and turns get auto-called. */
  readonly inGame = input(false);
}

import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { SocketService } from './socket.service';

/** Thin bar pinned to the top of the screen while the socket is down and retrying. */
@Component({
  selector: 'app-connection-banner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (socket.reconnecting()) {
      <div class="banner" role="status" aria-live="polite">Reconnecting…</div>
    }
  `,
  styles: `
    .banner {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 20000;
      padding: 6px 16px;
      text-align: center;
      font-size: 13px;
      font-weight: 600;
      background: var(--kendo-color-warning, #f5a623);
      color: var(--kendo-color-on-warning, #1a1a1a);
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
    }
  `,
})
export class ConnectionBannerComponent {
  readonly socket = inject(SocketService);
}

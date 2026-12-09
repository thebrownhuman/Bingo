import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { IconComponent } from './icon.component';
import { OverlayCloseGuard } from './overlay-close-guard';
import { ToastService } from './toast.service';

/** Renders the toast queue; lives once in the app shell. */
@Component({
  selector: 'app-toast-host',
  standalone: true,
  imports: [IconComponent],
  template: `
    <div class="toasts" role="region" aria-label="Notifications" aria-live="polite">
      @for (t of toasts.visible(); track t.id) {
        <div class="toast toast--{{ t.kind }}" [attr.role]="t.kind === 'error' ? 'alert' : null"
             (mouseenter)="toasts.pause(t.id)" (mouseleave)="toasts.resume(t.id)"
             (focusin)="toasts.pause(t.id)" (focusout)="toasts.resume(t.id)">
          <span class="toast__i" aria-hidden="true"><svg [icon]="t.icon"></svg></span>
          <p class="toast__t">{{ t.title }}@if (t.detail) {<small>{{ t.detail }}</small>}</p>
          @if (t.action; as action) {
            <button type="button" class="btn btn--ghost" (click)="closeGuard.markClosed(); toasts.runAction(t)">{{ action.label }}</button>
          }
          @if (t.action || t.kind === 'error') {
            <button type="button" class="icon-btn icon-btn--plain" aria-label="Dismiss" (click)="closeGuard.markClosed(); toasts.dismiss(t.id)">
              <svg icon="x"></svg>
            </button>
          }
        </div>
      }
    </div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ToastHostComponent {
  protected readonly toasts = inject(ToastService);
  /** The toast leaves under the finger; its tap must not land on the board below. */
  protected readonly closeGuard = inject(OverlayCloseGuard);
}

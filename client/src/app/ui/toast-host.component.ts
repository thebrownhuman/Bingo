import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { IconComponent } from './icon.component';
import { OverlayCloseGuard } from './overlay-close-guard';
import { Toast, ToastService } from './toast.service';
import { TPipe, TrPipe } from '../i18n/t.pipe';

/**
 * Renders the toasts at the top of the screen, under the top bar; lives once
 * in the app shell. Every toast has a × (Dismiss) button, and a tap anywhere
 * else on it closes it too.
 */
@Component({
  selector: 'app-toast-host',
  standalone: true,
  imports: [TPipe, TrPipe, IconComponent],
  template: `
    <div class="toasts" role="region" [attr.aria-label]="'common.notifications' | t" aria-live="polite">
      @for (t of toasts.visible(); track t.id) {
        <div class="toast toast--{{ t.kind }}" [class.toast--sticky]="!!t.action" [attr.role]="t.kind === 'error' ? 'alert' : null" (click)="close(t)">
          <span class="toast__i" aria-hidden="true"><svg [icon]="t.icon"></svg></span>
          <p class="toast__t">{{ t.title | tr }}@if (t.detail) {<small>{{ t.detail | tr }}</small>}</p>
          @if (t.action; as action) {
            <button type="button" class="btn btn--ghost" (click)="$event.stopPropagation(); closeGuard.markClosed(); toasts.runAction(t)">{{ action.label | tr }}</button>
          }
          <button type="button" class="icon-btn icon-btn--plain toast__x" [attr.aria-label]="'common.dismiss' | t" (click)="$event.stopPropagation(); close(t)">
            <svg icon="x"></svg>
          </button>
        </div>
      }
    </div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ToastHostComponent {
  protected readonly toasts = inject(ToastService);
  /** The toast leaves under the finger; its tap must not land on whatever is below. */
  protected readonly closeGuard = inject(OverlayCloseGuard);

  protected close(t: Toast): void {
    this.closeGuard.markClosed();
    this.toasts.dismiss(t.id);
  }
}

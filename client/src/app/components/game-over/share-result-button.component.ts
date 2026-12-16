import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { ShareCardData } from '../../core/share-card';
import { ShareCardService } from '../../core/share-card.service';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';

/**
 * "Share result" on the result screen: draws the card on a canvas in this
 * browser and hands the PNG to the share sheet (files), or downloads it where
 * the browser cannot share files. Nothing is uploaded. It gets only the
 * finished `ShareCardData` (see core/share-card.ts), so no other board or God
 * mode data can get into the picture. The button is always in the layout, so
 * showing it moves nothing; while the picture is made it is disabled in place.
 */
@Component({
  selector: 'app-share-result-button',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:contents' },
  template: `
    <button type="button" class="btn btn--block js-share" [disabled]="busy()" [attr.aria-busy]="busy()" (click)="share()">
      <svg icon="share" />{{ 'share.button' | t }}
    </button>
  `,
})
export class ShareResultButtonComponent {
  readonly data = input.required<ShareCardData>();

  private readonly cards = inject(ShareCardService);
  private readonly i18n = inject(I18nService);
  private readonly toasts = inject(ToastService);
  protected readonly busy = signal(false);

  async share(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const outcome = await this.cards.share(this.data());
      if (outcome === 'shared') this.toasts.show(this.i18n.t('share.shared'), { kind: 'success' });
      else if (outcome === 'saved') this.toasts.show(this.i18n.t('share.saved'), { kind: 'success' });
    } catch {
      this.toasts.show(this.i18n.t('share.failed'), { kind: 'error' });
    } finally {
      this.busy.set(false);
    }
  }
}

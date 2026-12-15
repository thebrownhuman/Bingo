import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, inject, input, output, signal } from '@angular/core';
import { SocketService } from '../../core/socket.service';
import { IconComponent } from '../../ui/icon.component';
import { ToastService } from '../../ui/toast.service';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe } from '../../i18n/t.pipe';

/** A fair hint, from the server, for this player alone. */
export interface Hint {
  number: number;
  /** Plain words from your own board: "completes your 3rd line". */
  reason: string;
}

/**
 * The "Hint" button by your board, on your own turn when the room has hints
 * on. It asks the server (`party:hint`), which answers only you, from your own
 * board and what everyone can see. The room marks the number on your board
 * until you call. Asking again on the same turn costs nothing.
 */
@Component({
  selector: 'app-hint',
  imports: [TPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'hint' },
  template: `
    <button type="button" class="btn btn--sm hint-btn js-hint" [attr.aria-label]="label()" [disabled]="disabled() || busy() || left() === 0"
            (click)="ask()">
      <svg icon="help" class="ic--sm" />{{ 'hint.button' | t }}@if (left() !== null) {<span class="hint-left num js-hint-left">{{ left() }}</span>}
    </button>
  `,
  styles: `
    .hint{display:inline-flex;align-self:center;flex:none}
    .hint-btn{height:32px;padding:0 10px;gap:4px;font-size:var(--fs-sm)}
    .hint-btn:disabled{opacity:.55}
    .hint-left{min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--ink);color:var(--paper);font-size:var(--fs-xs);line-height:18px;text-align:center}
    .board .cell.is-hint{background:color-mix(in srgb,var(--mus) 22%,var(--paper));box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--mus) 75%,transparent)}
  `,
})
export class HintComponent {
  private readonly socket = inject(SocketService);
  private readonly toasts = inject(ToastService);
  private readonly i18n = inject(I18nService);

  readonly roomCode = input.required<string>();
  /** Hints left this game, or null for unlimited. */
  readonly left = input<number | null>(null);
  /** Can't ask right now (offline, paused, a call on its way). */
  readonly disabled = input(false);
  readonly hint = output<Hint>();

  protected readonly busy = signal(false);
  protected readonly label = computed(() => {
    const left = this.left();
    if (left === null) return this.i18n.t('hint.get');
    if (left === 0) return this.i18n.t('hint.none');
    return this.i18n.t('hint.getLeft', { n: left });
  });

  async ask(): Promise<void> {
    if (this.busy() || this.disabled() || this.left() === 0) return;
    this.busy.set(true);
    try {
      const ack = await this.socket.emitWithAck('party:hint', { roomCode: this.roomCode() });
      if (ack.ok && typeof ack['number'] === 'number' && typeof ack['reason'] === 'string') {
        this.hint.emit({ number: ack['number'], reason: ack['reason'] });
      } else {
        this.toasts.error(this.i18n.tr(ack.error ?? 'No hint this time. Try again.'));
      }
    } finally {
      this.busy.set(false);
    }
  }
}

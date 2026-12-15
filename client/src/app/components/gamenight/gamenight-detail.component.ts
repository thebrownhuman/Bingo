import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, DOCUMENT, computed, inject, signal } from '@angular/core';
import {
  GameNight,
  GameNightAnswer,
  GameNightService,
  rsvpLabel,
  countsLine,
  nightErrorMessage,
  nightSettingsLine,
  whenLabel,
} from '../../core/gamenight';
import { AppDialog } from '../../ui/app-dialog.service';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { I18nService } from '../../i18n/i18n.service';
import { MessageKey } from '../../i18n/messages';
import { TPipe, TrPipe } from '../../i18n/t.pipe';

export interface GameNightDetailData {
  night: GameNight;
}

/** What the detail asks the lobby to do next; `refresh` means something changed in here. */
export type GameNightDetailResult = 'refresh' | 'edit' | 'open' | 'join';

const ANSWERS: { value: GameNightAnswer; key: MessageKey }[] = [
  { value: 'yes', key: 'gn.yes' },
  { value: 'maybe', key: 'gn.maybe' },
  { value: 'no', key: 'gn.no' },
];

/**
 * One game night in full: when, the room settings, who answered what, your own
 * answer, "Add to calendar", and for the host edit / cancel / open the room.
 */
@Component({
  selector: 'app-gamenight-detail',
  imports: [TPipe, TrPipe, DialogShellComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .gnd{display:flex;flex-direction:column;gap:12px}
    .gnd__facts{display:grid;gap:2px;margin:0;font-size:var(--fs-sm);color:var(--ink-2)}
    .gnd__facts b{color:var(--ink)}
    .gnd__list{list-style:none;margin:0;padding:0;display:grid;gap:2px}
    .gnd__list li{display:flex;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:10px}
    .gnd__list li:nth-child(odd){background:var(--inset)}
    .gnd__acts{display:grid;gap:8px}
    .gnd__rsvp{display:grid;gap:6px}
  `,
  template: `
    <app-dialog-shell closable icon="bell" [heading]="night().title || ('gn.nightWord' | t)">
      {{ whenText() }}
      <div dialogExtra class="gnd js-gn-detail">
        <p class="gnd__facts">
          <span>{{ 'gn.host' | t }} <b>{{ night().hostName }}</b></span>
          <span class="js-gn-settings">{{ settingsText() }}</span>
          <span class="js-gn-counts">{{ countsText() }}</span>
        </p>

        @if (night().status === 'cancelled') {
          <p class="chip js-gn-state">{{ 'gn.cancelled' | t }}</p>
        } @else if (night().status === 'missed') {
          <p class="chip js-gn-state">{{ 'gn.missed' | t }}</p>
        } @else if (night().status === 'open') {
          <p class="chip chip--ready js-gn-state">{{ 'gn.roomOpen' | t }}</p>
        }

        @if (night().canAnswer && !night().isHost) {
          <div class="gnd__rsvp" role="group" [attr.aria-label]="'gn.yourAnswer' | t">
            <span class="field__label">{{ 'gn.areYouIn' | t }}</span>
            <div class="seg">
              @for (a of answers; track a.value) {
                <button type="button" class="js-gn-rsvp" [attr.data-answer]="a.value" [attr.aria-pressed]="night().you === a.value" [disabled]="busy()" (click)="answer(a.value)">{{ a.key | t }}</button>
              }
            </div>
          </div>
        }

        <ul class="gnd__list js-gn-invitees" [attr.aria-label]="'gn.whoInvited' | t">
          @for (p of night().invitees; track p.userId) {
            <li><span>{{ p.name }}</span><span class="muted js-gn-answer" [attr.data-answer]="p.rsvp">{{ rsvpLabel(p.rsvp) }}</span></li>
          }
        </ul>

        @if (error()) {
          <p class="field__error js-gn-error" role="alert"><svg icon="alert" class="ic--sm" />{{ error() | tr }}</p>
        }

        <div class="gnd__acts">
          @if (night().canOpen) {
            <button type="button" class="btn btn--primary btn--block js-gn-open" [disabled]="busy()" (click)="ref.close('open')"><svg icon="door" />{{ 'gn.openRoom' | t }}</button>
          }
          @if (night().status === 'open' && night().roomCode) {
            <button type="button" class="btn btn--primary btn--block js-gn-join" (click)="ref.close('join')"><svg icon="arrow" />{{ 'gn.joinRoom' | t: { code: night().roomCode } }}</button>
          }
          @if (night().status !== 'cancelled' && night().status !== 'missed') {
            <button type="button" class="btn btn--block js-gn-ics" [disabled]="busy()" (click)="addToCalendar()"><svg icon="list" />{{ 'gn.addCal' | t }}</button>
          }
          @if (night().isHost && night().status === 'scheduled' && !night().canOpen) {
            <button type="button" class="btn btn--block js-gn-edit" [disabled]="busy()" (click)="ref.close('edit')">{{ 'gn.edit' | t }}</button>
          }
          @if (night().isHost && night().status === 'scheduled') {
            <button type="button" class="btn btn--block js-gn-cancel-night" [disabled]="busy()" (click)="cancelNight()">{{ 'gn.cancelThis' | t }}</button>
          }
        </div>
      </div>
      <button dialogAction type="button" class="btn js-cancel" (click)="close()">{{ 'common.close' | t }}</button>
    </app-dialog-shell>
  `,
})
export class GameNightDetailComponent {
  protected readonly ref = inject<DialogRef<GameNightDetailResult>>(DialogRef);
  private readonly service = inject(GameNightService);
  private readonly dialogs = inject(AppDialog);
  private readonly doc = inject(DOCUMENT);
  private readonly i18n = inject(I18nService);

  protected readonly night = signal<GameNight>(inject<GameNightDetailData>(DIALOG_DATA).night);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly answers = ANSWERS;
  private changed = false;

  protected readonly whenText = computed(() => whenLabel(this.night().startsAt, this.i18n.lang()));
  protected readonly settingsText = computed(() => nightSettingsLine(this.night().settings, this.i18n.lang()));
  protected readonly countsText = computed(() => countsLine(this.night().counts, this.i18n.lang()));

  protected rsvpLabel(r: GameNight['invitees'][number]['rsvp']): string {
    return rsvpLabel(r, this.i18n.lang());
  }

  protected close(): void {
    this.ref.close(this.changed ? 'refresh' : undefined);
  }

  protected async answer(answer: GameNightAnswer): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.night.set(await this.service.rsvp(this.night().id, answer));
      this.changed = true;
    } catch (err) {
      this.error.set(nightErrorMessage(err, "Couldn't save your answer."));
    } finally {
      this.busy.set(false);
    }
  }

  protected async cancelNight(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: this.i18n.t('gn.cancelTitle'),
      body: this.i18n.t('gn.cancelBody'),
      confirmLabel: this.i18n.t('gn.cancelConfirm'),
      cancelLabel: this.i18n.t('gn.keepIt'),
      destructive: true,
      icon: 'alert',
    });
    if (!ok || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.service.cancel(this.night().id);
      this.ref.close('refresh');
    } catch (err) {
      this.error.set(nightErrorMessage(err, "Couldn't cancel the game night."));
      this.busy.set(false);
    }
  }

  /** Builds the .ics in the browser (the same shared code the server's route uses) and saves it. */
  protected async addToCalendar(): Promise<void> {
    const night = this.night();
    try {
      const { buildGameNightIcs } = await import('@bingo/shared/gamenight/ics');
      const text = buildGameNightIcs(night, this.doc.baseURI, Date.now());
      const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
      const a = this.doc.createElement('a');
      a.href = url;
      a.download = 'game-night.ics';
      this.doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      this.error.set("Couldn't make the calendar file.");
    }
  }
}

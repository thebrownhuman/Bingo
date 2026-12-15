import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import {
  DEFAULT_NIGHT_SETTINGS,
  GameNight,
  GameNightContact,
  GameNightInput,
  GameNightService,
  GameNightSettings,
  NIGHT_LIMITS,
  fromLocalInput,
  nightErrorMessage,
  toLocalInput,
} from '../../core/gamenight';
import { ButtonComponent } from '../../ui/button.component';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { FieldComponent, FieldInputDirective } from '../../ui/field.component';
import { IconComponent } from '../../ui/icon.component';

export interface GameNightScheduleData {
  /** Set to edit that night; left out to schedule a new one. */
  night?: GameNight;
}

const MINUTE = 60_000;
/** A starting suggestion: tomorrow, on the hour, a round evening time. */
export function suggestedStart(now: number): number {
  const d = new Date(now + 24 * 60 * MINUTE);
  d.setHours(20, 0, 0, 0);
  return d.getTime();
}

/**
 * Schedule a game night or edit one: when (in your own time zone), an optional
 * title, the room settings it will open with and, when scheduling, who to
 * invite from the people you have played with. Closes with the saved night.
 */
@Component({
  selector: 'app-gamenight-schedule',
  imports: [ButtonComponent, DialogShellComponent, FieldComponent, FieldInputDirective, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .gns{display:flex;flex-direction:column;gap:14px}
    .gns__field{display:flex;flex-direction:column;gap:6px}
    .gns__label{font-weight:600;font-size:var(--fs-sm);color:var(--ink-2)}
    .gns__people{list-style:none;margin:0;padding:0;display:grid;gap:4px;max-height:200px;overflow:auto}
    .gns__people label{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 10px;border-radius:10px;cursor:pointer}
    .gns__people label:has(input:checked){background:var(--inset)}
    .gns__people input{width:20px;height:20px}
    .gns__people-box{min-height:88px}
  `,
  template: `
    <app-dialog-shell closable icon="bell" [heading]="night ? 'Edit game night' : 'Schedule a game night'">
      {{ night ? 'Change the time or the room settings. Everyone invited is told.' : 'Pick a time, who to invite and how the room should be set up. You open the room when it starts.' }}
      <form dialogExtra class="gns" id="gn-form" (submit)="$event.preventDefault(); save()" novalidate>
        <app-field label="Title (optional)" [error]="titleError()">
          <input fieldInput class="js-gn-title" type="text" name="title" [maxLength]="limits.titleMax" autocomplete="off"
                 enterkeyhint="next" [value]="title()" (input)="title.set($any($event.target).value)" />
        </app-field>

        <app-field label="Starts" [hint]="zoneHint" [error]="startError()">
          <input fieldInput class="js-gn-start" type="datetime-local" name="starts" [value]="start()"
                 [min]="minInput()" [max]="maxInput()" (input)="start.set($any($event.target).value)" />
        </app-field>

        <div class="gns__field">
          <span class="gns__label" id="gn-board">Board</span>
          <div class="seg" role="group" aria-labelledby="gn-board">
            @for (b of boards; track b) {
              <button type="button" class="js-gn-board" [attr.aria-pressed]="settings().boardSize === b" (click)="set({ boardSize: b })">{{ b }}×{{ b }}</button>
            }
          </div>
        </div>
        <div class="gns__field">
          <span class="gns__label" id="gn-speed">Speed</span>
          <div class="seg" role="group" aria-labelledby="gn-speed">
            <button type="button" class="js-gn-speed" [attr.aria-pressed]="!settings().speed" (click)="set({ speed: false })">Off</button>
            <button type="button" class="js-gn-speed" [attr.aria-pressed]="settings().speed" (click)="set({ speed: true })">On</button>
          </div>
        </div>
        <div class="gns__field">
          <span class="gns__label" id="gn-turn">Turn time</span>
          <div class="seg" role="group" aria-labelledby="gn-turn">
            @for (t of turns; track t) {
              <button type="button" class="js-gn-turn" [disabled]="settings().speed" [attr.aria-pressed]="!settings().speed && settings().turnSeconds === t" (click)="set({ turnSeconds: t })">{{ t }} s</button>
            }
          </div>
        </div>
        <div class="gns__field">
          <span class="gns__label" id="gn-bots">Bot speed</span>
          <div class="seg" role="group" aria-labelledby="gn-bots">
            @for (b of botSpeeds; track b.value) {
              <button type="button" class="js-gn-bots" [disabled]="settings().speed" [attr.aria-pressed]="!settings().speed && settings().botSpeed === b.value" (click)="set({ botSpeed: b.value })">{{ b.label }}</button>
            }
          </div>
        </div>
        <div class="gns__field">
          <span class="gns__label" id="gn-hints">Hints</span>
          <div class="seg" role="group" aria-labelledby="gn-hints">
            @for (h of hintOptions; track h.value) {
              <button type="button" class="js-gn-hints" [attr.aria-pressed]="settings().hints === h.value" (click)="set({ hints: h.value })">{{ h.label }}</button>
            }
          </div>
        </div>
        <div class="gns__field">
          <span class="gns__label" id="gn-series">Series</span>
          <div class="seg" role="group" aria-labelledby="gn-series">
            @for (o of seriesOptions; track o.value) {
              <button type="button" class="js-gn-series" [attr.aria-pressed]="settings().series === o.value" (click)="set({ series: o.value })">{{ o.label }}</button>
            }
          </div>
        </div>
        <div class="gns__field">
          <span class="gns__label" id="gn-teams">Teams</span>
          <div class="seg" role="group" aria-labelledby="gn-teams">
            <button type="button" class="js-gn-teams" [attr.aria-pressed]="!settings().teams" (click)="set({ teams: false })">Off</button>
            <button type="button" class="js-gn-teams" [attr.aria-pressed]="settings().teams" (click)="set({ teams: true })">On</button>
          </div>
        </div>
        <div class="gns__field">
          <span class="gns__label" id="gn-blind">Blind mode</span>
          <div class="seg" role="group" aria-labelledby="gn-blind">
            <button type="button" class="js-gn-blind" [attr.aria-pressed]="!settings().blind" (click)="set({ blind: false })">Off</button>
            <button type="button" class="js-gn-blind" [attr.aria-pressed]="settings().blind" (click)="set({ blind: true })">On</button>
          </div>
        </div>

        @if (!night) {
          <div class="gns__field">
            <span class="gns__label" id="gn-people">Invite ({{ picked().size }} of {{ limits.maxInvitees }})</span>
            <div class="gns__people-box">
              @if (contactsError()) {
                <p class="field__error" role="alert"><svg icon="alert" class="ic--sm" />{{ contactsError() }}</p>
              } @else if (!contacts()) {
                <p class="sm muted">Loading your friends…</p>
              } @else if (!contacts()!.length) {
                <p class="sm muted js-gn-nofriends">No one to invite yet. People you finish a game with show up here.</p>
              } @else {
                <ul class="gns__people" aria-labelledby="gn-people">
                  @for (c of contacts()!; track c.id) {
                    <li><label>
                      <input type="checkbox" class="js-gn-invitee" [attr.data-name]="c.displayName" [checked]="picked().has(c.id)" (change)="toggle(c.id)" />
                      <span>{{ c.displayName }}</span>
                    </label></li>
                  }
                </ul>
              }
            </div>
            @if (inviteError()) {
              <p class="field__error" role="alert"><svg icon="alert" class="ic--sm" />{{ inviteError() }}</p>
            }
          </div>
        } @else {
          <p class="sm muted">{{ night.invitees.length }} invited. The invite list can't change once the night is scheduled.</p>
        }

        @if (error()) {
          <p class="field__error js-gn-error" role="alert"><svg icon="alert" class="ic--sm" />{{ error() }}</p>
        }
      </form>
      <button dialogAction type="button" class="btn js-cancel" (click)="ref.close()">Cancel</button>
      <button dialogAction type="submit" form="gn-form" class="btn btn--primary js-gn-save" [busy]="busy()" [disabled]="busy()">{{ night ? 'Save changes' : 'Schedule' }}</button>
    </app-dialog-shell>
  `,
})
export class GameNightScheduleComponent implements OnInit {
  protected readonly ref = inject<DialogRef<GameNight>>(DialogRef);
  private readonly data = inject<GameNightScheduleData>(DIALOG_DATA);
  private readonly service = inject(GameNightService);

  protected readonly night = this.data.night ?? null;
  protected readonly limits = NIGHT_LIMITS;
  protected readonly boards = [5, 6] as const;
  protected readonly turns = [15, 30, 60, 90] as const;
  protected readonly botSpeeds = [
    { value: 'relaxed', label: 'Relaxed' },
    { value: 'normal', label: 'Normal' },
    { value: 'fast', label: 'Fast' },
  ] as const;
  protected readonly hintOptions = [
    { value: 'off', label: 'Off' },
    { value: 'three', label: '3 each' },
    { value: 'unlimited', label: 'Unlimited' },
  ] as const;
  protected readonly seriesOptions = [
    { value: 'off', label: 'One game' },
    { value: 'bo3', label: 'Best of 3' },
    { value: 'bo5', label: 'Best of 5' },
  ] as const;
  protected readonly zoneHint = `In your time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'}).`;

  protected readonly title = signal(this.night?.title ?? '');
  protected readonly start = signal(toLocalInput(this.night?.startsAt ?? suggestedStart(Date.now())));
  protected readonly settings = signal<GameNightSettings>({ ...(this.night?.settings ?? DEFAULT_NIGHT_SETTINGS) });
  protected readonly contacts = signal<GameNightContact[] | null>(null);
  protected readonly contactsError = signal<string | null>(null);
  protected readonly picked = signal<ReadonlySet<string>>(new Set());
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly titleError = signal<string | null>(null);
  protected readonly startError = signal<string | null>(null);
  protected readonly inviteError = signal<string | null>(null);

  protected readonly minInput = computed(() => toLocalInput(Date.now() + NIGHT_LIMITS.minLeadMinutes * MINUTE));
  protected readonly maxInput = computed(() => toLocalInput(Date.now() + NIGHT_LIMITS.maxLeadDays * 24 * 60 * MINUTE));

  ngOnInit(): void {
    if (this.night) return;
    this.service.contacts().then(
      (list) => this.contacts.set(list),
      (err) => this.contactsError.set(nightErrorMessage(err, "Couldn't load your friends.")),
    );
  }

  protected set(patch: Partial<GameNightSettings>): void {
    this.settings.update((s) => ({ ...s, ...patch }));
  }

  protected toggle(id: string): void {
    const next = new Set(this.picked());
    if (next.has(id)) next.delete(id);
    else if (next.size < NIGHT_LIMITS.maxInvitees) next.add(id);
    this.picked.set(next);
    this.inviteError.set(null);
  }

  /** Checks what it can before asking the server, which checks everything again. */
  private validate(): number | null {
    this.titleError.set(null);
    this.startError.set(null);
    this.inviteError.set(null);
    this.error.set(null);
    let ok = true;
    if ([...this.title().trim()].length > NIGHT_LIMITS.titleMax) {
      this.titleError.set(`The title can be up to ${NIGHT_LIMITS.titleMax} characters.`);
      ok = false;
    }
    const startsAt = fromLocalInput(this.start());
    // Settings of a night about to start can still change: only a moved start must be 15 minutes out.
    if (this.night && startsAt === this.night.startsAt) return startsAt;
    if (startsAt === null) {
      this.startError.set('Pick a start date and time.');
      ok = false;
    } else if (startsAt < Date.now() + NIGHT_LIMITS.minLeadMinutes * MINUTE) {
      this.startError.set(`Pick a start at least ${NIGHT_LIMITS.minLeadMinutes} minutes from now.`);
      ok = false;
    } else if (startsAt > Date.now() + NIGHT_LIMITS.maxLeadDays * 24 * 60 * MINUTE) {
      this.startError.set(`Pick a start within the next ${NIGHT_LIMITS.maxLeadDays} days.`);
      ok = false;
    }
    if (!this.night && this.picked().size === 0) {
      this.inviteError.set('Invite at least one person.');
      ok = false;
    }
    return ok ? startsAt : null;
  }

  protected async save(): Promise<void> {
    if (this.busy()) return;
    const startsAt = this.validate();
    if (startsAt === null) return;
    const input: GameNightInput = { title: this.title().trim(), settings: this.settings() };
    // An unchanged start isn't sent: the server would hold it to the 15-minute lead again.
    if (!this.night || startsAt !== this.night.startsAt) input.startsAt = startsAt;
    if (!this.night) input.invitees = [...this.picked()];
    this.busy.set(true);
    try {
      const saved = this.night ? await this.service.edit(this.night.id, input) : await this.service.create(input);
      this.ref.close(saved);
    } catch (err) {
      this.error.set(nightErrorMessage(err, "Couldn't save the game night."));
    } finally {
      this.busy.set(false);
    }
  }
}

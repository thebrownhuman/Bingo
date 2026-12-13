import { Component, Type, signal } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { AppDialog } from './app-dialog.service';
import { AvatarBadge, AvatarComponent, seatColor } from './avatar.component';
import { AVATAR_COLORS, PublicAvatar } from '../core/avatars';
import { ButtonComponent } from './button.component';
import { ChipComponent, ChipKind } from './chip.component';
import { FieldComponent, FieldInputDirective } from './field.component';
import { IconComponent } from './icon.component';
import { GHOST_CLICK_MS, OverlayCloseGuard } from './overlay-close-guard';
import { ProgressComponent } from './progress.component';
import { MAX_VISIBLE_TOASTS, MIN_TOAST_MS, ToastService } from './toast.service';
import { ToastHostComponent } from './toast-host.component';

function render<T>(type: Type<T>): { fixture: ComponentFixture<T>; el: HTMLElement } {
  const fixture = TestBed.createComponent(type);
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement };
}

describe('IconComponent', () => {
  @Component({ imports: [IconComponent], template: `<svg icon="crown" />` })
  class Host {}

  it('points at the sprite symbol and hides itself from assistive tech', () => {
    const svg = render(Host).el.querySelector('svg')!;
    expect(svg.classList).toContain('ic');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.querySelector('use')!.getAttribute('href')).toBe('#i-crown');
  });
});

describe('ButtonComponent (busy)', () => {
  @Component({ imports: [ButtonComponent], template: `<button type="button" [busy]="busy()">Save</button>` })
  class Host {
    readonly busy = signal(false);
  }

  it('shows a spinner and marks itself busy, keeping its label', () => {
    const { fixture, el } = render(Host);
    const btn = el.querySelector('button')!;
    expect(btn.querySelector('.spin')).toBeNull();
    expect(btn.hasAttribute('aria-busy')).toBeFalse();

    fixture.componentInstance.busy.set(true);
    fixture.detectChanges();
    expect(btn.querySelector('.spin')).not.toBeNull();
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.textContent?.trim()).toBe('Save');
  });
});

describe('FieldComponent', () => {
  @Component({
    imports: [FieldComponent, FieldInputDirective],
    template: `
      <app-field label="Password" [hint]="hint()" [error]="error()" [revealable]="true">
        <input fieldInput type="password" />
        <p fieldExtra class="extra">Rules</p>
      </app-field>`,
  })
  class Host {
    readonly hint = signal('');
    readonly error = signal<string | null>(null);
  }

  it('labels its input and wires hint and error into aria', () => {
    const { fixture, el } = render(Host);
    const input = el.querySelector('input')!;
    const label = el.querySelector('label')!;
    expect(label.getAttribute('for')).toBe(input.id);
    expect(input.classList).toContain('field__input');
    expect(input.hasAttribute('aria-describedby')).toBeFalse();

    fixture.componentInstance.hint.set('At least 10 characters');
    fixture.componentInstance.error.set('Too short');
    fixture.detectChanges();
    const ids = input.getAttribute('aria-describedby')!.split(' ');
    expect(ids.map((id) => el.querySelector(`#${id}`)!.textContent?.trim())).toEqual(['At least 10 characters', 'Too short']);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(el.querySelector('app-field')!.classList).toContain('is-invalid');
    expect(el.querySelector('.extra')).not.toBeNull();
  });

  it('reveals and hides a password', () => {
    const { fixture, el } = render(Host);
    const input = el.querySelector('input')!;
    const toggle = el.querySelector<HTMLButtonElement>('.field__btn')!;
    expect(input.type).toBe('password');
    expect(toggle.getAttribute('aria-label')).toBe('Show password');

    toggle.click();
    fixture.detectChanges();
    expect(input.type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Hide password');
  });
});

describe('AvatarComponent', () => {
  @Component({
    imports: [AvatarComponent],
    template: `<app-avatar [name]="name()" [seat]="seat()" size="lg" [turn]="true" [badges]="badges()" />`,
  })
  class Host {
    readonly name = signal('Maya Lopez');
    readonly seat = signal(2);
    readonly badges = signal<AvatarBadge[]>(['host']);
  }

  it('shows initials in the seat colour with badges', () => {
    const { fixture, el } = render(Host);
    const avatar = el.querySelector<HTMLElement>('app-avatar')!;
    expect(avatar.textContent?.trim()).toBe('ML');
    expect(avatar.style.getPropertyValue('--c')).toBe('var(--p3)');
    expect(avatar.classList).toContain('avatar--lg');
    expect(avatar.classList).toContain('is-turn');
    expect(avatar.getAttribute('aria-hidden')).toBe('true');
    expect(avatar.querySelector('.avatar__b--host use')!.getAttribute('href')).toBe('#i-crown');

    fixture.componentInstance.badges.set(['ready', 'recon']);
    fixture.detectChanges();
    expect(avatar.querySelectorAll('.avatar__b').length).toBe(2);
    expect(avatar.querySelector('.avatar__b--recon .spin')).not.toBeNull();
  });

  it('shows a chosen emoji on its colour, a photo over both, and falls back when a photo breaks', () => {
    @Component({
      imports: [AvatarComponent],
      template: `<app-avatar name="Maya Lopez" [seat]="2" [avatar]="avatar()" />`,
    })
    class Picked {
      readonly avatar = signal<PublicAvatar | null>({ emoji: '🦊', color: 'coral', photoUrl: null });
    }
    const { fixture, el } = render(Picked);
    const avatar = el.querySelector<HTMLElement>('app-avatar')!;
    expect(avatar.querySelector('.avatar__emoji')!.textContent).toBe('🦊');
    expect(avatar.style.getPropertyValue('--c').toUpperCase()).toBe(AVATAR_COLORS['coral'].toUpperCase());

    const token = 'a'.repeat(32);
    fixture.componentInstance.avatar.set({ emoji: '🦊', color: 'coral', photoUrl: `/api/avatars/u1/${token}` });
    fixture.detectChanges();
    const img = avatar.querySelector<HTMLImageElement>('.avatar__img')!;
    expect(img.getAttribute('src')).toMatch(new RegExp(`/api/avatars/u1/${token}$`));
    expect(img.getAttribute('alt')).toBe('');
    img.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(avatar.querySelector('.avatar__img')).toBeNull();
    expect(avatar.querySelector('.avatar__emoji')!.textContent).toBe('🦊');
  });

  it('ignores avatar values off the lists or off this server', () => {
    @Component({
      imports: [AvatarComponent],
      template: `<app-avatar name="Maya Lopez" [seat]="2" [avatar]="avatar()" />`,
    })
    class Odd {
      readonly avatar = signal<PublicAvatar | null>({ emoji: '🦊', color: 'url(x)', photoUrl: 'https://evil.example/x.png' });
    }
    const { el } = render(Odd);
    const avatar = el.querySelector<HTMLElement>('app-avatar')!;
    expect(avatar.querySelector('img')).toBeNull();
    expect(avatar.textContent?.trim()).toBe('ML');
    expect(avatar.style.getPropertyValue('--c')).toBe('var(--p3)');
  });

  it('wraps seat colours around eight seats', () => {
    expect([0, 7, 8, 9, -1].map(seatColor)).toEqual(['var(--p1)', 'var(--p8)', 'var(--p1)', 'var(--p2)', 'var(--p1)']);
  });
});

describe('ChipComponent', () => {
  @Component({ imports: [ChipComponent], template: `<app-chip [kind]="kind()" icon="check">Ready</app-chip>` })
  class Host {
    readonly kind = signal<ChipKind>('ready');
  }

  it('renders its kind and icon', () => {
    const { fixture, el } = render(Host);
    const chip = el.querySelector('app-chip')!;
    expect(chip.classList).toContain('chip');
    expect(chip.classList).toContain('chip--ready');
    expect(chip.textContent?.trim()).toBe('Ready');
    expect(chip.querySelector('use')!.getAttribute('href')).toBe('#i-check');

    fixture.componentInstance.kind.set('away');
    fixture.detectChanges();
    expect(chip.classList).not.toContain('chip--ready');
    expect(chip.classList).toContain('chip--away');
  });
});

describe('ProgressComponent', () => {
  @Component({ imports: [ProgressComponent], template: `<app-progress [value]="value()" [max]="max()" label="Players ready" />` })
  class Host {
    readonly value = signal(2);
    readonly max = signal(4);
  }

  it('is a labelled progressbar with a clamped fill', () => {
    const { fixture, el } = render(Host);
    const bar = el.querySelector<HTMLElement>('app-progress')!;
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-label')).toBe('Players ready');
    expect(bar.getAttribute('aria-valuenow')).toBe('2');
    expect(bar.getAttribute('aria-valuemax')).toBe('4');
    expect(bar.style.getPropertyValue('--v')).toBe('0.5');

    fixture.componentInstance.value.set(9);
    fixture.detectChanges();
    expect(bar.style.getPropertyValue('--v')).toBe('1');
    fixture.componentInstance.max.set(0);
    fixture.detectChanges();
    expect(bar.style.getPropertyValue('--v')).toBe('0');
  });
});

describe('ToastService', () => {
  let toasts: ToastService;

  beforeEach(() => {
    toasts = TestBed.inject(ToastService);
  });

  afterEach(() => toasts.clear());

  it('shows three at a time and moves the queue on as they expire', fakeAsync(() => {
    for (const n of [1, 2, 3, 4]) toasts.info(`Toast ${n}`);
    expect(toasts.visible().map((t) => t.title)).toEqual(['Toast 1', 'Toast 2', 'Toast 3']);
    expect(MAX_VISIBLE_TOASTS).toBe(3);

    tick(MIN_TOAST_MS - 1);
    expect(toasts.visible().length).toBe(3);
    tick(1);
    expect(toasts.visible().map((t) => t.title)).toEqual(['Toast 4']);
    tick(MIN_TOAST_MS);
    expect(toasts.visible()).toEqual([]);
  }));

  it('never shortens a toast below the minimum and picks a default icon per kind', fakeAsync(() => {
    toasts.error('Could not join', { durationMs: 1000 });
    expect(toasts.visible()[0].icon).toBe('alert');
    tick(1000);
    expect(toasts.visible().length).toBe(1);
    tick(MIN_TOAST_MS);
    expect(toasts.visible().length).toBe(0);
  }));

  it('keeps toasts with an action until used or dismissed', fakeAsync(() => {
    const run = jasmine.createSpy('run');
    toasts.warn('Copied link', { action: { label: 'Undo', run } });
    tick(MIN_TOAST_MS * 3);
    expect(toasts.visible().length).toBe(1);

    toasts.runAction(toasts.visible()[0]);
    expect(run).toHaveBeenCalled();
    expect(toasts.visible().length).toBe(0);
  }));

  it('pauses while hovered or focused, then resumes', fakeAsync(() => {
    const id = toasts.success('Saved');
    tick(MIN_TOAST_MS - 100);
    toasts.pause(id);
    tick(MIN_TOAST_MS);
    expect(toasts.visible().length).toBe(1);
    toasts.resume(id);
    tick(1499);
    expect(toasts.visible().length).toBe(1);
    tick(1);
    expect(toasts.visible().length).toBe(0);
  }));
});

describe('ToastHostComponent', () => {
  it('announces toasts politely, errors as alerts, with a dismiss button', fakeAsync(() => {
    const { fixture, el } = render(ToastHostComponent);
    const toasts = TestBed.inject(ToastService);
    toasts.info('Auto-called 16 for Theo', { detail: 'Theo is away.' });
    toasts.error('Could not join');
    fixture.detectChanges();

    expect(el.querySelector('.toasts')!.getAttribute('aria-live')).toBe('polite');
    const items = el.querySelectorAll('.toast');
    expect(items.length).toBe(2);
    expect(items[0].hasAttribute('role')).toBeFalse();
    expect(items[0].querySelector('small')!.textContent).toBe('Theo is away.');
    expect(items[1].getAttribute('role')).toBe('alert');

    items[1].querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('.toast').length).toBe(1);
    toasts.clear();
  }));
});

describe('AppDialog.confirm', () => {
  let dialogs: AppDialog;

  const overlay = () => document.querySelector('.cdk-overlay-container')!;
  const flush = () => new Promise((r) => setTimeout(r));

  beforeEach(() => {
    dialogs = TestBed.inject(AppDialog);
  });

  afterEach(() => {
    dialogs.closeAll();
    overlay().innerHTML = '';
  });

  it('asks as an alertdialog when destructive, focusing Cancel, and resolves false on cancel', async () => {
    const answer = dialogs.confirm({ title: 'End the game for everyone?', body: 'No one wins.', confirmLabel: 'End game', destructive: true });
    await flush();
    const pane = overlay().querySelector('[role="alertdialog"]')!;
    expect(pane).not.toBeNull();
    expect(document.getElementById(pane.getAttribute('aria-labelledby')!)!.textContent).toBe('End the game for everyone?');
    expect(document.getElementById(pane.getAttribute('aria-describedby')!)!.textContent?.trim()).toBe('No one wins.');
    expect(document.activeElement?.classList).toContain('js-cancel');
    expect(overlay().querySelector('.js-confirm')!.classList).toContain('btn--danger');

    overlay().querySelector<HTMLButtonElement>('.js-cancel')!.click();
    expect(await answer).toBeFalse();
  });

  it('resolves true on confirm', async () => {
    const answer = dialogs.confirm({ title: 'Leave room 7K4P?', body: 'You can rejoin.', confirmLabel: 'Leave party' });
    await flush();
    expect(overlay().querySelector('[role="dialog"]')).not.toBeNull();
    expect(overlay().querySelector('.js-confirm')!.classList).toContain('btn--primary');
    overlay().querySelector<HTMLButtonElement>('.js-confirm')!.click();
    expect(await answer).toBeTrue();
  });

  it('can be a notice with a single button', async () => {
    const answer = dialogs.confirm({
      title: 'Maya ended the game',
      body: 'No winner this time.',
      confirmLabel: 'Arrange my board',
      cancelLabel: null,
      icon: 'info',
      quiet: true,
    });
    await flush();
    expect(overlay().querySelector('.js-cancel')).toBeNull();
    expect(overlay().querySelector('.dialog__icon--quiet use')!.getAttribute('href')).toBe('#i-info');
    overlay().querySelector<HTMLButtonElement>('.js-confirm')!.click();
    expect(await answer).toBeTrue();
  });

  it('counts Escape as no', async () => {
    const answer = dialogs.confirm({ title: 'Quit this game?', body: 'You lose.', confirmLabel: 'Quit game' });
    await flush();
    overlay()
      .querySelector('[role="dialog"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    expect(await answer).toBeFalse();
  });
});

describe('OverlayCloseGuard', () => {
  let guard: OverlayCloseGuard;
  let now: number;
  /** A finger tap (or mouse click) has detail >= 1; Enter/Space on a button gives 0. */
  const tap = () => new MouseEvent('click', { detail: 1 });
  const keyboard = () => new MouseEvent('click', { detail: 0 });
  const overlay = () => document.querySelector('.cdk-overlay-container')!;

  beforeEach(() => {
    now = Date.now();
    spyOn(Date, 'now').and.callFake(() => now);
    guard = TestBed.inject(OverlayCloseGuard);
  });

  afterEach(() => {
    TestBed.inject(AppDialog).closeAll();
    overlay()?.replaceChildren();
  });

  it('drops pointer clicks for a moment after an overlay closes, never keyboard ones', () => {
    expect(guard.isGhostClick(tap())).toBeFalse();
    guard.markClosed();
    now += GHOST_CLICK_MS - 1;
    expect(guard.isGhostClick(tap())).toBeTrue();
    expect(guard.isGhostClick(keyboard())).toBeFalse();
    now += 1;
    expect(guard.isGhostClick(tap())).toBeFalse();
  });

  it('hears every dialog close by itself', async () => {
    const answer = TestBed.inject(AppDialog).confirm({ title: 'Quit this game?', body: 'You lose.', confirmLabel: 'Quit game' });
    await new Promise((r) => setTimeout(r));
    expect(guard.isGhostClick(tap())).toBeFalse();
    overlay().querySelector<HTMLButtonElement>('.js-cancel')!.click();
    expect(await answer).toBeFalse();
    expect(guard.isGhostClick(tap())).toBeTrue();
  });

  it('counts a dismissed toast as a close', fakeAsync(() => {
    const fixture = TestBed.createComponent(ToastHostComponent);
    TestBed.inject(ToastService).error('Could not call that number.');
    fixture.detectChanges();
    expect(guard.isGhostClick(tap())).toBeFalse();
    fixture.nativeElement.querySelector('[aria-label="Dismiss"]').click();
    expect(guard.isGhostClick(tap())).toBeTrue();
    TestBed.inject(ToastService).clear();
    tick(10_000);
  }));
});

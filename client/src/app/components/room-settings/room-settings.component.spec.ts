import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SocketService } from '../../core/socket.service';
import { RoomSettings } from '../../core/models';
import { ToastService } from '../../ui/toast.service';
import { RoomSettingsComponent, roomSettingsOf, roomSettingsSummary } from './room-settings.component';

describe('RoomSettingsComponent', () => {
  let socket: { emitWithAck: jasmine.Spy };
  let toasts: jasmine.SpyObj<ToastService>;
  let fixture: ComponentFixture<RoomSettingsComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    socket = { emitWithAck: jasmine.createSpy('emitWithAck').and.resolveTo({ ok: true }) };
    toasts = jasmine.createSpyObj<ToastService>('ToastService', ['error']);
    TestBed.configureTestingModule({
      imports: [RoomSettingsComponent],
      providers: [
        { provide: SocketService, useValue: socket },
        { provide: ToastService, useValue: toasts },
      ],
    });
  });

  function render(settings: RoomSettings | undefined, canEdit: boolean): void {
    fixture = TestBed.createComponent(RoomSettingsComponent);
    fixture.componentRef.setInput('roomCode', 'ABCD');
    fixture.componentRef.setInput('settings', settings);
    fixture.componentRef.setInput('canEdit', canEdit);
    fixture.detectChanges();
    el = fixture.nativeElement;
  }

  const buttons = (sel: string) => Array.from(el.querySelectorAll<HTMLButtonElement>(sel));
  const pressed = (sel: string) => buttons(sel).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent!.trim());

  it('gives the host every option in labelled groups, with the current ones pressed', () => {
    render({ turnSeconds: 60, botSpeed: 'relaxed' }, true);
    expect(buttons('.js-turn').map((b) => b.textContent!.trim())).toEqual(['15 s', '30 s', '60 s', '90 s']);
    expect(buttons('.js-bots').map((b) => b.textContent!.trim())).toEqual(['Relaxed', 'Normal', 'Fast']);
    expect(pressed('.js-turn')).toEqual(['60 s']);
    expect(pressed('.js-bots')).toEqual(['Relaxed']);
    const groups = Array.from(el.querySelectorAll('[role="group"]'));
    expect(groups.map((g) => el.querySelector('#' + g.getAttribute('aria-labelledby'))?.textContent)).toEqual(['Turn time', 'Bot speed']);
    expect(buttons('.js-turn')[0].getAttribute('aria-label')).toBe('15 seconds');
  });

  it('shows the defaults when an older server sends no settings', () => {
    render(undefined, true);
    expect(pressed('.js-turn')).toEqual(['30 s']);
    expect(pressed('.js-bots')).toEqual(['Normal']);
  });

  it('sends a change and waits for the server state instead of guessing', async () => {
    render({ turnSeconds: 30, botSpeed: 'normal' }, true);
    buttons('.js-bots')[2].click();
    fixture.detectChanges();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', botSpeed: 'fast' });
    expect(buttons('.js-turn').every((b) => b.disabled)).toBeTrue();
    expect(pressed('.js-bots')).toEqual(['Normal']);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(buttons('.js-turn').some((b) => b.disabled)).toBeFalse();
  });

  it('does not send the value already picked', () => {
    render({ turnSeconds: 30, botSpeed: 'normal' }, true);
    buttons('.js-turn')[1].click();
    buttons('.js-bots')[1].click();
    expect(socket.emitWithAck).not.toHaveBeenCalled();
  });

  it('shows a refused change as an error', async () => {
    socket.emitWithAck.and.resolveTo({ ok: false, error: 'Room settings are locked once the game starts.' });
    render({ turnSeconds: 30, botSpeed: 'normal' }, true);
    buttons('.js-turn')[0].click();
    await fixture.whenStable();
    expect(toasts.error).toHaveBeenCalledOnceWith('Room settings are locked once the game starts.');
  });

  it('shows read-only text to everyone but the host', () => {
    render({ turnSeconds: 90, botSpeed: 'fast' }, false);
    expect(el.querySelector('button')).toBeNull();
    expect(el.querySelector('.js-turn-ro')!.textContent).toBe('90 seconds');
    expect(el.querySelector('.js-bots-ro')!.textContent).toBe('Fast');
    expect(el.textContent).toContain('Set by the host');
  });

  it('gives each card its own ids so two on one page stay labelled', () => {
    render(undefined, true);
    const first = el.querySelector('h2')!.id;
    render(undefined, true);
    expect(el.querySelector('h2')!.id).not.toBe(first);
  });
});

describe('room settings helpers', () => {
  it('falls back to the defaults', () => {
    expect(roomSettingsOf(null)).toEqual({ turnSeconds: 30, botSpeed: 'normal' });
    expect(roomSettingsOf({})).toEqual({ turnSeconds: 30, botSpeed: 'normal' });
    expect(roomSettingsOf({ settings: { turnSeconds: 15, botSpeed: 'fast' } })).toEqual({ turnSeconds: 15, botSpeed: 'fast' });
  });

  it('sums them up in one line', () => {
    expect(roomSettingsSummary({ turnSeconds: 30, botSpeed: 'normal' }, false)).toBe('30 s turns');
    expect(roomSettingsSummary({ turnSeconds: 90, botSpeed: 'relaxed' }, true)).toBe('90 s turns · Relaxed bots');
  });
});

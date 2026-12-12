import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SocketService } from '../../core/socket.service';
import { InviteOnlineComponent, formatWait, invitedMessage, resetInviteOnlineLimits } from './invite-online.component';

describe('InviteOnlineComponent', () => {
  let socket: { emitWithAck: jasmine.Spy };
  let fixture: ComponentFixture<InviteOnlineComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    resetInviteOnlineLimits();
    socket = { emitWithAck: jasmine.createSpy('emitWithAck').and.resolveTo({ ok: true, invited: 3 }) };
    TestBed.configureTestingModule({
      imports: [InviteOnlineComponent],
      providers: [{ provide: SocketService, useValue: socket }],
    });
  });

  afterEach(() => resetInviteOnlineLimits());

  function render(): void {
    fixture = TestBed.createComponent(InviteOnlineComponent);
    fixture.componentRef.setInput('roomCode', 'AB12');
    fixture.detectChanges();
    el = fixture.nativeElement;
  }

  const btn = () => el.querySelector<HTMLButtonElement>('.js-invite-online')!;
  const status = () => el.querySelector('.js-invite-status')!.textContent!.trim();

  async function press(): Promise<void> {
    btn().click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('sends the invite and says how many players it reached', async () => {
    render();
    expect(btn().textContent!.trim()).toBe('Invite everyone online');
    expect(el.querySelector('.js-invite-status')!.getAttribute('role')).toBe('status');
    await press();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:inviteOnline', { roomCode: 'AB12' });
    expect(status()).toBe('Invited 3 players');
    expect(btn().disabled).toBeFalse();
  });

  it('says so when no one else is online', async () => {
    socket.emitWithAck.and.resolveTo({ ok: true, invited: 0 });
    render();
    await press();
    expect(status()).toBe('No one else is online right now');
  });

  it('shows a refusal as is', async () => {
    socket.emitWithAck.and.resolveTo({ ok: false, error: 'The room is full.' });
    render();
    await press();
    expect(status()).toBe('The room is full.');
  });

  it('disables the button with a countdown while rate limited, also after being recreated', async () => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(1_000_000));
    try {
      socket.emitWithAck.and.resolveTo({ ok: false, error: 'You sent an invite a moment ago. Try again soon.', retryAfterMs: 105_000 });
      render();
      btn().click();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
      expect(btn().disabled).toBeTrue();
      expect(status()).toBe('Try again in 1:45');

      jasmine.clock().tick(5_000);
      fixture.detectChanges();
      expect(status()).toBe('Try again in 1:40');

      // The setup screen swaps layouts on ready: a new button keeps the wait.
      fixture.destroy();
      render();
      await Promise.resolve();
      fixture.detectChanges();
      expect(btn().disabled).toBeTrue();
      expect(status()).toBe('Try again in 1:40');

      jasmine.clock().tick(100_000);
      fixture.detectChanges();
      expect(btn().disabled).toBeFalse();
      expect(status()).toBe('');
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('formats messages and waits', () => {
    expect(invitedMessage(1)).toBe('Invited 1 player');
    expect(invitedMessage(2)).toBe('Invited 2 players');
    expect(invitedMessage(0)).toBe('No one else is online right now');
    expect(formatWait(105_000)).toBe('1:45');
    expect(formatWait(59_001)).toBe('1:00');
    expect(formatWait(9_000)).toBe('0:09');
  });
});

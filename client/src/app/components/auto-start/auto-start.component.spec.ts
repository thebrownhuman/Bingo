import { ComponentFixture, TestBed, fakeAsync, tick, discardPeriodicTasks } from '@angular/core/testing';
import { signal } from '@angular/core';
import { SocketService } from '../../core/socket.service';
import { ToastService } from '../../ui/toast.service';
import { AutoStartComponent, countdownAnnouncement, countdownSeconds } from './auto-start.component';

describe('countdownSeconds', () => {
  it('rounds up and never shows 0 while it runs', () => {
    expect(countdownSeconds(5_000)).toBe(5);
    expect(countdownSeconds(4_001)).toBe(5);
    expect(countdownSeconds(4_000)).toBe(4);
    expect(countdownSeconds(10)).toBe(1);
    expect(countdownSeconds(-300)).toBe(1);
  });
});

describe('countdownAnnouncement', () => {
  it('tells everyone, and the host how to hold it', () => {
    expect(countdownAnnouncement(5, false)).toBe("Everyone's ready. The game starts in 5 seconds.");
    expect(countdownAnnouncement(1, false)).toBe("Everyone's ready. The game starts in 1 second.");
    expect(countdownAnnouncement(5, true)).toBe("Everyone's ready. The game starts in 5 seconds. Press Wait to hold it.");
  });
});

describe('AutoStartComponent', () => {
  let socket: { clockOffset: ReturnType<typeof signal<number | null>>; holdAutoStart: jasmine.Spy };
  let toasts: jasmine.SpyObj<ToastService>;
  let fixture: ComponentFixture<AutoStartComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    socket = { clockOffset: signal<number | null>(null), holdAutoStart: jasmine.createSpy('holdAutoStart').and.resolveTo({ ok: true }) };
    toasts = jasmine.createSpyObj<ToastService>('ToastService', ['error']);
    TestBed.configureTestingModule({
      imports: [AutoStartComponent],
      providers: [
        { provide: SocketService, useValue: socket },
        { provide: ToastService, useValue: toasts },
      ],
    });
  });

  function render(at: number, isHost = false): void {
    fixture = TestBed.createComponent(AutoStartComponent);
    fixture.componentRef.setInput('roomCode', 'AB12');
    fixture.componentRef.setInput('at', at);
    fixture.componentRef.setInput('isHost', isHost);
    fixture.detectChanges();
    el = fixture.nativeElement;
  }

  const n = () => el.querySelector('.js-auto-start-n')!.textContent!.trim();
  const live = () => el.querySelector('.js-auto-start-live')!;

  it('counts down from the server deadline', fakeAsync(() => {
    render(Date.now() + 5_000);
    expect(n()).toBe('5');
    expect(el.querySelector('.js-auto-start-text')!.textContent!.trim()).toBe('Starting in 5…');
    tick(1_000);
    fixture.detectChanges();
    expect(n()).toBe('4');
    tick(2_000);
    fixture.detectChanges();
    expect(n()).toBe('2');
    fixture.destroy();
  }));

  it("reads the deadline on the server's clock", fakeAsync(() => {
    // The server runs 10 s ahead of this device: its deadline 13 s from local now is 3 s away.
    socket.clockOffset.set(10_000);
    render(Date.now() + 13_000);
    expect(n()).toBe('3');
    fixture.destroy();
  }));

  it('starts over when the server sends a new deadline', fakeAsync(() => {
    render(Date.now() + 5_000);
    tick(3_000);
    fixture.detectChanges();
    expect(n()).toBe('2');
    fixture.componentRef.setInput('at', Date.now() + 5_000);
    fixture.detectChanges();
    expect(n()).toBe('5');
    fixture.destroy();
  }));

  it('gives a guest no buttons', fakeAsync(() => {
    render(Date.now() + 5_000);
    expect(el.querySelector('.js-start-now')).toBeNull();
    expect(el.querySelector('.js-wait')).toBeNull();
    fixture.destroy();
  }));

  it('gives the host Start now, which asks the room to start', fakeAsync(() => {
    render(Date.now() + 5_000, true);
    let pressed = 0;
    fixture.componentInstance.startNow.subscribe(() => pressed++);
    el.querySelector<HTMLButtonElement>('.js-start-now')!.click();
    expect(pressed).toBe(1);
    expect(el.querySelector('.js-auto-start-text')).toBeNull();
    fixture.destroy();
  }));

  it('lets the host hold the countdown with Wait', fakeAsync(() => {
    render(Date.now() + 5_000, true);
    el.querySelector<HTMLButtonElement>('.js-wait')!.click();
    tick();
    expect(socket.holdAutoStart).toHaveBeenCalledOnceWith('AB12');
    expect(toasts.error).not.toHaveBeenCalled();
    fixture.destroy();
  }));

  it('says so when Wait is refused', fakeAsync(() => {
    socket.holdAutoStart.and.resolveTo({ ok: false, error: 'Only the host can hold the countdown.' });
    render(Date.now() + 5_000, true);
    el.querySelector<HTMLButtonElement>('.js-wait')!.click();
    tick();
    expect(toasts.error).toHaveBeenCalledOnceWith('Only the host can hold the countdown.');
    fixture.destroy();
  }));

  it('announces once through a polite live region, not every second', fakeAsync(() => {
    render(Date.now() + 5_000);
    expect(live().getAttribute('aria-live')).toBe('polite');
    expect(live().textContent!.trim()).toBe('');
    tick(100);
    fixture.detectChanges();
    const first = live().textContent!.trim();
    expect(first).toBe("Everyone's ready. The game starts in 5 seconds.");
    tick(2_000);
    fixture.detectChanges();
    expect(live().textContent!.trim()).toBe(first);
    // The visible number is not read out each second.
    expect(el.querySelector('.as__ring')!.getAttribute('aria-hidden')).toBe('true');
    discardPeriodicTasks();
    fixture.destroy();
  }));
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { GameNight, GameNightService } from '../../core/gamenight';
import { SocketService } from '../../core/socket.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { ToastService } from '../../ui/toast.service';
import { GameNightCardComponent } from './gamenight-card.component';

const NOW = Date.UTC(2026, 11, 18, 12, 0);

function night(over: Partial<GameNight> = {}): GameNight {
  return {
    id: 'n1',
    title: 'Friday bingo',
    startsAt: NOW + 2 * 60 * 60_000,
    status: 'scheduled',
    hostId: 'h',
    hostName: 'Hana',
    isHost: false,
    you: 'pending',
    settings: { boardSize: 5, speed: false, blind: false, teams: false, series: 'off', turnSeconds: 30, botSpeed: 'normal', hints: 'off' },
    invitees: [{ userId: 'me', name: 'Me', rsvp: 'pending' }],
    counts: { pending: 1, yes: 0, maybe: 0, no: 0 },
    roomCode: null,
    canOpen: false,
    canAnswer: true,
    openUntil: NOW + 2 * 60 * 60_000 + 15 * 60_000,
    serverNow: NOW,
    ...over,
  };
}

describe('GameNightCardComponent', () => {
  let nights: GameNight[];
  let rsvp: jasmine.Spy;
  let openGameNight: jasmine.Spy;
  let navigate: jasmine.Spy;
  let eventSignal: ReturnType<typeof signal<unknown>>;
  let toasts: jasmine.Spy;

  beforeEach(() => {
    localStorage.removeItem('bingo-gamenight-rows');
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
    nights = [night()];
    rsvp = jasmine.createSpy('rsvp').and.callFake((id: string, answer: string) => Promise.resolve(night({ id, you: answer as GameNight['you'] })));
    openGameNight = jasmine.createSpy('openGameNight').and.resolveTo({ ok: true, roomCode: 'AB12' });
    navigate = jasmine.createSpy('navigate').and.resolveTo(true);
    eventSignal = signal<unknown>(null);
    toasts = jasmine.createSpy('show');
    TestBed.configureTestingModule({
      imports: [GameNightCardComponent],
      providers: [
        { provide: GameNightService, useValue: { list: () => Promise.resolve({ nights, serverNow: NOW }), rsvp } },
        { provide: SocketService, useValue: { gameNightEvent: eventSignal, connected: signal(true), openGameNight, joinParty: () => Promise.resolve({ ok: true }) } },
        { provide: Router, useValue: { navigate } },
        { provide: AppDialog, useValue: { open: () => ({ closed: { subscribe: () => undefined } }) } },
        { provide: ToastService, useValue: { show: toasts } },
      ],
    });
  });

  afterEach(() => jasmine.clock().uninstall());

  async function render() {
    const fixture = TestBed.createComponent(GameNightCardComponent);
    fixture.detectChanges();
    await fixture.componentInstance.load();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, el, text };
  }

  it('lists an invited night with its name, countdown and answer buttons', async () => {
    const { el, text } = await render();
    expect(text('.js-gn-name')).toBe('Friday bingo');
    expect(text('.js-gn-countdown')).toBe('in 2h 00m');
    expect([...el.querySelectorAll('.js-gn-rsvp')].map((b) => b.textContent!.trim())).toEqual(['Yes', 'Maybe', 'No']);
  });

  it('names an untitled night after its host', async () => {
    nights = [night({ title: '' })];
    const { text } = await render();
    expect(text('.js-gn-name')).toBe("Hana's game night");
  });

  it('sends the answer and shows it as pressed', async () => {
    const { el, fixture } = await render();
    (el.querySelector('.js-gn-rsvp[data-answer="maybe"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(rsvp).toHaveBeenCalledWith('n1', 'maybe');
    expect(el.querySelector('.js-gn-rsvp[data-answer="maybe"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('says so when there is nothing planned', async () => {
    nights = [];
    const { text } = await render();
    expect(text('.js-gn-empty')).toContain('Plan a game for later');
  });

  it('gives the host "Open the room" once the start has come, and opens it', async () => {
    nights = [night({ isHost: true, you: null, canAnswer: false, canOpen: true, startsAt: NOW })];
    const { el, fixture } = await render();
    expect(el.querySelector('.js-gn-rsvp')).toBeNull();
    (el.querySelector('.js-gn-open') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(openGameNight).toHaveBeenCalledWith('n1');
    expect(navigate).toHaveBeenCalledWith(['/room', 'AB12']);
  });

  it('offers invitees who are not out a way into the open room', async () => {
    nights = [night({ status: 'open', roomCode: 'AB12', you: 'yes', canAnswer: false })];
    const { text } = await render();
    expect(text('.js-gn-join')).toBe('Join AB12');
  });

  it('shows a cancelled night as cancelled, with no answer buttons', async () => {
    nights = [night({ status: 'cancelled', canAnswer: false })];
    const { el, text } = await render();
    expect(text('.js-gn-state')).toBe('Cancelled');
    expect(el.querySelector('.js-gn-rsvp')).toBeNull();
  });

  it('shows 3 rows and the rest behind "show all"', async () => {
    nights = ['a', 'b', 'c', 'd', 'e'].map((id) => night({ id }));
    const { el, fixture } = await render();
    expect(el.querySelectorAll('.js-gn-row').length).toBe(3);
    (el.querySelector('.js-gn-more') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelectorAll('.js-gn-row').length).toBe(5);
  });

  it('toasts what the server says and reloads when a night changes', async () => {
    const { fixture } = await render();
    nights = [night(), night({ id: 'n2', title: 'Second' })];
    eventSignal.set({ id: 'n2', kind: 'invited', message: 'Hana invited you to a game night.', serverNow: NOW });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(toasts).toHaveBeenCalledWith('Hana invited you to a game night.', { kind: 'info' });
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('.js-gn-row').length).toBe(2);
  });

  it('refreshes quietly on an event with no message', async () => {
    const { fixture } = await render();
    eventSignal.set({ id: 'n1', kind: 'opened', message: '', serverNow: NOW });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(toasts).not.toHaveBeenCalled();
  });

  it('keeps its size when the data arrives, so the lobby does not shift', async () => {
    localStorage.setItem('bingo-gamenight-rows', '1');
    let resolve!: (v: { nights: GameNight[]; serverNow: number }) => void;
    TestBed.overrideProvider(GameNightService, { useValue: { list: () => new Promise((r) => (resolve = r)), rsvp } });
    const fixture = TestBed.createComponent(GameNightCardComponent);
    const host = document.createElement('div');
    host.style.width = '360px';
    document.body.appendChild(host);
    host.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    const card = () => (fixture.nativeElement as HTMLElement).querySelector('.js-gn-card') as HTMLElement;
    const before = card().getBoundingClientRect().height;
    resolve({ nights: [night()], serverNow: NOW });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(card().getBoundingClientRect().height).toBe(before);
    host.remove();
  });
});

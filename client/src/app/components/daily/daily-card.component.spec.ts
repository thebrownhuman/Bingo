import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DailyService, DailyStatus } from '../../core/daily';
import { SocketService } from '../../core/socket.service';
import { DailyCardComponent } from './daily-card.component';

const NOW = Date.UTC(2026, 11, 13, 6, 30);

function status(over: Partial<DailyStatus> = {}): DailyStatus {
  return {
    day: '2026-12-13',
    number: 1,
    nextAt: Date.UTC(2026, 11, 13, 18, 30),
    serverNow: NOW,
    lineup: ['normal', 'hard', 'lethal'],
    you: null,
    streak: { current: 0, best: 0, lastDay: null },
    canRank: true,
    ...over,
  };
}

describe('DailyCardComponent', () => {
  let current: DailyStatus;
  let startDaily: jasmine.Spy;
  let navigate: jasmine.Spy;

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
    current = status();
    startDaily = jasmine.createSpy('startDaily').and.resolveTo({ ok: true, roomCode: 'DX7K', ranked: true });
    navigate = jasmine.createSpy('navigate').and.resolveTo(true);
    TestBed.configureTestingModule({
      imports: [DailyCardComponent],
      providers: [
        { provide: DailyService, useValue: { status: () => Promise.resolve(current) } },
        { provide: SocketService, useValue: { startDaily } },
        { provide: Router, useValue: { navigate } },
      ],
    });
  });

  afterEach(() => jasmine.clock().uninstall());

  async function render() {
    const fixture = TestBed.createComponent(DailyCardComponent);
    fixture.detectChanges();
    await fixture.componentInstance.load();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, el, text };
  }

  it('shows the number, Play, the streak and the countdown', async () => {
    current = status({ streak: { current: 3, best: 5, lastDay: '2026-12-12' } });
    const { text } = await render();
    expect(text('.js-daily-number')).toBe('#1');
    expect(text('.js-daily-status')).toBe('Play');
    expect(text('.js-daily-streak')).toBe('Streak 🔥3 · best 5');
    expect(text('.js-daily-countdown')).toBe('12h 00m');
    expect(text('.js-daily-play')).toBe("Play today's daily");
  });

  it('shows a finished daily and offers practice', async () => {
    current = status({ you: { outcome: 'won', calls: 17, rank: 3 }, canRank: false });
    const { text } = await render();
    expect(text('.js-daily-status')).toBe('Done: Won in 17 (#3)');
    expect(text('.js-daily-play')).toBe("Practice today's daily");
  });

  it('starts the daily and opens its room', async () => {
    const { el, fixture } = await render();
    (el.querySelector('.js-daily-play') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(startDaily).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/room', 'DX7K']);
  });

  it('keeps its size while the status loads, so the lobby does not shift', async () => {
    let resolve!: (s: DailyStatus) => void;
    TestBed.overrideProvider(DailyService, { useValue: { status: () => new Promise<DailyStatus>((r) => (resolve = r)) } });
    const fixture = TestBed.createComponent(DailyCardComponent);
    const host = document.createElement('div');
    host.style.width = '360px';
    document.body.appendChild(host);
    host.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    const card = () => (fixture.nativeElement as HTMLElement).querySelector('.js-daily') as HTMLElement;
    const before = card().getBoundingClientRect().height;
    const play = () => (fixture.nativeElement as HTMLElement).querySelector('.js-daily-play') as HTMLButtonElement;
    expect(play().disabled).toBeTrue();

    resolve(status({ streak: { current: 12, best: 30, lastDay: '2026-12-12' }, you: { outcome: 'won', calls: 17, rank: 3 } }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(card().getBoundingClientRect().height).toBe(before);
    expect(play().disabled).toBeFalse();
    host.remove();
  });
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SocketService } from '../../core/socket.service';
import { PublicSeries, RoomSettings } from '../../core/models';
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

  function render(settings: RoomSettings | undefined, canEdit: boolean, series: PublicSeries | null = null): void {
    fixture = TestBed.createComponent(RoomSettingsComponent);
    fixture.componentRef.setInput('roomCode', 'ABCD');
    fixture.componentRef.setInput('settings', settings);
    fixture.componentRef.setInput('canEdit', canEdit);
    fixture.componentRef.setInput('series', series);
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
    expect(groups.map((g) => el.querySelector('#' + g.getAttribute('aria-labelledby'))?.textContent)).toEqual(['Board', 'Pattern', 'Speed', 'Turn time', 'Bot speed', 'Hints', 'Series', 'Teams', 'Blind']);
    expect(buttons('.js-hints').map((b) => b.textContent!.trim())).toEqual(['Off', '3 per game', 'Unlimited']);
    expect(pressed('.js-hints')).toEqual(['Off']);
    expect(buttons('.js-turn')[0].getAttribute('aria-label')).toBe('15 seconds');
  });

  it('leaves Hints out entirely in a room that never has them (a daily)', () => {
    for (const canEdit of [true, false]) {
      fixture = TestBed.createComponent(RoomSettingsComponent);
      fixture.componentRef.setInput('roomCode', 'ABCD');
      fixture.componentRef.setInput('settings', { turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
      fixture.componentRef.setInput('canEdit', canEdit);
      fixture.componentRef.setInput('showHints', false);
      fixture.detectChanges();
      el = fixture.nativeElement;
      expect(el.querySelectorAll('.js-hints, .js-hints-ro').length).withContext(`canEdit ${canEdit}`).toBe(0);
      expect(el.textContent).not.toContain('Hints');
    }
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

  describe('board size', () => {
    it('offers 5×5 and 6×6, 5×5 pressed when the room has no size set', () => {
      render({ turnSeconds: 30, botSpeed: 'normal' }, true);
      expect(buttons('.js-board').map((b) => b.textContent!.trim())).toEqual(['5×5', '6×6']);
      expect(buttons('.js-board').map((b) => b.getAttribute('aria-label'))).toEqual(['5 by 5', '6 by 6']);
      expect(pressed('.js-board')).toEqual(['5×5']);
      expect(el.querySelector('.js-board-note')!.textContent).toContain('Numbers 1 to 25, 5 lines to win.');
    });

    it('shows 6×6 pressed with its rules, and sends the pick', () => {
      render({ turnSeconds: 30, botSpeed: 'normal', boardSize: 6 }, true);
      expect(pressed('.js-board')).toEqual(['6×6']);
      expect(el.querySelector('.js-board-note')!.textContent).toContain('Numbers 1 to 36, 6 lines to win.');
      buttons('.js-board')[1].click();
      expect(socket.emitWithAck).not.toHaveBeenCalled();
      buttons('.js-board')[0].click();
      expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', boardSize: 5 });
    });

    it('tells everyone else the board and the lines to win', () => {
      render({ turnSeconds: 30, botSpeed: 'normal', boardSize: 6 }, false);
      expect(el.querySelector('.js-board-ro')!.textContent!.trim()).toBe('6×6 · 6 lines to win');
      render({ turnSeconds: 30, botSpeed: 'normal' }, false);
      expect(el.querySelector('.js-board-ro')!.textContent!.trim()).toBe('5×5 · 5 lines to win');
    });

    it('is left out of a daily challenge, which is always 5×5', () => {
      for (const canEdit of [true, false]) {
        fixture = TestBed.createComponent(RoomSettingsComponent);
        fixture.componentRef.setInput('roomCode', 'ABCD');
        fixture.componentRef.setInput('settings', { turnSeconds: 30, botSpeed: 'normal' });
        fixture.componentRef.setInput('canEdit', canEdit);
        fixture.componentRef.setInput('showBoard', false);
        fixture.detectChanges();
        el = fixture.nativeElement;
        expect(el.querySelectorAll('.js-board, .js-board-ro').length).withContext(`canEdit ${canEdit}`).toBe(0);
      }
    });
  });

  describe('Blind mode', () => {
    it('offers Off and On, Off pressed with no note when the room has no flag', () => {
      render({ turnSeconds: 30, botSpeed: 'normal' }, true);
      expect(buttons('.js-blind').map((b) => b.textContent!.trim())).toEqual(['Off', 'On']);
      expect(pressed('.js-blind')).toEqual(['Off']);
      expect(el.querySelector('.js-blind-note')).toBeNull();
    });

    it('sends blind: true, and blind: false to turn it off; never resends the current value', () => {
      render({ turnSeconds: 30, botSpeed: 'normal' }, true);
      buttons('.js-blind')[0].click();
      expect(socket.emitWithAck).not.toHaveBeenCalled();
      buttons('.js-blind')[1].click();
      expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', blind: true });
      socket.emitWithAck.calls.reset();
      render({ turnSeconds: 30, botSpeed: 'normal', blind: true }, true);
      expect(pressed('.js-blind')).toEqual(['On']);
      expect(el.querySelector('.js-blind-note')!.textContent).toContain("Nobody sees anyone else's lines until the game ends.");
      buttons('.js-blind')[1].click();
      expect(socket.emitWithAck).not.toHaveBeenCalled();
      buttons('.js-blind')[0].click();
      expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', blind: false });
    });

    it('tells everyone else whether it is on', () => {
      render({ turnSeconds: 30, botSpeed: 'normal', blind: true }, false);
      expect(el.querySelector('.js-blind-ro')!.textContent!.trim()).toBe('On');
      render({ turnSeconds: 30, botSpeed: 'normal' }, false);
      expect(el.querySelector('.js-blind-ro')!.textContent!.trim()).toBe('Off');
    });

    it('is left out of a daily challenge', () => {
      for (const canEdit of [true, false]) {
        fixture = TestBed.createComponent(RoomSettingsComponent);
        fixture.componentRef.setInput('roomCode', 'ABCD');
        fixture.componentRef.setInput('settings', { turnSeconds: 30, botSpeed: 'normal' });
        fixture.componentRef.setInput('canEdit', canEdit);
        fixture.componentRef.setInput('showBlind', false);
        fixture.detectChanges();
        el = fixture.nativeElement;
        expect(el.querySelectorAll('.js-blind, .js-blind-ro').length).withContext(`canEdit ${canEdit}`).toBe(0);
      }
    });
  });

  it('gives each card its own ids so two on one page stay labelled', () => {
    render(undefined, true);
    const first = el.querySelector('h2')!.id;
    render(undefined, true);
    expect(el.querySelector('h2')!.id).not.toBe(first);
  });

  describe('series', () => {
    const DEFAULTS: RoomSettings = { turnSeconds: 30, botSpeed: 'normal' };
    const row = (userId: string, points: number) => ({ userId, displayName: userId.toUpperCase(), points, left: false, guest: false, bot: false });
    const bo3 = (games: number, scores: [string, number][], championUserIds: string[] = []): PublicSeries => ({
      bestOf: 3,
      target: 2,
      games,
      scores: scores.map(([id, pts]) => row(id, pts)),
      championUserIds,
    });

    it('offers Off, Bo3 and Bo5 with Off pressed by default', () => {
      render(DEFAULTS, true);
      expect(buttons('.js-series').map((b) => b.textContent!.trim())).toEqual(['Off', 'Bo3', 'Bo5']);
      expect(buttons('.js-series').map((b) => b.getAttribute('aria-label'))).toEqual(['Off', 'Best of 3', 'Best of 5']);
      expect(pressed('.js-series')).toEqual(['Off']);
      expect(el.querySelector('.js-series-chip')).toBeNull();
    });

    it('sends the series pick', () => {
      render(DEFAULTS, true);
      buttons('.js-series')[2].click();
      expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', series: 'bo5' });
    });

    it('does not resend the series already set', () => {
      render(DEFAULTS, true, bo3(0, []));
      expect(pressed('.js-series')).toEqual(['Bo3']);
      buttons('.js-series')[1].click();
      expect(socket.emitWithAck).not.toHaveBeenCalled();
    });

    it('locks mid-series and says why, but the other settings stay open; no running score', () => {
      render(DEFAULTS, true, bo3(1, [['a', 1], ['b', 0]]));
      expect(buttons('.js-series').every((b) => b.disabled)).toBeTrue();
      expect(buttons('.js-turn').some((b) => b.disabled)).toBeFalse();
      const note = el.querySelector('.js-series-locked')!;
      expect(note.textContent).toContain('Locked until this series is won');
      expect(el.querySelector('[role="group"][aria-describedby="' + note.id + '"]')).not.toBeNull();
      expect(el.querySelector('.js-series-chip')).toBeNull();
      expect(el.textContent).not.toMatch(/A 1|B 0/);
    });

    it('opens again once the series is won', () => {
      render(DEFAULTS, true, bo3(2, [['a', 2], ['b', 0]], ['a']));
      expect(buttons('.js-series').some((b) => b.disabled)).toBeFalse();
      expect(el.querySelector('.js-series-locked')).toBeNull();
    });

    it('shows everyone else the series as text', () => {
      render(DEFAULTS, false, { ...bo3(0, []), bestOf: 5, target: 3 });
      expect(el.querySelector('.js-series-ro')?.textContent?.trim()).toBe('Best of 5');
      render(DEFAULTS, false);
      expect(el.querySelector('.js-series-ro')?.textContent?.trim()).toBe('Off');
    });
  });
});

describe('RoomSettingsComponent: teams', () => {
  let socket: { emitWithAck: jasmine.Spy };
  let fixture: ComponentFixture<RoomSettingsComponent>;
  let el: HTMLElement;
  const DEFAULTS: RoomSettings = { turnSeconds: 30, botSpeed: 'normal' };

  beforeEach(() => {
    socket = { emitWithAck: jasmine.createSpy('emitWithAck').and.resolveTo({ ok: true }) };
    TestBed.configureTestingModule({
      imports: [RoomSettingsComponent],
      providers: [
        { provide: SocketService, useValue: socket },
        { provide: ToastService, useValue: jasmine.createSpyObj<ToastService>('ToastService', ['error']) },
      ],
    });
  });

  function render(teams: boolean, canEdit: boolean, showTeams = true): void {
    fixture = TestBed.createComponent(RoomSettingsComponent);
    fixture.componentRef.setInput('roomCode', 'ABCD');
    fixture.componentRef.setInput('settings', DEFAULTS);
    fixture.componentRef.setInput('canEdit', canEdit);
    fixture.componentRef.setInput('teams', teams);
    fixture.componentRef.setInput('showTeams', showTeams);
    fixture.detectChanges();
    el = fixture.nativeElement;
  }

  const buttons = (sel: string) => Array.from(el.querySelectorAll<HTMLButtonElement>(sel));
  const pressed = () => buttons('.js-teams').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent!.trim());

  it('offers Off and On, Off by default, with no Shuffle until teams are on', () => {
    render(false, true);
    expect(buttons('.js-teams').map((b) => b.textContent!.trim())).toEqual(['Off', 'On']);
    expect(pressed()).toEqual(['Off']);
    expect(el.querySelector('.js-shuffle-teams')).toBeNull();
  });

  it('turns teams on with the teams key alone', () => {
    render(false, true);
    buttons('.js-teams')[1].click();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', teams: 'on' });
  });

  it('does not resend teams already on, and turns them off', () => {
    render(true, true);
    expect(pressed()).toEqual(['On']);
    buttons('.js-teams')[1].click();
    expect(socket.emitWithAck).not.toHaveBeenCalled();
    buttons('.js-teams')[0].click();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', teams: 'off' });
  });

  it('shuffles the teams once they are on', async () => {
    render(true, true);
    const shuffle = el.querySelector<HTMLButtonElement>('.js-shuffle-teams')!;
    expect(shuffle.textContent).toContain('Shuffle teams');
    shuffle.click();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', shuffleTeams: true });
    await fixture.whenStable();
  });

  it('shows everyone else whether teams are on', () => {
    render(true, false);
    expect(el.querySelector('.js-teams-ro')?.textContent?.trim()).toBe('Red v Blue');
    render(false, false);
    expect(el.querySelector('.js-teams-ro')?.textContent?.trim()).toBe('Off');
  });

  it('leaves Teams out in a room that never has them (a daily)', () => {
    for (const canEdit of [true, false]) {
      render(false, canEdit, false);
      expect(el.querySelectorAll('.js-teams, .js-teams-ro, .js-shuffle-teams').length).withContext(`canEdit ${canEdit}`).toBe(0);
    }
  });
});

describe('room settings helpers', () => {
  it('falls back to the defaults', () => {
    expect(roomSettingsOf(null)).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
    expect(roomSettingsOf({})).toEqual({ turnSeconds: 30, botSpeed: 'normal', hints: 'off' });
    expect(roomSettingsOf({ settings: { turnSeconds: 15, botSpeed: 'fast' } })).toEqual({ turnSeconds: 15, botSpeed: 'fast' });
  });

  it('sums them up in one line', () => {
    expect(roomSettingsSummary({ turnSeconds: 30, botSpeed: 'normal' }, false)).toBe('30 s turns');
    expect(roomSettingsSummary({ turnSeconds: 90, botSpeed: 'relaxed' }, true)).toBe('90 s turns · Relaxed bots');
    expect(roomSettingsSummary({ turnSeconds: 30, botSpeed: 'normal', boardSize: 5 }, false)).toBe('30 s turns');
    expect(roomSettingsSummary({ turnSeconds: 30, botSpeed: 'fast', boardSize: 6 }, true)).toBe('6×6 · 6 lines to win · 30 s turns · Fast bots');
    expect(roomSettingsSummary({ turnSeconds: 30, botSpeed: 'normal', blind: true }, false)).toBe('Blind · 30 s turns');
    expect(roomSettingsSummary({ turnSeconds: 15, botSpeed: 'fast', boardSize: 6, blind: true }, true)).toBe('Blind · 6×6 · 6 lines to win · 15 s turns · Fast bots');
  });
});

describe('RoomSettingsComponent: Speed', () => {
  let socket: { emitWithAck: jasmine.Spy };
  let fixture: ComponentFixture<RoomSettingsComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    socket = { emitWithAck: jasmine.createSpy('emitWithAck').and.resolveTo({ ok: true }) };
    TestBed.configureTestingModule({
      imports: [RoomSettingsComponent],
      providers: [
        { provide: SocketService, useValue: socket },
        { provide: ToastService, useValue: jasmine.createSpyObj<ToastService>('ToastService', ['error']) },
      ],
    });
  });

  function render(settings: RoomSettings | undefined, canEdit: boolean, showSpeed = true): void {
    fixture = TestBed.createComponent(RoomSettingsComponent);
    fixture.componentRef.setInput('roomCode', 'ABCD');
    fixture.componentRef.setInput('settings', settings);
    fixture.componentRef.setInput('canEdit', canEdit);
    fixture.componentRef.setInput('showSpeed', showSpeed);
    fixture.detectChanges();
    el = fixture.nativeElement;
  }

  const buttons = (sel: string) => Array.from(el.querySelectorAll<HTMLButtonElement>(sel));
  const pressed = (sel: string) => buttons(sel).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent!.trim());

  it('offers Off and On, Off pressed in an ordinary room, with the turn and bot pickers open', () => {
    render({ turnSeconds: 30, botSpeed: 'normal' }, true);
    expect(buttons('.js-speed').map((b) => b.textContent!.trim())).toEqual(['Off', 'On']);
    expect(pressed('.js-speed')).toEqual(['Off']);
    expect(buttons('.js-turn').some((b) => b.disabled)).toBeFalse();
    expect(buttons('.js-bots').some((b) => b.disabled)).toBeFalse();
    expect(el.querySelector('.js-speed-locked')).toBeNull();
    expect(buttons('.js-turn').map((b) => b.textContent!.trim())).toEqual(['15 s', '30 s', '60 s', '90 s']);
  });

  it('sends speed: true alone, and speed: false to turn it off', async () => {
    render({ turnSeconds: 30, botSpeed: 'normal' }, true);
    buttons('.js-speed')[1].click();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', speed: true });
    await fixture.whenStable();
    socket.emitWithAck.calls.reset();
    render({ turnSeconds: 30, botSpeed: 'normal', speed: true }, true);
    buttons('.js-speed')[0].click();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', speed: false });
  });

  it('picking the state it is already in sends nothing', () => {
    render({ turnSeconds: 30, botSpeed: 'normal' }, true);
    buttons('.js-speed')[0].click();
    expect(socket.emitWithAck).not.toHaveBeenCalled();
  });

  it('locks the turn and bot pickers while Speed is on, says why, and shows fast bots', () => {
    render({ turnSeconds: 60, botSpeed: 'relaxed', speed: true }, true);
    expect(pressed('.js-speed')).toEqual(['On']);
    expect(buttons('.js-turn').every((b) => b.disabled)).toBeTrue();
    expect(buttons('.js-bots').every((b) => b.disabled)).toBeTrue();
    expect(pressed('.js-turn')).toEqual([]);
    expect(pressed('.js-bots')).toEqual(['Fast']);
    const note = el.querySelector('.js-speed-locked')!.textContent!;
    expect(note).toContain('Locked by Speed: 10 s turns, fast bots');
    expect(note).toContain('60 s and relaxed bots come back');
    buttons('.js-turn')[0].click();
    expect(socket.emitWithAck).not.toHaveBeenCalled();
  });

  it('the host\'s own picks are back and pressed once Speed is off', () => {
    render({ turnSeconds: 60, botSpeed: 'relaxed' }, true);
    expect(pressed('.js-turn')).toEqual(['60 s']);
    expect(pressed('.js-bots')).toEqual(['Relaxed']);
    expect(buttons('.js-turn').some((b) => b.disabled)).toBeFalse();
  });

  it('non-hosts read On, 10 seconds and Fast', () => {
    render({ turnSeconds: 60, botSpeed: 'relaxed', speed: true }, false);
    expect(el.querySelector('.js-speed-ro')!.textContent).toBe('On');
    expect(el.querySelector('.js-turn-ro')!.textContent).toBe('10 seconds');
    expect(el.querySelector('.js-bots-ro')!.textContent).toBe('Fast');
  });

  it('is left out entirely in a room that never has Speed (a daily)', () => {
    for (const canEdit of [true, false]) {
      render({ turnSeconds: 30, botSpeed: 'normal' }, canEdit, false);
      expect(el.querySelectorAll('.js-speed, .js-speed-ro').length).withContext(`canEdit ${canEdit}`).toBe(0);
    }
  });

  it('summarises a Speed room', () => {
    expect(roomSettingsSummary({ turnSeconds: 60, botSpeed: 'relaxed', speed: true }, true)).toBe('Speed · 10 s turns · Fast bots');
    expect(roomSettingsSummary({ turnSeconds: 60, botSpeed: 'relaxed', speed: true }, false)).toBe('Speed · 10 s turns');
    expect(roomSettingsSummary({ turnSeconds: 30, botSpeed: 'normal', boardSize: 6, speed: true }, false)).toBe('Speed · 6×6 · 6 lines to win · 10 s turns');
    expect(roomSettingsSummary({ turnSeconds: 60, botSpeed: 'relaxed', speed: true, blind: true }, true)).toBe('Speed · Blind · 10 s turns · Fast bots');
  });
});

describe('RoomSettingsComponent: Pattern', () => {
  let socket: { emitWithAck: jasmine.Spy };
  let fixture: ComponentFixture<RoomSettingsComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    socket = { emitWithAck: jasmine.createSpy('emitWithAck').and.resolveTo({ ok: true }) };
    TestBed.configureTestingModule({
      imports: [RoomSettingsComponent],
      providers: [
        { provide: SocketService, useValue: socket },
        { provide: ToastService, useValue: jasmine.createSpyObj<ToastService>('ToastService', ['error']) },
      ],
    });
  });

  function render(settings: RoomSettings, canEdit: boolean, showPattern = true): void {
    fixture = TestBed.createComponent(RoomSettingsComponent);
    fixture.componentRef.setInput('roomCode', 'ABCD');
    fixture.componentRef.setInput('settings', settings);
    fixture.componentRef.setInput('canEdit', canEdit);
    fixture.componentRef.setInput('showPattern', showPattern);
    fixture.detectChanges();
    el = fixture.nativeElement;
  }
  const patterns = () => Array.from(el.querySelectorAll<HTMLButtonElement>('.js-pattern'));

  it('offers every pattern with a preview, Classic pressed by default', () => {
    render({ turnSeconds: 30, botSpeed: 'normal' }, true);
    expect(patterns().map((b) => b.textContent!.trim())).toEqual(['Classic', 'Four corners', 'X', 'Plus', 'Frame', 'Full house']);
    expect(patterns().filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset['pattern'])).toEqual(['classic']);
    // Four corners lights 4 of 25 preview cells.
    expect(patterns()[1].querySelectorAll('.pp i.on').length).toBe(4);
    expect(patterns()[1].querySelectorAll('.pp i').length).toBe(25);
    expect(el.querySelector('.js-pattern-note')?.textContent).toContain('5 lines win');
  });

  it('sends the pick, and not the one already set', async () => {
    render({ turnSeconds: 30, botSpeed: 'normal', pattern: 'x' }, true);
    expect(el.querySelector('.js-pattern-note')?.textContent).toContain('Mark all 9 cells');
    patterns()[5].click();
    await fixture.whenStable();
    expect(socket.emitWithAck).toHaveBeenCalledOnceWith('party:settings', { roomCode: 'ABCD', pattern: 'full' });
    socket.emitWithAck.calls.reset();
    patterns()[2].click();
    expect(socket.emitWithAck).not.toHaveBeenCalled();
  });

  it('6x6 previews have 36 cells', () => {
    render({ turnSeconds: 30, botSpeed: 'normal', boardSize: 6 }, true);
    expect(patterns()[3].querySelectorAll('.pp i').length).toBe(36);
    expect(patterns()[3].querySelectorAll('.pp i.on').length).toBe(20);
  });

  it('others read the pattern; a daily has no Pattern row', () => {
    render({ turnSeconds: 30, botSpeed: 'normal', pattern: 'frame' }, false);
    expect(el.querySelector('.js-pattern-ro')?.textContent?.trim()).toBe('Frame');
    render({ turnSeconds: 30, botSpeed: 'normal' }, true, false);
    expect(patterns().length).toBe(0);
    expect(el.querySelector('.js-pattern-ro')).toBeNull();
  });
});

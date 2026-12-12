import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { MAX_FLOATING, REACTION_SHOW_MS, ReactionsComponent } from './reactions.component';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { PublicPartyState, PublicPlayer } from '../../core/models';
import { PartyReaction, REACTIONS, ReactionId, ReactionThrottle, isReactionId, toReaction } from '../../core/reactions';

const seat = (over: Partial<PublicPlayer>): PublicPlayer => ({
  userId: 'x',
  displayName: 'X',
  role: 'player',
  ready: true,
  connected: true,
  away: false,
  linesCompleted: 0,
  quit: false,
  ...over,
});

function room(players: PublicPlayer[]): PublicPartyState {
  return {
    roomCode: '7K4P',
    adminUserId: 'maya',
    status: 'in_progress',
    maxPlayers: 8,
    players,
    currentTurnUserId: 'maya',
    calledNumbers: [],
    calls: [],
    winnerUserIds: [],
    turnEndsAt: null,
    yourLayout: [],
  };
}

const BOTH = [seat({ userId: 'maya', displayName: 'Maya' }), seat({ userId: 'me', displayName: 'Ben' })];

type Handler = (payload: unknown) => void;

/** Stands in for the socket.io connection `SocketService.raw()` hands out. */
class FakeRaw {
  connected = true;
  /** What the server acks each `party:react` with. */
  ackWith: { ok: boolean; error?: string } = { ok: true };
  readonly emit = jasmine
    .createSpy('emit')
    .and.callFake((_event: string, _payload: unknown, ack?: (res: unknown) => void) => ack?.(this.ackWith));
  readonly handlers = new Map<string, Set<Handler>>();
  on(event: string, fn: Handler): void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(fn);
  }
  off(event: string, fn: Handler): void {
    this.handlers.get(event)?.delete(fn);
  }
  fire(event: string, payload: unknown): void {
    for (const fn of this.handlers.get(event) ?? []) fn(payload);
  }
  listening(event: string): number {
    return this.handlers.get(event)?.size ?? 0;
  }
}

class FakeSocket {
  readonly state = signal<PublicPartyState | null>(room(BOTH));
  readonly connected = signal(true);
  live: FakeRaw | null = new FakeRaw();
  raw(): FakeRaw | null {
    return this.live;
  }
}

describe('core/reactions', () => {
  it('knows exactly the six ids', () => {
    expect(REACTIONS.map((r) => r.id)).toEqual(['clap', 'laugh', 'wow', 'fire', 'party', 'cry']);
    expect(REACTIONS.map((r) => r.glyph).join('')).toBe('👏😂😮🔥🎉😭');
    expect(isReactionId('fire')).toBeTrue();
    for (const bad of ['', 'Fire', '🔥', null, undefined, 3, {}]) expect(isReactionId(bad)).toBeFalse();
  });

  it('checks a party:reaction payload', () => {
    const ok = { roomCode: 'abcd', userId: 'u', displayName: 'Maya', emoji: 'fire', at: 5 };
    expect(toReaction(ok)).toEqual({ ...ok, roomCode: 'ABCD' } as PartyReaction);
    expect(toReaction({ ...ok, extra: '<b>x</b>' })).toEqual({ ...ok, roomCode: 'ABCD' } as PartyReaction);
    expect(toReaction({ ...ok, at: 'soon' })!.at).toEqual(jasmine.any(Number));
    for (const bad of [null, undefined, 'clap', {}, { ...ok, emoji: 'hello' }, { ...ok, emoji: '🔥' }, { ...ok, userId: 1 }, { ...ok, displayName: undefined }, { ...ok, roomCode: null }]) {
      expect(toReaction(bad)).toBeNull();
    }
  });

  it('throttles like the server: 3 in a burst, then one a second', () => {
    let now = 0;
    const t = new ReactionThrottle(() => now);
    expect([t.tryTake(), t.tryTake(), t.tryTake(), t.tryTake()]).toEqual([true, true, true, false]);
    now += 999;
    expect(t.tryTake()).toBeFalse();
    now += 1;
    expect(t.tryTake()).toBeTrue();
  });
});

describe('ReactionsComponent', () => {
  let socket: FakeSocket;
  let fixture: ComponentFixture<ReactionsComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    socket = new FakeSocket();
    TestBed.configureTestingModule({
      imports: [ReactionsComponent],
      providers: [provideHttpClient(), { provide: SocketService, useValue: socket }],
    });
    TestBed.inject(AuthService).current.set({ token: 't', user: { userId: 'me', username: 'ben', displayName: 'Ben', role: 'player' } });
    fixture = TestBed.createComponent(ReactionsComponent);
    fixture.componentRef.setInput('roomCode', '7K4P');
    el = fixture.nativeElement;
    fixture.detectChanges();
  });

  const trigger = () => el.querySelector<HTMLButtonElement>('.rx-open');
  /** The tray renders in the CDK overlay, outside the component. */
  const tray = () => document.querySelector<HTMLElement>('.rx-tray');
  const openTray = () => {
    if (!tray()) trigger()!.click();
    fixture.detectChanges();
  };
  const buttons = () => Array.from(tray()?.querySelectorAll<HTMLButtonElement>('.rx-btn') ?? []);
  const floats = () => Array.from(el.querySelectorAll('.rx-float')).map((f) => f.textContent!.replace(/\s+/g, ' ').trim());
  const tap = (id: ReactionId) => {
    openTray();
    tray()!.querySelector<HTMLButtonElement>(`[data-reaction="${id}"]`)!.click();
    fixture.detectChanges();
  };
  const incoming = (over: Partial<PartyReaction> = {}) => {
    socket.live!.fire('party:reaction', { roomCode: '7K4P', userId: 'maya', displayName: 'Maya', emoji: 'clap', at: 1, ...over });
    fixture.detectChanges();
  };

  it('opens a named menu of six labelled emoji from one button, and the floats are hidden from screen readers', () => {
    expect(trigger()!.getAttribute('aria-label')).toBe('Send a reaction');
    expect(trigger()!.getAttribute('aria-haspopup')).toBe('menu');
    expect(tray()).toBeNull();
    openTray();
    expect(trigger()!.getAttribute('aria-expanded')).toBe('true');
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual([
      'React with Clap',
      'React with Laugh',
      'React with Wow',
      'React with Fire',
      'React with Party',
      'React with Cry',
    ]);
    expect(tray()!.getAttribute('role')).toBe('menu');
    expect(tray()!.getAttribute('aria-label')).toBe('Send a reaction');
    expect(buttons().every((b) => b.getAttribute('role') === 'menuitem')).toBeTrue();
    expect(el.querySelector('.rx-floats')!.getAttribute('aria-hidden')).toBe('true');
    expect(el.querySelector('[aria-live]')).toBeNull();
  });

  it('sends the id and shows my own reaction once the server accepts it', fakeAsync(() => {
    tap('fire');
    expect(socket.live!.emit).toHaveBeenCalledOnceWith('party:react', { roomCode: '7K4P', emoji: 'fire' }, jasmine.any(Function));
    expect(tray()).withContext('picking closes the tray').toBeNull();
    expect(floats()).toEqual(['🔥You']);
    expect(el.querySelector('.rx-float--mine')).not.toBeNull();
    // The server's echo of my own reaction is not shown twice.
    incoming({ userId: 'me', displayName: 'Ben', emoji: 'fire' });
    expect(floats().length).toBe(1);
    tick(REACTION_SHOW_MS);
    fixture.detectChanges();
    expect(floats()).toEqual([]);
  }));

  it('shows nothing for a tap the server refuses (its rate limit can be emptier than ours after a reload)', fakeAsync(() => {
    socket.live!.ackWith = { ok: false, error: 'Too many reactions. Wait a moment.' };
    tap('clap');
    expect(socket.live!.emit).toHaveBeenCalledTimes(1);
    expect(floats()).toEqual([]);
  }));

  it("shows others' reactions with their name, and fades them out after about 2 s", fakeAsync(() => {
    incoming({ emoji: 'party', displayName: 'Maya' });
    expect(floats()).toEqual(['🎉Maya']);
    tick(REACTION_SHOW_MS - 1);
    fixture.detectChanges();
    expect(floats().length).toBe(1);
    tick(1);
    fixture.detectChanges();
    expect(floats()).toEqual([]);
  }));

  it('ignores reactions for another room, and junk', fakeAsync(() => {
    incoming({ roomCode: 'ZZZZ' });
    incoming({ emoji: 'nope' as ReactionId });
    socket.live!.fire('party:reaction', 'clap');
    socket.live!.fire('party:reaction', null);
    fixture.detectChanges();
    expect(floats()).toEqual([]);
    incoming({ roomCode: '7k4p' });
    expect(floats().length).toBe(1);
    tick(REACTION_SHOW_MS);
  }));

  it(`keeps at most ${MAX_FLOATING} on screen, dropping the oldest`, fakeAsync(() => {
    for (let i = 1; i <= MAX_FLOATING + 2; i++) incoming({ displayName: `P${i}` });
    expect(floats().length).toBe(MAX_FLOATING);
    expect(floats()[0]).toBe('👏P3');
    expect(floats()[MAX_FLOATING - 1]).toBe(`👏P${MAX_FLOATING + 2}`);
    tick(REACTION_SHOW_MS);
  }));

  it('lets a burst of 3 through, then drops taps until the bucket refills', fakeAsync(() => {
    for (let i = 0; i < 5; i++) tap('clap');
    expect(socket.live!.emit).toHaveBeenCalledTimes(3);
    expect(floats().length).toBe(3);
    tick(REACTION_SHOW_MS);
  }));

  it('sends and shows nothing while the socket is not connected (no late send after a reconnect)', fakeAsync(() => {
    socket.live!.connected = false;
    tap('wow');
    expect(socket.live!.emit).not.toHaveBeenCalled();
    expect(floats()).toEqual([]);
  }));

  it('listens on exactly one socket: follows a replaced one and lets go on destroy', fakeAsync(() => {
    const old = socket.live!;
    expect(old.listening('party:reaction')).toBe(1);
    socket.live = new FakeRaw();
    socket.connected.set(false);
    fixture.detectChanges();
    socket.connected.set(true);
    fixture.detectChanges();
    expect(old.listening('party:reaction')).toBe(0);
    expect(socket.live.listening('party:reaction')).toBe(1);
    incoming();
    expect(floats()).toEqual(['👏Maya']);
    tick(REACTION_SHOW_MS);
    fixture.destroy();
    expect(socket.live.listening('party:reaction')).toBe(0);
  }));

  it('disables the button while offline', () => {
    socket.connected.set(false);
    fixture.detectChanges();
    expect(trigger()!.disabled).toBeTrue();
  });

  it('disables the emoji in an open tray when the connection drops, and enables them again after', () => {
    openTray();
    expect(buttons().some((b) => b.disabled)).toBeFalse();
    socket.connected.set(false);
    fixture.detectChanges();
    expect(buttons().length).toBe(6);
    expect(buttons().every((b) => b.disabled && b.getAttribute('aria-disabled') === 'true')).toBeTrue();
    socket.connected.set(true);
    fixture.detectChanges();
    expect(buttons().every((b) => !b.disabled)).toBeTrue();
  });

  it('has no button for someone who quit, was kicked, or is not seated; incoming ones still show', fakeAsync(() => {
    socket.state.set(room([seat({ userId: 'maya' }), seat({ userId: 'me', quit: true })]));
    fixture.detectChanges();
    expect(trigger()).toBeNull();
    socket.state.set(room([seat({ userId: 'maya' })]));
    fixture.detectChanges();
    expect(trigger()).toBeNull();
    incoming();
    expect(floats().length).toBe(1);
    tick(REACTION_SHOW_MS);
  }));

  it('places each float through a style binding (CSP: no style attribute in the template)', fakeAsync(() => {
    incoming();
    incoming();
    const xs = Array.from(el.querySelectorAll<HTMLElement>('.rx-float')).map((f) => f.style.getPropertyValue('--x'));
    expect(xs.every((x) => /^\d+%$/.test(x))).toBeTrue();
    expect(xs[0]).not.toBe(xs[1]);
    tick(REACTION_SHOW_MS);
  }));
});

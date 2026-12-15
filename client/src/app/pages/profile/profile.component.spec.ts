import { TestBed } from '@angular/core/testing';
import { SignInService } from '../../core/sign-in.service';
import { quietSignIn } from '../../core/sign-in.testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { Profile, ProfileService } from '../../core/profile.service';
import { SocketService } from '../../core/socket.service';
import { ProfileComponent, gameResult, monthYear, percent, whenPlayed } from './profile.component';

function profile(over: Partial<Profile> = {}): Profile {
  return {
    userId: 'ava',
    displayName: 'Ava',
    avatar: { emoji: '🦊', color: 'coral', photoUrl: null },
    memberSince: Date.UTC(2026, 2, 3),
    you: false,
    stats: {
      games: 25,
      wins: 14,
      coWins: 2,
      winRate: 0.56,
      currentStreak: 2,
      bestStreak: 4,
      fastestWin: 17,
      bots: { easy: { games: 3, wins: 3 }, normal: { games: 0, wins: 0 }, hard: { games: 0, wins: 0 }, lethal: { games: 2, wins: 0 } },
    },
    badges: [
      { id: 'first-bingo', name: 'First BINGO', icon: '🎉', how: 'Win a game.', earnedAt: Date.UTC(2026, 2, 4) },
      { id: 'century', name: 'Century', icon: '💯', how: 'Play 100 games.', earnedAt: null },
    ],
    recent: [{ playedAt: new Date().toISOString(), won: true, coWin: false, quit: false, calls: 18, lines: 5, opponents: ['Ben'], winners: ['Ava'] }],
    versus: { wins: 11, losses: 14, games: 26 },
    seriesVersus: { wins: 1, losses: 2, series: 3 },
    rivals: [{ userId: 'ben', displayName: 'Ben', avatar: null, wins: 9, losses: 3, games: 12 }],
    ...over,
  };
}

describe('ProfileComponent', () => {
  /** Set by render(); the pure helper test never renders, so it has none. */
  let http: HttpTestingController | undefined;
  let params: BehaviorSubject<ReturnType<typeof convertToParamMap>>;

  function render(id = 'ava') {
    params = new BehaviorSubject(convertToParamMap({ userId: id }));
    TestBed.configureTestingModule({
      imports: [ProfileComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: params } },
        { provide: AuthService, useValue: { token: 't', user: { userId: 'me', displayName: 'Me' }, isGuest: false, logout: () => undefined } },
        { provide: SocketService, useValue: { disconnect: () => undefined } },
        { provide: SignInService, useValue: quietSignIn() },
      ],
    });
    const fixture = TestBed.createComponent(ProfileComponent);
    fixture.detectChanges();
    http = TestBed.inject(HttpTestingController);
    return fixture;
  }

  afterEach(() => {
    http?.verify();
    http = undefined;
  });

  it('loads a player and shows stats, badges (locked ones say how), rivals and the head-to-head', async () => {
    const fixture = render('ava');
    const req = http!.expectOne((r) => r.url.endsWith('/api/profile/ava'));
    expect(req.request.headers.get('Authorization')).toBe('Bearer t');
    req.flush(profile());
    await fixture.whenStable();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.js-profile-name')!.textContent).toContain('Ava');
    expect(el.querySelector('.pf__stats')!.textContent).toContain('56%');
    const badges = el.querySelectorAll('.js-badge');
    expect(badges.length).toBe(2);
    expect(badges[1].classList).toContain('is-locked');
    expect(badges[1].textContent).toContain('Play 100 games.');
    expect(el.querySelector('.js-badge-count')!.textContent).toContain('1 of 2');
    const vs = el.querySelector('.js-versus')!;
    expect(vs.classList).toContain('pf__vs--them');
    expect(vs.textContent).toContain('Ava leads · 26 games together');
    expect(el.querySelector('.js-series-versus')!.textContent).toContain('Series: Ava leads 2–1');
    expect(el.querySelector('.js-rival')!.getAttribute('href')).toBe('/profile/ben');
    expect(el.querySelector('.pf__bots')!.textContent).toContain('Easy');
    expect(el.querySelector('.pf__bots')!.textContent).not.toContain('Normal');
    expect(el.querySelector('.js-edit-avatar')).toBeNull();
  });

  it('offers the avatar editor and account settings on your own profile, and remembers your avatar', async () => {
    const fixture = render('me');
    http!.expectOne((r) => r.url.endsWith('/api/profile/me')).flush(profile({ userId: 'me', displayName: 'Me', you: true, versus: null }));
    await fixture.whenStable();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.js-edit-avatar')).not.toBeNull();
    expect(el.querySelector('.js-account')).not.toBeNull();
    expect(el.querySelector('.js-versus')).toBeNull();
    expect(el.querySelector('.js-series-versus')).toBeNull();
    expect(TestBed.inject(ProfileService).myAvatar()).toEqual({ emoji: '🦊', color: 'coral', photoUrl: null });
  });

  it('shows the fastest win on each board size', async () => {
    const fixture = render('ava');
    http!.expectOne((r) => r.url.endsWith('/api/profile/ava')).flush(profile({ stats: { ...profile().stats, fastestWin6: 25 } }));
    await fixture.whenStable();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.js-fastest-5')!.textContent).toContain('17');
    expect(el.querySelector('.js-fastest-5')!.textContent).toContain('Calls in fastest 5x5 BINGO');
    expect(el.querySelector('.js-fastest-6')!.textContent).toContain('25');
    expect(el.querySelector('.js-fastest-6')!.textContent).toContain('Calls in fastest 6x6 BINGO');
  });

  it('says there is no win yet on a size without one (an older server sends no 6x6 fastest win)', async () => {
    const fixture = render('ava');
    http!.expectOne((r) => r.url.endsWith('/api/profile/ava')).flush(profile({ stats: { ...profile().stats, fastestWin: null } }));
    await fixture.whenStable();
    fixture.detectChanges();
    const el2: HTMLElement = fixture.nativeElement;
    expect(el2.querySelector('.js-fastest-5')!.textContent).toContain('Fastest 5x5 BINGO: no win yet');
    expect(el2.querySelector('.js-fastest-6')!.textContent).toContain('—');
    expect(el2.querySelector('.js-fastest-6')!.textContent).toContain('Fastest 6x6 BINGO: no win yet');
  });

  it('marks a Blind mode game in recent games', async () => {
    const fixture = render('ava');
    const g = { playedAt: new Date().toISOString(), won: false, coWin: false, quit: false, calls: null, lines: 3, opponents: ['Ben'], winners: ['Ben'] };
    http!.expectOne((r) => r.url.endsWith('/api/profile/ava')).flush(profile({ recent: [{ ...g, blind: true }, g] }));
    await fixture.whenStable();
    fixture.detectChanges();
    const games = (fixture.nativeElement as HTMLElement).querySelectorAll('.pf__game');
    expect(games[0].querySelector('small')!.textContent).toBe('vs Ben · Blind');
    expect(games[1].querySelector('.js-game-blind')).toBeNull();
  });

  it('says so when the player is gone', async () => {
    const fixture = render('ghost');
    http!.expectOne((r) => r.url.endsWith('/api/profile/ghost')).flush({}, { status: 404, statusText: 'Not found' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.js-profile-error').textContent).toContain('isn’t here any more');
  });

  it('formats results, rates and dates', () => {
    const g = { playedAt: '', won: true, coWin: false, quit: false, calls: 16, lines: 5, opponents: [], winners: null };
    expect(gameResult(g)).toBe('Won in 16 calls');
    expect(gameResult({ ...g, coWin: true })).toBe('Shared the win · 16 calls');
    expect(gameResult({ ...g, won: false, lines: 3 })).toBe('3 of 5 lines');
    expect(gameResult({ ...g, won: false, quit: true })).toBe('Left early');
    expect(gameResult({ ...g, won: false, lines: null })).toBe('Lost');
    expect(percent(0.5)).toBe('50%');
    expect(percent(2)).toBe('100%');
    expect(monthYear(null)).toBeNull();
    expect(monthYear(0)).toBeNull();
    const now = Date.now();
    expect(whenPlayed(new Date(now).toISOString(), now)).toBe('Today');
    expect(whenPlayed(new Date(now - 86_400_000).toISOString(), now)).toBe('Yesterday');
    expect(whenPlayed('nope', now)).toBe('');
  });
});

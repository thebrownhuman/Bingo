import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ConfettiService } from '../../core/confetti.service';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { CallRecord, PublicPlayer } from '../../core/models';
import { fakeWindow } from '../../core/testing/fake-window';
import { ShareCardService } from '../../core/share-card.service';
import { I18nService } from '../../i18n/i18n.service';
import { ToastService } from '../../ui/toast.service';
import { GameOverComponent } from './game-over.component';

const p = (userId: string, displayName: string, linesCompleted: number, over: Partial<PublicPlayer> = {}): PublicPlayer => ({
  userId, displayName, role: 'player', ready: true, connected: true, away: false, linesCompleted, quit: false, ...over,
});
const players = [p('a', 'Ann', 5), p('b', 'Ben', 3), p('c', 'Cara', 2)];
const calls: CallRecord[] = Array.from({ length: 12 }, (_, i) => ({ number: i + 1, byUserId: 'a', auto: false, at: i }));
const mine = Array.from({ length: 25 }, (_, i) => i + 1);

describe('Share result on the result screen', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [GameOverComponent],
      providers: [
        provideRouter([]),
        { provide: BROWSER_WINDOW, useFactory: () => fakeWindow().win },
        { provide: ConfettiService, useValue: { canBurst: () => false, celebrate: () => () => undefined } },
      ],
    });
  });

  function render(inputs: Record<string, unknown>) {
    const fixture = TestBed.createComponent(GameOverComponent);
    fixture.componentRef.setInput('players', players);
    fixture.componentRef.setInput('calls', calls);
    fixture.componentRef.setInput('winnerUserIds', ['a']);
    fixture.componentRef.setInput('calledNumbers', calls.map((c) => c.number));
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, comp: fixture.componentInstance };
  }

  it('offers the button to a seated player with a board, and not to one without', () => {
    expect(render({ meId: 'b', yourLayout: mine }).el.querySelector('.js-share')?.textContent).toContain('Share result');
    expect(render({ meId: 'b', yourLayout: [] }).el.querySelector('.js-share')).toBeNull();
    expect(render({ meId: null, yourLayout: mine }).el.querySelector('.js-share')).toBeNull();
    expect(render({ meId: 'zed', yourLayout: mine }).el.querySelector('.js-share')).toBeNull();
  });

  it('keeps the button in the same place as the other buttons (no layout shift): it is there on the first render', () => {
    const { el } = render({ meId: 'b', yourLayout: mine });
    const acts = el.querySelector('.over__acts')!;
    expect([...acts.children].map((c) => c.tagName)).toContain('APP-SHARE-RESULT-BUTTON');
    expect(acts.querySelector('.js-share')).not.toBeNull();
  });

  it('hands the drawer the result and only my own board', () => {
    const { comp } = render({
      meId: 'b',
      yourLayout: mine,
      settings: { turnSeconds: 10, botSpeed: 'fast', speed: true, blind: true },
      linesToWin: 5,
    });
    const d = comp.shareData()!;
    expect(d.winnersLine).toBe('Winner: Ann');
    expect(d.placeLine).toBe('Your place: 2 of 3');
    expect(d.callsLine).toBe('12 calls');
    expect(d.modeLine).toBe('5x5 · Speed · Blind');
    expect(d.cells).toEqual(mine);
    expect(d.lineCells.length).toBeGreaterThan(0);
    const json = JSON.stringify(d);
    expect(json).not.toContain('Ben');
    expect(json).not.toContain('Cara');
  });

  it('says the winning team in a teams game, and the card follows the chosen language', () => {
    const teamPlayers = [p('a', 'Ann', 5, { team: 'red' }), p('b', 'Ben', 3, { team: 'blue' }), p('c', 'Cara', 5, { team: 'red' })];
    const { fixture, comp } = render({ meId: 'b', yourLayout: mine, teams: true, players: teamPlayers, winnerUserIds: ['a', 'c'] });
    expect(comp.shareData()!.winnersLine).toBe('Winner: Red team');
    expect(comp.shareData()!.modeLine).toBe('5x5 · Teams');
    TestBed.inject(I18nService).setLang('hi');
    fixture.detectChanges();
    expect(comp.shareData()!.title).toBe('Bingo Party');
    expect(comp.shareData()!.winnersLine).toMatch(/^विजेता: /);
  });

  it('draws the card from the result screen\'s data and tells the player it was saved', async () => {
    const cards = TestBed.inject(ShareCardService);
    const share = spyOn(cards, 'share').and.resolveTo('saved');
    const toast = spyOn(TestBed.inject(ToastService), 'show').and.callThrough();
    const { fixture, el } = render({ meId: 'b', yourLayout: mine });
    (el.querySelector('.js-share') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(share).toHaveBeenCalledOnceWith(fixture.componentInstance.shareData()!);
    expect(toast).toHaveBeenCalledWith('Result picture saved to your device.', { kind: 'success' });
  });

  it('says so when the share sheet took it, and stays quiet when the player closed the sheet', async () => {
    const share = spyOn(TestBed.inject(ShareCardService), 'share').and.resolveTo('shared');
    const toast = spyOn(TestBed.inject(ToastService), 'show').and.callThrough();
    const { fixture, el } = render({ meId: 'b', yourLayout: mine });
    const button = el.querySelector('.js-share') as HTMLButtonElement;
    button.click();
    await fixture.whenStable();
    expect(toast).toHaveBeenCalledWith('Result shared.', { kind: 'success' });
    toast.calls.reset();
    share.and.resolveTo('cancelled');
    button.click();
    await fixture.whenStable();
    expect(toast).not.toHaveBeenCalled();
  });

  it('tells the player when the picture could not be made', async () => {
    spyOn(TestBed.inject(ShareCardService), 'share').and.rejectWith(new Error('no canvas'));
    const toast = spyOn(TestBed.inject(ToastService), 'show').and.callThrough();
    const { fixture, el } = render({ meId: 'b', yourLayout: mine });
    (el.querySelector('.js-share') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(toast).toHaveBeenCalledWith('Could not make the picture. Try again.', { kind: 'error' });
    expect((el.querySelector('.js-share') as HTMLButtonElement).disabled).toBeFalse();
  });
});

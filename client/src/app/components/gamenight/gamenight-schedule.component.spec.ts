import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { GameNight, GameNightService, toLocalInput } from '../../core/gamenight';
import { GameNightScheduleComponent, suggestedStart } from './gamenight-schedule.component';

const NOW = Date.UTC(2026, 11, 18, 12, 0);

describe('GameNightScheduleComponent', () => {
  let create: jasmine.Spy;
  let edit: jasmine.Spy;
  let close: jasmine.Spy;

  function setup(data: { night?: GameNight } = {}) {
    create = jasmine.createSpy('create').and.resolveTo({ id: 'n1' });
    edit = jasmine.createSpy('edit').and.resolveTo({ id: 'n1' });
    close = jasmine.createSpy('close');
    TestBed.configureTestingModule({
      imports: [GameNightScheduleComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { close, config: {} } },
        {
          provide: GameNightService,
          useValue: { create, edit, contacts: () => Promise.resolve([{ id: 'a', displayName: 'Ann' }, { id: 'b', displayName: 'Bob' }]) },
        },
      ],
    });
    const fixture = TestBed.createComponent(GameNightScheduleComponent);
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
  });
  afterEach(() => jasmine.clock().uninstall());

  const click = (el: HTMLElement, sel: string, nth = 0) => (el.querySelectorAll(sel)[nth] as HTMLElement).click();

  it('suggests tomorrow evening', () => {
    const s = new Date(suggestedStart(NOW));
    expect(s.getHours()).toBe(20);
    expect(s.getTime()).toBeGreaterThan(NOW + 15 * 60_000);
  });

  it('asks for at least one invitee before sending anything', async () => {
    const fixture = setup();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    await fixture.componentInstance['save']();
    fixture.detectChanges();
    expect(create).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Invite at least one person.');
  });

  it('refuses a start that is too soon', async () => {
    const fixture = setup();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    click(el, '.js-gn-invitee');
    const input = el.querySelector('.js-gn-start') as HTMLInputElement;
    input.value = toLocalInput(NOW + 5 * 60_000);
    input.dispatchEvent(new Event('input'));
    await fixture.componentInstance['save']();
    fixture.detectChanges();
    expect(create).not.toHaveBeenCalled();
    expect(el.textContent).toContain('at least 15 minutes from now');
  });

  it('creates the night with the picked settings and invitees, then closes with it', async () => {
    const fixture = setup();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    click(el, '.js-gn-invitee', 1);
    click(el, '.js-gn-board', 1);
    click(el, '.js-gn-blind', 1);
    click(el, '.js-gn-series', 1);
    const title = el.querySelector('.js-gn-title') as HTMLInputElement;
    title.value = '  Friday  ';
    title.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.componentInstance['save']();
    const body = create.calls.mostRecent().args[0];
    expect(body.title).toBe('Friday');
    expect(body.invitees).toEqual(['b']);
    expect(body.settings).toEqual(jasmine.objectContaining({ boardSize: 6, blind: true, series: 'bo3', speed: false, teams: false }));
    expect(body.startsAt).toBeGreaterThan(NOW);
    expect(close).toHaveBeenCalledWith({ id: 'n1' });
  });

  it('shows the server\'s refusal and stays open', async () => {
    const fixture = setup();
    await fixture.whenStable();
    fixture.detectChanges();
    create.and.rejectWith(new Error('nope'));
    const el = fixture.nativeElement as HTMLElement;
    click(el, '.js-gn-invitee');
    await fixture.componentInstance['save']();
    fixture.detectChanges();
    expect(close).not.toHaveBeenCalled();
    expect(el.querySelector('.js-gn-error')).not.toBeNull();
  });

  it('on edit, sends only a start that moved and no invitee list', async () => {
    const night = {
      id: 'n1', title: 'Old', startsAt: NOW + 3 * 60 * 60_000, invitees: [{ userId: 'a', name: 'Ann', rsvp: 'yes' }],
      settings: { boardSize: 5, speed: false, blind: false, teams: false, series: 'off', turnSeconds: 30, botSpeed: 'normal', hints: 'off' },
    } as unknown as GameNight;
    const fixture = setup({ night });
    const el = fixture.nativeElement as HTMLElement;
    click(el, '.js-gn-teams', 1);
    await fixture.componentInstance['save']();
    const body = edit.calls.mostRecent().args[1];
    expect('startsAt' in body).toBeFalse();
    expect('invitees' in body).toBeFalse();
    expect(body.settings.teams).toBeTrue();
    expect(edit.calls.mostRecent().args[0]).toBe('n1');
  });
});

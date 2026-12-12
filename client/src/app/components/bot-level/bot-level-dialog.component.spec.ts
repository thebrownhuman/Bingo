import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { BotLevelDialogComponent } from './bot-level-dialog.component';

describe('BotLevelDialogComponent', () => {
  let ref: jasmine.SpyObj<DialogRef<unknown>>;

  function render() {
    ref = jasmine.createSpyObj<DialogRef<unknown>>('DialogRef', ['close'], { config: {} });
    TestBed.configureTestingModule({
      imports: [BotLevelDialogComponent],
      providers: [
        { provide: DialogRef, useValue: ref },
        { provide: DIALOG_DATA, useValue: { heading: 'Practice vs bot', body: 'A room of your own.', confirmLabel: 'Start practice' } },
      ],
    });
    const fixture = TestBed.createComponent(BotLevelDialogComponent);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('offers the four levels with honest descriptions, Easy picked first', () => {
    const { el } = render();
    const labels = Array.from(el.querySelectorAll('.level')).map((l) => `${l.querySelector('b')!.textContent}: ${l.querySelector('small')!.textContent}`);
    expect(labels).toEqual([
      'Easy: Calls numbers at random. Relaxed, good for learning.',
      'Normal: Calls the numbers that help its own board most.',
      'Hard: Normal, plus an edge against predictable boards.',
      'Lethal: The strongest bot. No peeking, just very hard to beat.',
    ]);
    expect(el.querySelector<HTMLInputElement>('input[value="easy"]')!.checked).toBeTrue();
    expect(el.querySelector('.dialog__title')!.textContent).toBe('Practice vs bot');
    expect(el.querySelector('.js-confirm')!.textContent!.trim()).toBe('Start practice');
  });

  it('closes with the level picked, or with nothing on cancel', () => {
    const { fixture, el } = render();
    el.querySelector<HTMLInputElement>('input[value="hard"]')!.click();
    fixture.detectChanges();
    expect(el.querySelector('.level.is-on')!.textContent).toContain('Hard');
    el.querySelector<HTMLButtonElement>('.js-confirm')!.click();
    expect(ref.close).toHaveBeenCalledWith('hard');
    el.querySelector<HTMLButtonElement>('.js-cancel')!.click();
    expect(ref.close).toHaveBeenCalledWith();
  });

  it('can pick Lethal', () => {
    const { fixture, el } = render();
    el.querySelector<HTMLInputElement>('input[value="lethal"]')!.click();
    fixture.detectChanges();
    expect(el.querySelector('.level.is-on')!.textContent).toContain('Lethal');
    el.querySelector<HTMLButtonElement>('.js-confirm')!.click();
    expect(ref.close).toHaveBeenCalledWith('lethal');
  });
});

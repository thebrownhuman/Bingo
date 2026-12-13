import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { HowToPlayComponent, HowToPlayData } from './how-to-play.component';

describe('HowToPlayComponent', () => {
  function render(data: HowToPlayData | null) {
    TestBed.configureTestingModule({
      imports: [HowToPlayComponent],
      providers: [
        { provide: DialogRef, useValue: jasmine.createSpyObj<DialogRef<unknown>>('DialogRef', ['close'], { config: {} }) },
        { provide: DIALOG_DATA, useValue: data },
      ],
    });
    const fixture = TestBed.createComponent(HowToPlayComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it("opened from a room, shows that room's rules first", () => {
    const el = render({ rules: '15 s turns · Fast bots' });
    expect(el.querySelector('.js-room-rules')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('This room · 15 s turns · Fast bots');
    expect(el.querySelectorAll('.steps li').length).toBe(6);
  });

  it('opened from the lobby, shows only the general rules', () => {
    const el = render(null);
    expect(el.querySelector('.js-room-rules')).toBeNull();
    expect(el.querySelectorAll('.steps li').length).toBe(6);
  });
});

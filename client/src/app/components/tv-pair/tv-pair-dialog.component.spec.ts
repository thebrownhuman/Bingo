import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TvHostService } from './tv-host.service';
import { TvPairDialogComponent } from './tv-pair-dialog.component';

describe('TvPairDialogComponent', () => {
  let fixture: ComponentFixture<TvPairDialogComponent>;
  let el: HTMLElement;
  let close: jasmine.Spy;
  const screens = signal(0);
  let host: { screens: jasmine.Spy; refresh: jasmine.Spy; pair: jasmine.Spy; unpair: jasmine.Spy };

  beforeEach(async () => {
    screens.set(0);
    close = jasmine.createSpy('close');
    host = {
      screens: jasmine.createSpy('screens').and.callFake(() => screens()),
      refresh: jasmine.createSpy('refresh').and.resolveTo(),
      pair: jasmine.createSpy('pair').and.resolveTo({ ok: true, screens: 1 }),
      unpair: jasmine.createSpy('unpair').and.resolveTo({ ok: true, screens: 0 }),
    };
    await TestBed.configureTestingModule({
      imports: [TvPairDialogComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: { roomCode: '7K4P' } },
        { provide: DialogRef, useValue: { close, config: {} } },
        { provide: TvHostService, useValue: host },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(TvPairDialogComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
  });

  async function type(value: string): Promise<void> {
    const input = el.querySelector<HTMLInputElement>('.js-tv-code-input')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.js-tv-pair')!.click();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  }

  it('asks how many TVs show the room', () => {
    expect(host.refresh).toHaveBeenCalledWith('7K4P');
    expect(el.querySelector('.js-tv-stop')).toBeNull();
  });

  it('refuses a code that cannot be one, without asking the server', async () => {
    await type('7K4P');
    expect(host.pair).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Type the 8 letters and numbers');
  });

  it('pairs a typed code and closes', async () => {
    await type('abcd-2345');
    expect(host.pair).toHaveBeenCalledWith('7K4P', 'ABCD2345');
    expect(close).toHaveBeenCalled();
  });

  it("shows the server's refusal", async () => {
    host.pair.and.resolveTo({ ok: false, error: "That TV code didn't work." });
    await type('ABCD2345');
    expect(close).not.toHaveBeenCalled();
    expect(el.textContent).toContain("That TV code didn't work.");
  });

  it('stops showing on every TV', async () => {
    screens.set(2);
    fixture.detectChanges();
    expect(el.querySelector('.js-tv-on')!.textContent).toContain('Showing on 2 TVs');
    el.querySelector<HTMLButtonElement>('.js-tv-stop')!.click();
    await new Promise((r) => setTimeout(r));
    expect(host.unpair).toHaveBeenCalledWith('7K4P');
    expect(close).toHaveBeenCalled();
  });
});

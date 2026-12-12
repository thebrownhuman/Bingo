import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppDialog } from '../../ui/app-dialog.service';
import { InviteDialogComponent, RoomInviteComponent } from './room-invite.component';

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('InviteDialogComponent (Show QR)', () => {
  it('draws a QR of the join link with the big room code under it', async () => {
    await TestBed.configureTestingModule({
      imports: [InviteDialogComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: '7K4P' },
        { provide: DialogRef, useValue: { close: jasmine.createSpy('close'), config: {} } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(InviteDialogComponent);
    const el: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    await until(() => {
      fixture.detectChanges();
      return !!el.querySelector('.js-qr svg path');
    });

    const expected = new URL('join/7K4P', TestBed.inject(DOCUMENT).baseURI).href;
    const qr = el.querySelector<HTMLElement>('.js-qr')!;
    expect(qr.dataset['qrText']).toBe(expected);
    expect(qr.classList).toContain('qr--lg');
    expect(qr.querySelector('svg')!.getAttribute('aria-label')).toContain('7K4P');
    expect(qr.querySelector('path')!.getAttribute('d')!.length).toBeGreaterThan(100);
    // Four-module quiet zone on every side.
    expect(qr.querySelector('svg')!.getAttribute('viewBox')).toMatch(/^-4 -4 \d+ \d+$/);

    const code = el.querySelector('.js-invite-dialog .code--lg')!;
    expect(code.getAttribute('aria-label')).toBe('Room code 7 K 4 P');
    expect(code.textContent!.replace(/\s+/g, '')).toBe('7K4P');
    expect(el.querySelector('.dialog__title')!.textContent).toContain('Invite to 7K4P');
  });
});

describe('RoomInviteComponent', () => {
  it('opens the Show QR dialog for its room', async () => {
    const open = jasmine.createSpy('open');
    await TestBed.configureTestingModule({
      imports: [RoomInviteComponent],
      providers: [{ provide: AppDialog, useValue: { open } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(RoomInviteComponent);
    fixture.componentRef.setInput('code', 'ABCD');
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.js-show-qr')!;
    expect(button.textContent).toContain('Show QR');
    button.click();
    expect(open).toHaveBeenCalledWith(InviteDialogComponent, { data: 'ABCD' });
  });
});

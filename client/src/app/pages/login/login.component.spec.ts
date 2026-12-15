import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SignInService } from '../../core/sign-in.service';
import { quietSignIn } from '../../core/sign-in.testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { of } from 'rxjs';
import { QrScannerDialogComponent } from '../../components/qr-scanner/qr-scanner-dialog.component';
import { AppDialog } from '../../ui/app-dialog.service';
import { LoginComponent } from './login.component';

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('LoginComponent: Play as guest', () => {
  let router: Router;
  let navigate: jasmine.Spy;
  let fixture: ComponentFixture<LoginComponent>;
  let el: HTMLElement;

  async function setup(query: Record<string, string> = {}): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { login: jasmine.createSpy('login') } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
        { provide: SignInService, useValue: quietSignIn() },
      ],
    }).compileComponents();
    router = TestBed.inject(Router);
    navigate = spyOn(router, 'navigate').and.resolveTo(true);
    fixture = TestBed.createComponent(LoginComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const codeInput = () => el.querySelector<HTMLInputElement>('input[name="roomCode"]');
  const error = () => text('.field__error');

  async function openGuestStep(): Promise<void> {
    el.querySelector<HTMLButtonElement>('.js-play-guest')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function typeCode(value: string): void {
    codeInput()!.value = value;
    codeInput()!.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  async function next(): Promise<void> {
    el.querySelector<HTMLButtonElement>('.js-code-next')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('offers a secondary "Play as guest" button under the sign-in form', async () => {
    await setup();
    const button = el.querySelector<HTMLButtonElement>('.js-play-guest')!;
    expect(button.textContent?.trim()).toBe('Play as guest');
    expect(button.type).toBe('button');
    expect(button.classList).not.toContain('btn--primary');
    expect(el.textContent).toContain('Have a room code from a friend? Guests play in that room only; nothing is saved.');
    expect(codeInput()).toBeNull();
  });

  it('opens the room-code step in place of the sign-in form, focused on the code', async () => {
    await setup();
    await openGuestStep();
    expect(text('#guest-code-h')).toBe('Play as guest');
    expect(el.querySelector('#signin-h')).toBeNull();
    expect(document.activeElement).toBe(codeInput());
    expect(codeInput()!.getAttribute('autocapitalize')).toBe('characters');
    expect(codeInput()!.hasAttribute('maxlength')).toBe(false); // a pasted link must not be cut short
  });

  it('upper-cases what is typed and keeps 4 characters', async () => {
    await setup();
    await openGuestStep();
    typeCode('7k4');
    expect(codeInput()!.value).toBe('7K4');
    expect(error()).toBe('');
    typeCode('7k4px');
    expect(codeInput()!.value).toBe('7K4P');
  });

  it('turns a pasted invite link into its code', async () => {
    await setup();
    await openGuestStep();
    typeCode('https://bingo.example.com/bingo/join/mn7q');
    expect(codeInput()!.value).toBe('MN7Q');
    await next();
    expect(navigate).toHaveBeenCalledWith(['/join', 'MN7Q']);
  });

  it('flags characters room codes never use as soon as they are typed', async () => {
    await setup();
    await openGuestStep();
    typeCode('7K0');
    expect(error()).toContain('no O, 0, I or 1');
    expect(codeInput()!.getAttribute('aria-invalid')).toBe('true');
    await next();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('asks for the whole code before moving on', async () => {
    await setup();
    await openGuestStep();
    await next();
    expect(error()).toBe('Enter the 4-character room code.');
    typeCode('7K');
    await next();
    expect(error()).toBe('Room codes have 4 characters.');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('goes on to the invite screen for that code, which asks for a name', async () => {
    await setup();
    await openGuestStep();
    typeCode('7k4p');
    await next();
    expect(navigate).toHaveBeenCalledOnceWith(['/join', '7K4P']);
  });

  it('goes back to the sign-in form', async () => {
    await setup();
    await openGuestStep();
    el.querySelector<HTMLButtonElement>('.js-code-back')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(el.querySelector('#signin-h')).not.toBeNull();
    expect(codeInput()).toBeNull();
    expect(document.activeElement).toBe(el.querySelector('.js-play-guest'));
  });

  it('opens straight on the code step, filled in, from the invite screen\'s "different code" link', async () => {
    await setup({ guest: '1', code: 'zz9q' });
    expect(text('#guest-code-h')).toBe('Play as guest');
    expect(codeInput()!.value).toBe('ZZ9Q');
  });

  it('Scan to join opens the scanner; "type instead" opens the room-code step', async () => {
    const open = jasmine.createSpy('open').and.returnValue({ closed: of('type') });
    TestBed.overrideProvider(AppDialog, { useValue: { open } });
    await setup();
    el.querySelector<HTMLButtonElement>('.js-scan')!.click();
    await until(() => {
      fixture.detectChanges();
      return !!codeInput();
    });
    expect(open.calls.mostRecent().args[0]).toBe(QrScannerDialogComponent);
    expect(text('#guest-code-h')).toBe('Play as guest');
    // The code step offers scanning too.
    expect(el.querySelector('.js-guest-step .js-scan')).not.toBeNull();
  });
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MySignInMethods, SignInService } from '../../core/sign-in.service';
import { AppDialog } from '../../ui/app-dialog.service';
import { SignInMethodsComponent, guessDeviceName } from './sign-in-methods.component';

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const KEY = { id: 'k1', name: 'Pixel', createdAt: Date.UTC(2026, 11, 1), lastUsedAt: null, backedUp: true };

describe('SignInMethodsComponent', () => {
  let fixture: ComponentFixture<SignInMethodsComponent>;
  let el: HTMLElement;
  let signIn: jasmine.SpyObj<SignInService> & { passkeysSupported: boolean };
  let confirm: jasmine.Spy;

  async function setup(mine: Partial<MySignInMethods> = {}, back: { ticket: string } | { error: string } | null = null): Promise<void> {
    signIn = jasmine.createSpyObj<SignInService>('SignInService', [
      'mine',
      'takeGoogleReturn',
      'addPasskey',
      'removePasskey',
      'startGoogleLink',
      'completeGoogleLink',
      'unlinkGoogle',
    ]) as typeof signIn;
    signIn.passkeysSupported = true;
    signIn.mine.and.resolveTo({ passkeysAvailable: true, googleAvailable: false, passkeys: [], google: null, ...mine });
    signIn.takeGoogleReturn.and.returnValue(back);
    signIn.completeGoogleLink.and.resolveTo({ email: 'ava@example.com', linkedAt: 1 });
    confirm = jasmine.createSpy('confirm').and.resolveTo(true);
    await TestBed.configureTestingModule({
      imports: [SignInMethodsComponent],
      providers: [
        { provide: SignInService, useValue: signIn },
        { provide: AppDialog, useValue: { confirm } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SignInMethodsComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await fixture.whenStable();
      await new Promise((r) => setTimeout(r));
      fixture.detectChanges();
    }
  }

  const rows = () => Array.from(el.querySelectorAll('.js-passkey-name')).map((n) => n.textContent?.trim());
  const error = () => el.querySelector('.js-signin-error')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('lists your passkeys, with no keys or secrets on show', async () => {
    await setup({ passkeys: [KEY, { ...KEY, id: 'k2', name: 'Laptop', lastUsedAt: Date.UTC(2026, 11, 10) }] });
    expect(rows()).toEqual(['Pixel', 'Laptop']);
    expect(el.querySelector('.js-passkey-remove')!.getAttribute('aria-label')).toBe('Remove passkey Pixel');
  });

  it('adds a passkey under the name typed', async () => {
    await setup();
    expect(el.querySelector('.js-no-passkeys')).not.toBeNull();
    signIn.addPasskey.and.resolveTo({ ...KEY, name: 'Work laptop' });
    const input = el.querySelector<HTMLInputElement>('.js-passkey-name-input')!;
    input.value = '  Work laptop ';
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('.js-passkey-add')!.click();
    await until(() => signIn.addPasskey.calls.count() > 0);
    await settle();
    expect(signIn.addPasskey).toHaveBeenCalledWith('Work laptop');
    expect(rows()).toEqual(['Work laptop']);
  });

  it('says so when the device already has a passkey, and nothing when the prompt is cancelled', async () => {
    await setup();
    signIn.addPasskey.and.rejectWith(Object.assign(new Error('x'), { name: 'InvalidStateError' }));
    el.querySelector<HTMLButtonElement>('.js-passkey-add')!.click();
    await settle();
    expect(error()).toBe('This device already has a passkey for your account.');
    signIn.addPasskey.and.rejectWith(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
    el.querySelector<HTMLButtonElement>('.js-passkey-add')!.click();
    await settle();
    expect(error()).toBe('');
  });

  it('removes a passkey after asking, and shows the server’s refusal of the last way in', async () => {
    await setup({ passkeys: [KEY] });
    signIn.removePasskey.and.rejectWith({ status: 409, error: { error: { code: 'last_method', message: 'That’s your last way to sign in.' } } });
    el.querySelector<HTMLButtonElement>('.js-passkey-remove')!.click();
    await settle();
    expect(confirm).toHaveBeenCalledWith(jasmine.objectContaining({ destructive: true }));
    expect(error()).toBe('That’s your last way to sign in.');
    expect(rows()).toEqual(['Pixel']);
    signIn.removePasskey.and.resolveTo();
    el.querySelector<HTMLButtonElement>('.js-passkey-remove')!.click();
    await settle();
    expect(signIn.removePasskey).toHaveBeenCalledWith('k1');
    expect(rows()).toEqual([]);
  });

  it('keeps the passkey when the removal is not confirmed', async () => {
    await setup({ passkeys: [KEY] });
    confirm.and.resolveTo(false);
    el.querySelector<HTMLButtonElement>('.js-passkey-remove')!.click();
    await settle();
    expect(signIn.removePasskey).not.toHaveBeenCalled();
  });

  it('hides Google unless the server has it on, and offers to link it', async () => {
    await setup();
    expect(el.querySelector('.js-google-link')).toBeNull();
    TestBed.resetTestingModule();
    await setup({ googleAvailable: true });
    signIn.startGoogleLink.and.resolveTo();
    el.querySelector<HTMLButtonElement>('.js-google-link')!.click();
    await settle();
    expect(signIn.startGoogleLink).toHaveBeenCalled();
  });

  it('finishes a link on the way back from Google', async () => {
    await setup({ googleAvailable: true }, { ticket: 'tk' });
    expect(signIn.completeGoogleLink).toHaveBeenCalledWith('tk');
    expect(el.querySelector('.js-google-email')?.textContent?.trim()).toBe('ava@example.com');
  });

  it('shows what went wrong at Google', async () => {
    await setup({ googleAvailable: true }, { error: 'unverified_email' });
    expect(error()).toBe("Your Google account's email isn't verified, so it can't be linked.");
  });

  it('unlinks Google after asking', async () => {
    await setup({ googleAvailable: true, google: { email: 'ava@example.com', linkedAt: 1 } });
    signIn.unlinkGoogle.and.resolveTo();
    el.querySelector<HTMLButtonElement>('.js-google-unlink')!.click();
    await settle();
    expect(signIn.unlinkGoogle).toHaveBeenCalled();
    expect(el.querySelector('.js-google-link')).not.toBeNull();
  });

  it('guesses a device name for a new passkey', () => {
    expect(guessDeviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iPhone');
    expect(guessDeviceName('Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe('Android phone');
    expect(guessDeviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows PC');
    expect(guessDeviceName('curl/8')).toBe('This device');
  });
});

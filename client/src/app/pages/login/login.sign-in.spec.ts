import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { SignInService } from '../../core/sign-in.service';
import { LoginComponent } from './login.component';

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

type Back = { ticket: string } | { error: string } | null;

describe('LoginComponent: passkey and Google', () => {
  let fixture: ComponentFixture<LoginComponent>;
  let el: HTMLElement;
  let navigateByUrl: jasmine.Spy;
  let signIn: jasmine.SpyObj<SignInService> & { passkeysSupported: boolean };

  async function setup(
    opts: { supported?: boolean; passkeys?: boolean; google?: boolean; back?: Back; complete?: Promise<string | null>; query?: Record<string, string> } = {}
  ): Promise<void> {
    signIn = jasmine.createSpyObj<SignInService>('SignInService', [
      'methods',
      'autofillSupported',
      'takeGoogleReturn',
      'cancelPasskey',
      'signInWithPasskey',
      'startGoogleSignIn',
      'completeGoogleSignIn',
    ]) as typeof signIn;
    signIn.passkeysSupported = opts.supported ?? true;
    signIn.methods.and.resolveTo({ passkeys: opts.passkeys ?? true, google: opts.google ?? false });
    signIn.autofillSupported.and.resolveTo(false);
    signIn.takeGoogleReturn.and.returnValue(opts.back ?? null);
    signIn.cancelPasskey.and.resolveTo();
    opts.complete?.catch(() => undefined);
    signIn.completeGoogleSignIn.and.returnValue(opts.complete ?? Promise.resolve(null));
    await TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { login: jasmine.createSpy('login') } },
        { provide: SignInService, useValue: signIn },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(opts.query ?? {}) } } },
      ],
    }).compileComponents();
    navigateByUrl = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    fixture = TestBed.createComponent(LoginComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const passkeyButton = () => el.querySelector<HTMLButtonElement>('.js-passkey');
  const googleButton = () => el.querySelector<HTMLButtonElement>('.js-google');
  const error = () => el.querySelector('.notice--error')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('lets the browser offer passkeys in the username suggestions', async () => {
    await setup();
    expect(el.querySelector('input[name="username"]')!.getAttribute('autocomplete')).toBe('username webauthn');
  });

  it('shows the passkey button where the browser can do passkeys, and Google only when the server has it on', async () => {
    await setup();
    expect(passkeyButton()?.getAttribute('aria-label')).toBe('Sign in with a passkey');
    expect(googleButton()).toBeNull();
    TestBed.resetTestingModule();
    await setup({ google: true });
    expect(googleButton()?.getAttribute('aria-label')).toBe('Sign in with Google');
  });

  it('hides the passkey button when the browser or the server has no passkeys', async () => {
    await setup({ supported: false });
    expect(passkeyButton()).toBeNull();
    TestBed.resetTestingModule();
    await setup({ passkeys: false });
    expect(passkeyButton()).toBeNull();
  });

  it('signs in with a passkey and goes on to the lobby, or to the pending redirect', async () => {
    await setup({ query: { redirect: '/join/AB12' } });
    signIn.signInWithPasskey.and.resolveTo();
    passkeyButton()!.click();
    await until(() => navigateByUrl.calls.count() > 0);
    expect(signIn.signInWithPasskey).toHaveBeenCalledWith(false);
    expect(navigateByUrl).toHaveBeenCalledWith('/join/AB12');
  });

  it('says nothing when the player cancels the passkey prompt', async () => {
    await setup();
    signIn.signInWithPasskey.and.rejectWith(Object.assign(new Error('cancel'), { name: 'NotAllowedError' }));
    passkeyButton()!.click();
    await until(() => !passkeyButton()!.hasAttribute('aria-busy'));
    fixture.detectChanges();
    expect(error()).toBe('');
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('shows the server’s refusal of a passkey', async () => {
    await setup();
    signIn.signInWithPasskey.and.rejectWith({ status: 401, error: { error: { code: 'unknown_passkey', message: 'That passkey isn’t set up here.' } } });
    passkeyButton()!.click();
    await until(() => {
      fixture.detectChanges();
      return error() !== '';
    });
    expect(error()).toBe('That passkey isn’t set up here.');
  });

  it('goes to Google with "remember me" and the pending redirect', async () => {
    await setup({ google: true, query: { redirect: '/join/AB12' } });
    signIn.startGoogleSignIn.and.resolveTo();
    googleButton()!.click();
    await until(() => signIn.startGoogleSignIn.calls.count() > 0);
    expect(signIn.startGoogleSignIn).toHaveBeenCalledWith(false, '/join/AB12');
  });

  it('finishes a Google sign-in from the fragment and goes where the player was going', async () => {
    await setup({ back: { ticket: 'tk' }, complete: Promise.resolve('/join/AB12') });
    await until(() => navigateByUrl.calls.count() > 0);
    expect(signIn.completeGoogleSignIn).toHaveBeenCalledWith('tk');
    expect(navigateByUrl).toHaveBeenCalledWith('/join/AB12');
  });

  it('never follows an unsafe redirect kept for a Google sign-in', async () => {
    await setup({ back: { ticket: 'tk' }, complete: Promise.resolve('https://evil.example/') });
    await until(() => navigateByUrl.calls.count() > 0);
    expect(navigateByUrl).toHaveBeenCalledWith('/lobby');
  });

  it('shows the friendly message for a Google account no one linked', async () => {
    const message = 'No account is linked to this Google account. Sign in with your password, then link Google from your profile.';
    await setup({ back: { ticket: 'tk' }, complete: Promise.reject({ status: 401, error: { error: { code: 'google_not_linked', message } } }) });
    await until(() => {
      fixture.detectChanges();
      return error() !== '';
    });
    expect(error()).toBe(message);
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('explains an error Google sent back, without trying to complete', async () => {
    await setup({ back: { error: 'cancelled' } });
    fixture.detectChanges();
    expect(error()).toBe('Google sign-in was cancelled.');
    expect(signIn.completeGoogleSignIn).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    await setup({ back: { error: '<b>made-up</b>' } });
    fixture.detectChanges();
    expect(error()).toBe("Couldn't sign in with Google. Try again, or sign in with your password.");
  });

  it('cancels a pending passkey request when the page goes away', async () => {
    await setup();
    fixture.destroy();
    expect(signIn.cancelPasskey).toHaveBeenCalled();
  });
});

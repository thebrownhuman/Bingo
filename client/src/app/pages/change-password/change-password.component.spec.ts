import { HttpErrorResponse } from '@angular/common/http';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { ToastService } from '../../ui/toast.service';
import { ChangePasswordComponent } from './change-password.component';

@Component({ template: '' })
class BlankComponent {}

describe('ChangePasswordComponent', () => {
  let auth: { user: unknown; changePassword: jasmine.Spy; logout: jasmine.Spy };
  let socket: { disconnect: jasmine.Spy };
  let toasts: jasmine.SpyObj<ToastService>;
  let router: Router;
  let fixture: ComponentFixture<ChangePasswordComponent>;
  let el: HTMLElement;

  async function setup(redirect?: string): Promise<void> {
    auth = {
      user: { userId: 'u1', username: 'priya', displayName: 'Priya', role: 'player', mustChangePassword: true },
      changePassword: jasmine.createSpy('changePassword').and.resolveTo('new-token'),
      logout: jasmine.createSpy('logout'),
    };
    socket = { disconnect: jasmine.createSpy('disconnect') };
    toasts = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error']);
    await TestBed.configureTestingModule({
      imports: [ChangePasswordComponent],
      providers: [
        provideRouter([
          { path: 'lobby', component: BlankComponent },
          { path: 'login', component: BlankComponent },
        ]),
        { provide: AuthService, useValue: auth },
        { provide: SocketService, useValue: socket },
        { provide: ToastService, useValue: toasts },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(redirect ? { redirect } : {}) } } },
      ],
    }).compileComponents();
    router = TestBed.inject(Router);
    spyOn(router, 'navigateByUrl').and.resolveTo(true);
    spyOn(router, 'navigate').and.resolveTo(true);
    fixture = TestBed.createComponent(ChangePasswordComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const input = (name: string) => el.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const text = () => el.textContent?.replace(/\s+/g, ' ') ?? '';
  const fieldErrors = () => Array.from(el.querySelectorAll('.field__error')).map((e) => e.textContent?.trim());

  async function fill(values: { current?: string; next?: string; confirm?: string }): Promise<void> {
    for (const [name, value] of Object.entries(values)) {
      input(name).value = value!;
      input(name).dispatchEvent(new Event('input'));
    }
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function submit(): Promise<void> {
    el.querySelector<HTMLButtonElement>('.js-save')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('explains why, names the account and shows the password rules', async () => {
    await setup();
    expect(el.querySelector('.js-why')?.textContent).toContain('Choose your own to keep playing');
    expect(text()).toContain('Signed in as Priya (priya)');
    expect(el.querySelector('h1')?.textContent).toContain('Choose a new password');
    expect(el.querySelectorAll('.rules li').length).toBe(2);
    expect(input('username').value).toBe('priya');
    expect(el.querySelector('.js-signout')).not.toBeNull();
  });

  it('checks the form before calling the server', async () => {
    await setup();
    await submit();
    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(el.querySelector('.js-error')?.textContent).toContain('Enter your current password.');
    expect(fieldErrors()).toEqual(['Enter your current password.', 'Enter a new password.']);

    await fill({ current: 'given-password-1', next: 'short' });
    await submit();
    expect(fieldErrors()).toEqual(['Password must be at least 10 characters.']);

    await fill({ next: 'given-password-1', confirm: 'given-password-1' });
    await submit();
    expect(fieldErrors()).toEqual(['Choose a password that is different from your current one.']);

    await fill({ next: 'my-own-password-1', confirm: 'my-own-password-2' });
    await submit();
    expect(fieldErrors()).toEqual(['New passwords do not match.']);
    expect(auth.changePassword).not.toHaveBeenCalled();
  });

  it('changes the password and goes to the lobby', async () => {
    await setup();
    await fill({ current: 'given-password-1', next: 'my-own-password-1', confirm: 'my-own-password-1' });
    await submit();
    // No socket is open on this screen, so no socketId is sent.
    expect(auth.changePassword).toHaveBeenCalledOnceWith('given-password-1', 'my-own-password-1');
    expect(toasts.success).toHaveBeenCalledWith('Password changed', jasmine.any(Object));
    expect(router.navigateByUrl).toHaveBeenCalledWith('/lobby');
    expect(el.querySelector('.js-error')).toBeNull();
  });

  it('goes on to a pending invite link instead, if there is one', async () => {
    await setup('/join/7K4P');
    await fill({ current: 'given-password-1', next: 'my-own-password-1', confirm: 'my-own-password-1' });
    await submit();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/join/7K4P');
  });

  it('shows a wrong current password on that field and stays put', async () => {
    await setup();
    auth.changePassword.and.rejectWith(
      new HttpErrorResponse({ status: 401, error: { error: { message: 'Current password is incorrect.' } } }),
    );
    await fill({ current: 'not-it-at-all', next: 'my-own-password-1', confirm: 'my-own-password-1' });
    await submit();
    expect(el.querySelector('.js-error')?.textContent).toContain('Current password is incorrect.');
    expect(fieldErrors()).toEqual(['Current password is incorrect.']);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    expect(el.querySelector('.js-save')?.getAttribute('aria-busy')).toBeNull();
  });

  it('shows a rate limit only at the top', async () => {
    await setup();
    auth.changePassword.and.rejectWith(
      new HttpErrorResponse({ status: 429, error: { error: { message: 'Too many attempts, try again in 15 minutes.' } } }),
    );
    await fill({ current: 'given-password-1', next: 'my-own-password-1', confirm: 'my-own-password-1' });
    await submit();
    expect(el.querySelector('.js-error')?.textContent).toContain('Too many attempts');
    expect(fieldErrors()).toEqual([]);
  });

  it('can sign out instead', async () => {
    await setup();
    el.querySelector<HTMLButtonElement>('.js-signout')!.click();
    expect(socket.disconnect).toHaveBeenCalled();
    expect(auth.logout).toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/login']);
  });
});

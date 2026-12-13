import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { FlashService } from '../../core/flash.service';
import { GUEST_HOST_CLOSED_MESSAGE } from '../../core/party-closed';
import { GuestJoinComponent } from './guest-join.component';

describe('GuestJoinComponent', () => {
  let auth: { joinAsGuest: jasmine.Spy };
  let router: Router;
  let fixture: ComponentFixture<GuestJoinComponent>;
  let el: HTMLElement;

  async function setup(flash?: string): Promise<void> {
    auth = { joinAsGuest: jasmine.createSpy('joinAsGuest').and.resolveTo(undefined) };
    await TestBed.configureTestingModule({
      imports: [GuestJoinComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: auth },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ code: '7k4p' }) } } },
      ],
    }).compileComponents();
    if (flash) TestBed.inject(FlashService).set(flash);
    router = TestBed.inject(Router);
    spyOn(router, 'navigate').and.resolveTo(true);
    fixture = TestBed.createComponent(GuestJoinComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const nameInput = () => el.querySelector<HTMLInputElement>('input[name="displayName"]')!;
  const text = (sel: string) => el.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  async function submitName(name: string): Promise<void> {
    nameInput().value = name;
    nameInput().dispatchEvent(new Event('input'));
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('.js-guest')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('shows the room code, a guest name field and a sign-in link that comes back here', async () => {
    await setup();
    expect(text('.js-code')).toBe('7K4P');
    expect(nameInput().getAttribute('maxlength')).toBe('20');
    expect(el.querySelector('label')?.textContent).toContain('Your name');
    const signIn = el.querySelector<HTMLAnchorElement>('.js-signin')!;
    expect(signIn.getAttribute('href')).toBe('/login?redirect=%2Fjoin%2F7K4P');
  });

  it('opens sign-in in the app on a plain click', async () => {
    await setup();
    const navigate = spyOn(router, 'navigateByUrl').and.resolveTo(true);
    el.querySelector<HTMLAnchorElement>('.js-signin')!.click();
    expect(router.serializeUrl(navigate.calls.mostRecent().args[0] as never)).toBe('/login?redirect=%2Fjoin%2F7K4P');
  });

  it('joins as a guest with a tidied name and goes to the room', async () => {
    await setup();
    await submitName('  Mary   Ann ');
    expect(auth.joinAsGuest).toHaveBeenCalledWith('7K4P', 'Mary Ann', jasmine.objectContaining({ emoji: jasmine.any(String), color: jasmine.any(String) }));
    expect(router.navigate).toHaveBeenCalledWith(['/room', '7K4P']);
  });

  it('catches a bad name before asking the server', async () => {
    await setup();
    await submitName('<b>');
    expect(auth.joinAsGuest).not.toHaveBeenCalled();
    expect(text('.field__error')).toContain('letters, numbers');
    expect(nameInput().getAttribute('aria-invalid')).toBe('true');
  });

  it("shows the server's reason when it refuses", async () => {
    await setup();
    auth.joinAsGuest.and.rejectWith(
      new HttpErrorResponse({ status: 409, error: { error: { message: 'Someone in this room already uses that name. Pick another.' } } }),
    );
    await submitName('Maya');
    expect(router.navigate).not.toHaveBeenCalled();
    const alert = el.querySelector('.js-error')!;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('already uses that name');
  });

  it('offers a different room code once the server turns this one down, back on the login code step', async () => {
    await setup();
    expect(el.querySelector('.js-other-code')).toBeNull();
    auth.joinAsGuest.and.rejectWith(
      new HttpErrorResponse({ status: 404, error: { error: { message: 'Room not found or not joinable.' } } }),
    );
    await submitName('Maya');
    expect(text('.js-error')).toBe('Room not found or not joinable.');
    const link = el.querySelector<HTMLAnchorElement>('.js-other-code')!;
    expect(link.getAttribute('href')).toBe('/login?guest=1&code=7K4P');
    const navigate = spyOn(router, 'navigateByUrl').and.resolveTo(true);
    link.click();
    expect(router.serializeUrl(navigate.calls.mostRecent().args[0] as never)).toBe('/login?guest=1&code=7K4P');
  });

  it('says so when the server is unreachable', async () => {
    await setup();
    auth.joinAsGuest.and.rejectWith(new HttpErrorResponse({ status: 0 }));
    await submitName('Maya');
    expect(text('.js-error')).toContain("Couldn't reach Bingo Party");
  });

  it('shows a message carried over from the room, e.g. after a kick', async () => {
    await setup('The host removed you from room 7K4P.');
    expect(text('.js-notice')).toBe('The host removed you from room 7K4P.');
  });

  it('shows a simple closed screen, with no join form, when the host closed the party', async () => {
    await setup(GUEST_HOST_CLOSED_MESSAGE);
    expect(text('.js-closed h2')).toBe('The host closed the party.');
    expect(text('.js-closed')).toContain('Room 7K4P is gone');
    expect(el.querySelector('input[name="displayName"]')).toBeNull();
    expect(el.querySelector('.js-signin')).not.toBeNull();
  });
});

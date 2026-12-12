import { WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { InstallPromptService, IosBrowser } from '../../core/install-prompt.service';
import { InstallAppComponent } from './install-app.component';

describe('InstallAppComponent', () => {
  let canInstall: WritableSignal<boolean>;
  let showIosHint: WritableSignal<boolean>;
  let install: jasmine.Spy;
  let dismissIosHint: jasmine.Spy;
  let fixture: ComponentFixture<InstallAppComponent>;
  let service: { iosBrowser: IosBrowser };

  beforeEach(() => {
    canInstall = signal(false);
    showIosHint = signal(false);
    install = jasmine.createSpy('install').and.resolveTo(true);
    dismissIosHint = jasmine.createSpy('dismissIosHint').and.callFake(() => showIosHint.set(false));
    service = { canInstall, showIosHint, install, dismissIosHint, iosBrowser: 'safari' } as { iosBrowser: IosBrowser };
    TestBed.configureTestingModule({
      imports: [InstallAppComponent],
      providers: [{ provide: InstallPromptService, useFactory: () => service }],
    });
    fixture = TestBed.createComponent(InstallAppComponent);
  });

  const el = () => fixture.nativeElement as HTMLElement;
  const render = () => {
    fixture.detectChanges();
    return el();
  };

  it('renders nothing when there is nothing to offer (installed, or no prompt)', () => {
    expect(render().children.length).toBe(0);
  });

  it('offers an Install app button where the browser can install', () => {
    canInstall.set(true);
    const card = render().querySelector('.js-install-card');
    expect(card).not.toBeNull();
    (card!.querySelector('.js-install') as HTMLButtonElement).click();
    expect(install).toHaveBeenCalled();
  });

  it('shows the iPhone hint, which can be dismissed', () => {
    showIosHint.set(true);
    const hint = render().querySelector('.js-ios-hint');
    expect(hint?.textContent).toContain('Add to Home Screen');
    (hint!.querySelector('.js-dismiss') as HTMLButtonElement).click();
    expect(dismissIosHint).toHaveBeenCalled();
    expect(render().querySelector('.js-ios-hint')).toBeNull();
  });

  const steps = (browser: IosBrowser) => {
    service.iosBrowser = browser;
    showIosHint.set(true);
    return (render().querySelector('.js-ios-steps')?.textContent ?? '').replace(/\s+/g, ' ').trim();
  };

  it('words the Safari steps for both the iOS 26 ••• menu and the older toolbar', () => {
    const text = steps('safari');
    expect(text).toContain('Tap Share');
    expect(text).toContain('under the ••• button');
    expect(text).toContain('Add to Home Screen');
  });

  it('points Chrome on iPhone at the share icon in its address bar, not Safari', () => {
    const text = steps('chrome');
    expect(text).toContain('Tap Share in the address bar, then Add to Home Screen');
    expect(text).not.toContain('•••');
    expect(text).not.toContain('Safari');
  });

  it('gives Firefox and Edge their own steps', () => {
    expect(steps('firefox')).toContain('Share in the address bar (or the menu, then Share)');
    fixture.destroy();
    fixture = TestBed.createComponent(InstallAppComponent);
    expect(steps('edge')).toContain('Tap the menu (•••) at the bottom, then Share');
  });

  it('sends unknown in-app browsers to Safari with one short line', () => {
    const text = steps('other');
    expect(text).toContain('open this page in Safari');
    expect(text).not.toContain('full screen');
  });
});

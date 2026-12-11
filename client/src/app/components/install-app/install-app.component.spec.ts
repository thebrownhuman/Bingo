import { WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { InstallPromptService } from '../../core/install-prompt.service';
import { InstallAppComponent } from './install-app.component';

describe('InstallAppComponent', () => {
  let canInstall: WritableSignal<boolean>;
  let showIosHint: WritableSignal<boolean>;
  let install: jasmine.Spy;
  let dismissIosHint: jasmine.Spy;
  let fixture: ComponentFixture<InstallAppComponent>;

  beforeEach(() => {
    canInstall = signal(false);
    showIosHint = signal(false);
    install = jasmine.createSpy('install').and.resolveTo(true);
    dismissIosHint = jasmine.createSpy('dismissIosHint').and.callFake(() => showIosHint.set(false));
    TestBed.configureTestingModule({
      imports: [InstallAppComponent],
      providers: [{ provide: InstallPromptService, useValue: { canInstall, showIosHint, install, dismissIosHint } }],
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
});

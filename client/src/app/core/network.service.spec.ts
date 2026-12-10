import { TestBed } from '@angular/core/testing';
import { BROWSER_WINDOW } from './browser-window';
import { NetworkService } from './network.service';
import { fakeWindow } from './testing/fake-window';

describe('NetworkService', () => {
  it('follows the online and offline events', () => {
    const fake = fakeWindow({ onLine: false });
    TestBed.configureTestingModule({ providers: [{ provide: BROWSER_WINDOW, useValue: fake.win }] });
    const svc = TestBed.inject(NetworkService);
    expect(svc.online()).toBeFalse();

    fake.setOnline(true);
    expect(svc.online()).toBeTrue();
    fake.setOnline(false);
    expect(svc.online()).toBeFalse();
  });
});

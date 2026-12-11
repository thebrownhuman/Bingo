import { WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConnectionBannerComponent } from './connection-banner.component';
import { NetworkService } from './network.service';
import { SocketService } from './socket.service';

describe('ConnectionBannerComponent', () => {
  let online: WritableSignal<boolean>;
  let reconnecting: WritableSignal<boolean>;
  let fixture: ComponentFixture<ConnectionBannerComponent>;

  beforeEach(() => {
    online = signal(true);
    reconnecting = signal(false);
    TestBed.configureTestingModule({
      imports: [ConnectionBannerComponent],
      providers: [
        { provide: NetworkService, useValue: { online } },
        { provide: SocketService, useValue: { reconnecting } },
      ],
    });
    fixture = TestBed.createComponent(ConnectionBannerComponent);
  });

  const text = () => {
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).textContent?.trim() ?? '';
  };

  it('shows nothing while connected', () => {
    expect(text()).toBe('');
  });

  it('says so when the device is offline, before any socket retry', () => {
    online.set(false);
    reconnecting.set(true);
    expect(text()).toContain("You're offline.");
    expect(text()).toContain("We'll reconnect when you're back online.");
    expect(text()).not.toContain('Reconnecting');
  });

  it('shows the socket retrying while online', () => {
    reconnecting.set(true);
    expect(text()).toContain('Reconnecting…');
  });

  it('reassures about the board in a game', () => {
    fixture.componentRef.setInput('inGame', true);
    online.set(false);
    expect(text()).toContain('Your board is safe.');
  });
});

import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { SocketService } from './socket.service';
import { ACK_TIMEOUT_MESSAGE, DEVICE_ID_KEY, NOT_CONNECTED_MESSAGE } from './socket-utils';

/** Minimal stand-in for a socket.io Socket: records `timeout(ms).emitWithAck(...)` calls. */
function fakeSocket(reply: (event: string, payload: unknown) => Promise<unknown>) {
  const calls: { ms: number; event: string; payload: unknown }[] = [];
  return {
    calls,
    connected: true,
    emit: () => undefined,
    disconnect: () => undefined,
    timeout(ms: number) {
      return {
        emitWithAck: (event: string, payload: unknown) => {
          calls.push({ ms, event, payload });
          return reply(event, payload);
        },
      };
    },
  };
}

describe('SocketService', () => {
  let svc: SocketService;

  beforeEach(() => {
    localStorage.removeItem(DEVICE_ID_KEY);
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    svc = TestBed.inject(SocketService);
  });

  afterEach(() => localStorage.removeItem(DEVICE_ID_KEY));

  function attach(socket: ReturnType<typeof fakeSocket>): void {
    (svc as unknown as { socket: unknown }).socket = socket;
  }

  it('persists a device id in localStorage', () => {
    expect(svc.deviceId).toBeTruthy();
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBe(svc.deviceId);
  });

  it('fails fast with no socket', async () => {
    const ack = await svc.startGame('ABCD');
    expect(ack).toEqual({ ok: false, error: NOT_CONNECTED_MESSAGE });
  });

  it('uses an 8s ack timeout and resolves a timeout to a failed ack', async () => {
    const socket = fakeSocket(() => Promise.reject(new Error('operation has timed out')));
    attach(socket);
    const ack = await svc.setReady('ABCD');
    expect(socket.calls[0]).toEqual({ ms: 8000, event: 'board:ready', payload: { roomCode: 'ABCD' } });
    expect(ack.ok).toBeFalse();
    expect(ack.error).toBe(ACK_TIMEOUT_MESSAGE);
  });

  it('passes a successful ack through', async () => {
    attach(fakeSocket(() => Promise.resolve({ ok: true })));
    expect(await svc.callNumber('ABCD', 7)).toEqual({ ok: true });
  });

  it('switching rooms drops the old room state', async () => {
    attach(fakeSocket(() => Promise.resolve({ ok: true })));
    svc.state.set({ roomCode: 'OLD1' } as never);
    await svc.joinParty('new1');
    expect(svc.state()).toBeNull();
  });

  it('leaving a party clears state and live room', async () => {
    attach(fakeSocket(() => Promise.resolve({ ok: true })));
    svc.enterRoom('ABCD');
    svc.state.set({ roomCode: 'ABCD' } as never);
    svc.liveRoomCode.set('ABCD');
    await svc.leaveParty('ABCD');
    expect(svc.state()).toBeNull();
    expect(svc.liveRoomCode()).toBeNull();
  });
});

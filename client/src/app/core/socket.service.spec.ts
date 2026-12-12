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

  describe('server events', () => {
    type Handler = (payload?: unknown) => void;
    let handlers: Map<string, Handler>;

    /** Wires the service's listeners onto a fake socket and returns a way to fire server events. */
    function listen(
      reply: (event: string, payload: unknown) => Promise<unknown> = () => Promise.resolve({ ok: true }),
      calls: { event: string; payload: unknown }[] = [],
    ): (event: string, payload?: unknown) => void {
      handlers = new Map();
      const recorded = (event: string, payload: unknown) => {
        calls.push({ event, payload });
        return reply(event, payload);
      };
      const socket = { ...fakeSocket(recorded), on: (event: string, fn: Handler) => handlers.set(event, fn) };
      attach(socket);
      (svc as unknown as { listen(s: unknown): void }).listen(socket);
      return (event, payload) => handlers.get(event)?.(payload);
    }

    const roomState = (roomCode: string) =>
      ({
        roomCode,
        adminUserId: 'host',
        players: [{ userId: 'host', displayName: 'Maya' }],
      }) as never;

    it('endGame emits game:end with an ack timeout', async () => {
      const socket = fakeSocket(() => Promise.resolve({ ok: true }));
      attach(socket);
      expect(await svc.endGame('ABCD')).toEqual({ ok: true });
      expect(socket.calls[0]).toEqual({ ms: 8000, event: 'game:end', payload: { roomCode: 'ABCD' } });
    });

    it('createParty sends the seat count', async () => {
      const socket = fakeSocket(() => Promise.resolve({ ok: true, roomCode: 'WXYZ' }));
      attach(socket);
      await svc.createParty(4);
      expect(socket.calls[0].event).toBe('party:create');
      expect(socket.calls[0].payload).toEqual({ maxPlayers: 4 });
    });

    it('game:ended for the room on screen is kept until acknowledged', () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      fire('game:ended', { roomCode: 'abcd', byUserId: 'host' });
      expect(svc.gameEnded()).toEqual({ roomCode: 'ABCD', byUserId: 'host' });
      svc.acknowledgeGameEnded();
      expect(svc.gameEnded()).toBeNull();
    });

    it('party:notice for the room on screen is kept until acknowledged; other rooms and junk are ignored', () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      fire('party:notice', { roomCode: 'ZZZZ', message: 'elsewhere' });
      fire('party:notice', { roomCode: 'ABCD' });
      expect(svc.notice()).toBeNull();
      fire('party:notice', { roomCode: 'abcd', message: 'You show as "Sam (guest)".' });
      expect(svc.notice()).toEqual({ roomCode: 'ABCD', message: 'You show as "Sam (guest)".' });
      svc.acknowledgeNotice();
      expect(svc.notice()).toBeNull();
    });

    it('raw() hands lazy room features the live connection, or null when there is none', () => {
      expect(svc.raw()).toBeNull();
      const socket = fakeSocket(() => Promise.resolve({ ok: true }));
      attach(socket);
      expect(svc.raw()).toBe(socket as never);
    });

    it('ignores game:ended for another room', () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      fire('game:ended', { roomCode: 'ZZZZ', byUserId: 'host' });
      expect(svc.gameEnded()).toBeNull();
    });

    it("party:removed 'ended' keeps the reason and the host's name, and drops the room", () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      svc.state.set(roomState('ABCD'));
      fire('party:removed', { roomCode: 'ABCD', reason: 'ended' });
      expect(svc.removed()).toEqual({
        roomCode: 'ABCD',
        reason: 'ended',
        hostName: 'Maya',
      });
      expect(svc.state()).toBeNull();
    });

    it("party:closed from the host is a 'hostClosed' removal naming them; the party:removed after it adds nothing", () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      svc.state.set(roomState('ABCD'));
      fire('party:closed', { roomCode: 'ABCD', by: 'Ben', byUserId: 'ben' });
      const first = svc.removed();
      expect(first).toEqual({ roomCode: 'ABCD', reason: 'hostClosed', hostName: 'Ben' });
      fire('party:removed', { roomCode: 'ABCD', reason: 'hostClosed' });
      expect(svc.removed()).toBe(first);
      expect(svc.state()).toBeNull();
    });

    it("party:closed with no host is the room closing by itself ('closed')", () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      svc.state.set(roomState('ABCD'));
      fire('party:closed', { roomCode: 'ABCD', by: null, byUserId: null });
      expect(svc.removed()).toEqual({ roomCode: 'ABCD', reason: 'closed', hostName: 'Maya' });
      fire('party:closed');
      expect(svc.removed()?.reason).toBe('closed');
    });

    it('leaveRoomLocally drops the room on screen and ignores its late pushes', () => {
      listen();
      svc.enterRoom('ABCD');
      svc.state.set(roomState('ABCD'));
      svc.liveRoomCode.set('ABCD');
      svc.leaveRoomLocally('ABCD');
      expect(svc.state()).toBeNull();
      expect(svc.liveRoomCode()).toBeNull();
      expect(svc.removed()).toBeNull();
    });

    it('an unknown removal reason still removes, with a generic message', () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      fire('party:removed', { roomCode: 'ABCD', reason: 'mystery' });
      expect(svc.removed()?.reason).toBeNull();
      expect(svc.removed()?.roomCode).toBe('ABCD');
    });

    it('a handshake refused with "Password change required." asks for the change screen, not a sign-out', () => {
      const fire = listen();
      fire('connect_error', Object.assign(new Error('Password change required.'), { data: { code: 'password_change_required' } }));
      expect(svc.passwordChangeRequired()).toBeTrue();
      expect(svc.authRejected()).toBeFalse();
      expect(svc.reconnecting()).toBeFalse();
      // Dropped, so it does not keep retrying a handshake the server will refuse.
      expect((svc as unknown as { socket: unknown }).socket).toBeNull();
      svc.acknowledgePasswordChangeRequired();
      expect(svc.passwordChangeRequired()).toBeFalse();
    });

    describe('coming back after a dropped connection or a server restart', () => {
      /** Fires a first connect, then a reconnect, each followed by session:ready like the server sends. */
      async function reconnect(fire: (event: string, payload?: unknown) => void): Promise<void> {
        fire('connect');
        fire('session:ready');
        fire('disconnect', 'transport close');
        fire('connect');
        fire('session:ready');
        await new Promise((r) => setTimeout(r));
      }

      it('asks to rejoin the room on screen, and keeps it when the server still has our seat', async () => {
        const calls: { event: string; payload: unknown }[] = [];
        const fire = listen(() => Promise.resolve({ ok: true, present: true }), calls);
        svc.enterRoom('ABCD');
        svc.state.set(roomState('ABCD'));
        await reconnect(fire);
        expect(calls.filter((c) => c.event === 'party:rejoin').map((c) => c.payload)).toEqual([{ roomCode: 'ABCD' }]);
        expect(svc.removed()).toBeNull();
        expect(svc.state()?.roomCode).toBe('ABCD');
      });

      it("drops the room with a 'gone' notice when the server no longer has it", async () => {
        const fire = listen(() => Promise.resolve({ ok: true, present: false }));
        svc.enterRoom('ABCD');
        svc.state.set(roomState('ABCD'));
        svc.liveRoomCode.set('ABCD');
        await reconnect(fire);
        expect(svc.removed()).toEqual({ roomCode: 'ABCD', reason: 'gone', hostName: 'Maya' });
        expect(svc.state()).toBeNull();
        expect(svc.liveRoomCode()).toBeNull();
      });

      it('gives the host-closed notice, with the name the server sends, when the host closed it while we were offline', async () => {
        const fire = listen(() => Promise.resolve({ ok: true, present: false, closed: true, by: 'Ben', message: 'This party was closed.' }));
        svc.enterRoom('ABCD');
        svc.state.set(roomState('ABCD'));
        svc.liveRoomCode.set('ABCD');
        await reconnect(fire);
        expect(svc.removed()).toEqual({ roomCode: 'ABCD', reason: 'hostClosed', hostName: 'Ben' });
        expect(svc.state()).toBeNull();
        expect(svc.liveRoomCode()).toBeNull();
      });

      it('changes nothing when the rejoin ack fails (older server, timeout)', async () => {
        const fire = listen(() => Promise.reject(new Error('operation has timed out')));
        svc.enterRoom('ABCD');
        svc.state.set(roomState('ABCD'));
        await reconnect(fire);
        expect(svc.removed()).toBeNull();
        expect(svc.state()?.roomCode).toBe('ABCD');
      });

      it('does not ask on the first connect, or with no room on screen', async () => {
        const calls: { event: string; payload: unknown }[] = [];
        const fire = listen(() => Promise.resolve({ ok: true, present: false }), calls);
        svc.enterRoom('ABCD');
        fire('connect');
        fire('session:ready');
        await svc.leaveParty('ABCD');
        fire('connect');
        fire('session:ready');
        await new Promise((r) => setTimeout(r));
        expect(calls.some((c) => c.event === 'party:rejoin')).toBeFalse();
      });
    });

    it('the legacy party:kicked after party:removed keeps the first notice', () => {
      const fire = listen();
      svc.enterRoom('ABCD');
      svc.state.set(roomState('ABCD'));
      fire('party:removed', { roomCode: 'ABCD', reason: 'kicked' });
      fire('party:kicked');
      expect(svc.removed()?.hostName).toBe('Maya');
      expect(svc.removed()?.reason).toBe('kicked');
    });
  });
});

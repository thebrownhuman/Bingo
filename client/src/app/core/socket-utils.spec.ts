import {
  ACK_TIMEOUT_MESSAGE,
  DEVICE_ID_KEY,
  NOT_CONNECTED_MESSAGE,
  ackFromError,
  backoffDelayMs,
  clockOffsetMs,
  getOrCreateDeviceId,
  isAuthConnectError,
  isPasswordChangeConnectError,
  removalMessage,
  toRemovalReason,
  shouldAcceptState,
  turnRemainingMs,
} from './socket-utils';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
  };
}

describe('socket-utils', () => {
  describe('ackFromError', () => {
    it('maps a socket.io ack timeout to a timeout failure', () => {
      const ack = ackFromError(new Error('operation has timed out'));
      expect(ack.ok).toBeFalse();
      expect(ack.error).toBe(ACK_TIMEOUT_MESSAGE);
      expect(ack['timedOut']).toBeTrue();
    });

    it('maps anything else to a not-connected failure', () => {
      expect(ackFromError(new Error('socket has been disconnected'))).toEqual({ ok: false, error: NOT_CONNECTED_MESSAGE });
      expect(ackFromError('boom').ok).toBeFalse();
    });
  });

  describe('isAuthConnectError', () => {
    it('recognises server auth rejections', () => {
      expect(isAuthConnectError(new Error('Invalid or expired token.'))).toBeTrue();
      expect(isAuthConnectError(new Error('Missing auth token.'))).toBeTrue();
      expect(isAuthConnectError(new Error('Session revoked'))).toBeTrue();
      expect(isAuthConnectError(Object.assign(new Error('nope'), { data: { code: 'UNAUTHORIZED' } }))).toBeTrue();
    });

    it('treats an ended guest pass as an auth rejection', () => {
      expect(isAuthConnectError(Object.assign(new Error('This guest pass has ended: its room is gone.'), { data: { code: 'guest_pass_ended' } }))).toBeTrue();
    });

    it('treats transport and other errors as retryable', () => {
      expect(isAuthConnectError(Object.assign(new Error('websocket error'), { type: 'TransportError' }))).toBeFalse();
      expect(isAuthConnectError(new Error('Server busy'))).toBeFalse();
      expect(isAuthConnectError(null)).toBeFalse();
    });
  });

  describe('isPasswordChangeConnectError', () => {
    it('recognises the forced-change refusal by code or message', () => {
      expect(isPasswordChangeConnectError(Object.assign(new Error('Password change required.'), { data: { code: 'password_change_required' } }))).toBeTrue();
      expect(isPasswordChangeConnectError(new Error('Password change required.'))).toBeTrue();
    });

    it('is not a dead token, nor a transport error', () => {
      const refused = Object.assign(new Error('Password change required.'), { data: { code: 'password_change_required' } });
      expect(isAuthConnectError(refused)).toBeFalse();
      expect(isPasswordChangeConnectError(new Error('Invalid or expired token.'))).toBeFalse();
      expect(isPasswordChangeConnectError(Object.assign(new Error('Password change required.'), { type: 'TransportError' }))).toBeFalse();
      expect(isPasswordChangeConnectError(null)).toBeFalse();
    });
  });

  it('backoffDelayMs doubles and caps at 30s', () => {
    expect(backoffDelayMs(0)).toBe(1000);
    expect(backoffDelayMs(1)).toBe(2000);
    expect(backoffDelayMs(3)).toBe(8000);
    expect(backoffDelayMs(10)).toBe(30000);
  });

  describe('shouldAcceptState', () => {
    it('only accepts the active room while one is set', () => {
      expect(shouldAcceptState('ABCD', 'ABCD', null)).toBeTrue();
      expect(shouldAcceptState('abcd', 'ABCD', null)).toBeTrue();
      expect(shouldAcceptState('OLD1', 'ABCD', null)).toBeFalse();
    });

    it('with no active room, drops only the room just left', () => {
      expect(shouldAcceptState('OLD1', null, 'OLD1')).toBeFalse();
      expect(shouldAcceptState('LIVE', null, 'OLD1')).toBeTrue();
      expect(shouldAcceptState('LIVE', null, null)).toBeTrue();
    });
  });

  describe('clock offset', () => {
    it('is serverNow minus local now, or null without serverNow', () => {
      expect(clockOffsetMs(10_500, 10_000)).toBe(500);
      expect(clockOffsetMs(9_000, 10_000)).toBe(-1000);
      expect(clockOffsetMs(undefined, 10_000)).toBeNull();
      expect(clockOffsetMs('123', 10_000)).toBeNull();
    });

    it('turnRemainingMs uses the offset when known', () => {
      // Server clock 2s ahead of ours: turn ends at server 40s, server now is 22s → 18s left.
      expect(turnRemainingMs(40_000, 20_000, 2_000, 30_000)).toBe(18_000);
      // Without offset, local clock: 40s - 20s = 20s.
      expect(turnRemainingMs(40_000, 20_000, null, 30_000)).toBe(20_000);
    });

    it('turnRemainingMs clamps to [0, max]', () => {
      expect(turnRemainingMs(100_000, 0, null, 30_000)).toBe(30_000);
      expect(turnRemainingMs(1_000, 5_000, 0, 30_000)).toBe(0);
    });
  });

  describe('getOrCreateDeviceId', () => {
    it('creates a UUID once and persists it', () => {
      const storage = memoryStorage();
      const id = getOrCreateDeviceId(storage);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(storage.data[DEVICE_ID_KEY]).toBe(id);
      expect(getOrCreateDeviceId(storage)).toBe(id);
    });

    it('reuses an existing id', () => {
      expect(getOrCreateDeviceId(memoryStorage({ [DEVICE_ID_KEY]: 'kept' }))).toBe('kept');
    });

    it('still returns an id when storage throws', () => {
      const broken = {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      };
      expect(getOrCreateDeviceId(broken).length).toBe(36);
      expect(getOrCreateDeviceId(null).length).toBe(36);
    });
  });

  it('removalMessage names each reason', () => {
    expect(removalMessage('restart')).toContain('restarted');
    expect(removalMessage('timeout')).toContain('timed out');
    expect(removalMessage('kicked')).toContain('removed you');
    expect(removalMessage('closed')).toContain('closed');
    expect(removalMessage('ended')).toContain('ended the game');
    expect(removalMessage('gone')).toBe('You are no longer in that room.');
    expect(removalMessage(undefined)).toBeTruthy();
  });

  it('toRemovalReason keeps known reasons and drops anything else', () => {
    expect(toRemovalReason('ended')).toBe('ended');
    expect(toRemovalReason('kicked')).toBe('kicked');
    expect(toRemovalReason('nope')).toBeNull();
    expect(toRemovalReason(undefined)).toBeNull();
  });
});

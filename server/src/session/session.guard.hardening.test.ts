import { describe, expect, it, vi } from 'vitest';
import { sessionRegistry } from './session.registry';
import { INTERNAL_ERROR, safeHandler, whenActiveSession } from './session.guard';

describe('P0 #2: safeHandler / whenActiveSession sanitise acks and payloads', () => {
  it('a non-function ack becomes a callable no-op', () => {
    sessionRegistry.claim('g1', 's1');
    const handler = vi.fn((_payload: unknown, ack: (r: unknown) => void) => ack({ ok: true }));
    for (const badAck of ['x', 5, {}, null, []]) {
      expect(() => whenActiveSession('g1', 's1', handler)({ roomCode: 'ABCD' }, badAck)).not.toThrow();
    }
    expect(handler).toHaveBeenCalledTimes(5);
  });

  it('a non-function ack on an inactive socket does not throw either', () => {
    sessionRegistry.claim('g2', 'active');
    expect(() => whenActiveSession('g2', 'other', vi.fn())({}, 'x')).not.toThrow();
  });

  it('replaces a non-object payload with {}', () => {
    sessionRegistry.claim('g3', 's1');
    const handler = vi.fn();
    const wrapped = whenActiveSession('g3', 's1', handler);
    for (const bad of [5, 'ABCD', null, undefined, ['ABCD'], true]) wrapped(bad);
    for (const call of handler.mock.calls) expect(call[0]).toEqual({});
  });

  it('catches a throwing handler, logs it and acks a generic error once', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ack = vi.fn();
    const handler = vi.fn(() => {
      throw new TypeError('roomCode.toUpperCase is not a function');
    });
    expect(() => safeHandler('test', handler)({}, ack)).not.toThrow();
    expect(ack).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith({ ok: false, error: INTERNAL_ERROR });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('never acks twice, and an ack that throws is swallowed', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ack = vi.fn(() => {
      throw new Error('client ack blew up');
    });
    const handler = (_p: unknown, a: (r: unknown) => void) => {
      a({ ok: true });
      throw new Error('after ack');
    };
    expect(() => safeHandler('test', handler)({}, ack)).not.toThrow();
    expect(ack).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});

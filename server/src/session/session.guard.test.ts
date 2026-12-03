import { describe, expect, it, vi } from 'vitest';
import { sessionRegistry } from './session.registry';
import { SESSION_INACTIVE_ERROR, whenActiveSession } from './session.guard';

describe('whenActiveSession', () => {
  it('runs the handler for the active socket', () => {
    sessionRegistry.claim('u1', 's1');
    const handler = vi.fn();
    const ack = vi.fn();
    whenActiveSession('u1', 's1', handler)({ roomCode: 'ABCD' }, ack);
    expect(handler).toHaveBeenCalledWith({ roomCode: 'ABCD' }, expect.any(Function));
    expect(ack).not.toHaveBeenCalled();
  });

  it('acks an error and skips the handler for a non-active socket', () => {
    sessionRegistry.claim('u2', 's-active');
    const handler = vi.fn();
    const ack = vi.fn();
    whenActiveSession('u2', 's-conflicted', handler)({}, ack);
    expect(handler).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith({ ok: false, error: SESSION_INACTIVE_ERROR });
    expect(SESSION_INACTIVE_ERROR).toBe('This account is active on another device.');
  });

  it('skips silently when there is no ack and when no session is claimed', () => {
    const handler = vi.fn();
    expect(() => whenActiveSession('u3', 's1', handler)({})).not.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});

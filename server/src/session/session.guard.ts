import { sessionRegistry } from './session.registry';

export const SESSION_INACTIVE_ERROR = 'This account is active on another device.';
export const INTERNAL_ERROR = 'Something went wrong.';

export type AckFn = (response: any) => void;
const noop: AckFn = () => {};

/**
 * Wraps any socket handler so a malformed event can never take the process
 * down: a non-function ack (`emit('x', {}, 'oops')`) becomes a no-op, a
 * payload that isn't a plain object (number, string, array, null) is
 * replaced with `{}`, and anything the handler throws is logged and answered
 * with a generic error ack instead of escaping to the event loop.
 */
export function safeHandler(
  label: string,
  handler: (payload: any, ack: AckFn) => void
): (payload?: unknown, ack?: unknown) => void {
  return (payload, ack) => {
    const safeAck: AckFn = typeof ack === 'function' ? onceSafe(ack as AckFn) : noop;
    const safePayload = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    try {
      handler(safePayload, safeAck);
    } catch (err) {
      console.error(`[socket] ${label} handler failed:`, err);
      safeAck({ ok: false, error: INTERNAL_ERROR });
    }
  };
}

/** Calls the client's ack at most once, and never lets the ack itself throw into the handler's catch. */
function onceSafe(ack: AckFn): AckFn {
  let called = false;
  return (response) => {
    if (called) return;
    called = true;
    try {
      ack(response);
    } catch (err) {
      console.error('[socket] ack threw:', err);
    }
  };
}

/**
 * Wraps a socket handler so it only runs when this socket is the account's
 * active session. A socket that got `session:conflict` and never confirmed
 * with `session:force_login` gets an error ack instead (or is silently
 * ignored if the event has no ack). Goes through `safeHandler`, so the
 * handler always gets an object payload and a callable ack.
 */
export function whenActiveSession(
  userId: string,
  socketId: string,
  handler: (payload: any, ack: AckFn) => void,
  label = 'event'
): (payload?: unknown, ack?: unknown) => void {
  return safeHandler(label, (payload, ack) => {
    if (sessionRegistry.activeSocketId(userId) !== socketId) {
      ack({ ok: false, error: SESSION_INACTIVE_ERROR });
      return;
    }
    handler(payload, ack);
  });
}

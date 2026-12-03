import { sessionRegistry } from './session.registry';

export const SESSION_INACTIVE_ERROR = 'This account is active on another device.';

type Ack = (response: { ok: false; error: string }) => void;

/**
 * Wraps a socket handler so it only runs when this socket is the account's
 * active session. A socket that got `session:conflict` and never confirmed
 * with `session:force_login` gets an error ack instead (or is silently
 * ignored if the event has no ack).
 */
export function whenActiveSession<P, A extends (...args: any[]) => void>(
  userId: string,
  socketId: string,
  handler: (payload: P, ack?: A) => void
): (payload: P, ack?: A) => void {
  return (payload, ack) => {
    if (sessionRegistry.activeSocketId(userId) !== socketId) {
      (ack as Ack | undefined)?.({ ok: false, error: SESSION_INACTIVE_ERROR });
      return;
    }
    handler(payload, ack);
  };
}

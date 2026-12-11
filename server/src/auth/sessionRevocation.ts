/**
 * Called with the user whose sessions were revoked and, optionally, one
 * socket id to leave connected (the caller of a self password change).
 */
export type RevocationListener = (userId: string, exceptSocketId?: string) => void;

const listeners = new Set<RevocationListener>();

/** The socket layer subscribes here so REST routes can drop live sockets without importing socket.io. Returns an unsubscribe function. */
export function onSessionsRevoked(listener: RevocationListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Tells every listener that `userId`'s existing tokens are no longer valid.
 * Call it after saving the change with `userStore.upsert(user, { revokeSessions: true })`,
 * which is what invalidates the tokens.
 */
export function notifySessionsRevoked(userId: string, exceptSocketId?: string): void {
  for (const listener of listeners) {
    try {
      listener(userId, exceptSocketId);
    } catch (err) {
      console.error('[auth] session revocation listener failed:', err);
    }
  }
}

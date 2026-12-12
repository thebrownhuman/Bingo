/** Called with the account whose God mode grant was just saved, and whether it now has it. */
export type GodModeGrantListener = (userId: string, on: boolean) => void;

const listeners = new Set<GodModeGrantListener>();

/**
 * The socket layer subscribes here so the admin route can refresh a player
 * already in a game without importing socket.io. Returns an unsubscribe function.
 */
export function onGodModeGranted(listener: GodModeGrantListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells every listener that `userId`'s grant changed. Call it after the change is saved. */
export function notifyGodModeGranted(userId: string, on: boolean): void {
  for (const listener of listeners) {
    try {
      listener(userId, on);
    } catch (err) {
      console.error('[godmode] grant listener failed:', err);
    }
  }
}

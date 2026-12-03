/** Minimal slice of `process` the handlers need, so tests can pass a fake. */
export interface ProcessLike {
  on(event: 'uncaughtException', listener: (err: unknown) => void): unknown;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
  on(event: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
  exit(code?: number): void;
}

export interface Closable {
  close(): Promise<void>;
}

export interface ProcessHandlerOptions {
  log?: Pick<Console, 'error' | 'log'>;
  /** Exit anyway if a graceful close hangs for longer than this. */
  shutdownTimeoutMs?: number;
}

/**
 * Keeps one bad event from taking every live game down with it: uncaught
 * exceptions and unhandled rejections are logged instead of killing the
 * process. SIGTERM/SIGINT (docker stop, Ctrl+C) close Socket.IO and the HTTP
 * server before exiting, with a hard timeout in case something hangs.
 */
export function installProcessHandlers(server: Closable, proc: ProcessLike = process, options: ProcessHandlerOptions = {}): void {
  const log = options.log ?? console;
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 10_000;

  proc.on('uncaughtException', (err) => log.error('[process] uncaught exception:', err));
  proc.on('unhandledRejection', (reason) => log.error('[process] unhandled rejection:', reason));

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.log(`[process] ${signal} received, shutting down`);
    const force = setTimeout(() => {
      log.error('[process] graceful shutdown timed out, exiting');
      proc.exit(1);
    }, shutdownTimeoutMs);
    force.unref?.();
    server
      .close()
      .then(() => {
        clearTimeout(force);
        proc.exit(0);
      })
      .catch((err) => {
        clearTimeout(force);
        log.error('[process] error during shutdown:', err);
        proc.exit(1);
      });
  };
  proc.on('SIGTERM', () => shutdown('SIGTERM'));
  proc.on('SIGINT', () => shutdown('SIGINT'));
}

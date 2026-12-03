import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { installProcessHandlers, ProcessLike } from './process.handlers';

function fakeProcess() {
  const emitter = new EventEmitter();
  const exit = vi.fn();
  const proc = Object.assign(emitter, { exit }) as unknown as ProcessLike & EventEmitter & { exit: typeof exit };
  return proc;
}

const quietLog = () => ({ error: vi.fn(), log: vi.fn() });

describe('P0 #6: process handlers', () => {
  it('logs uncaught exceptions and unhandled rejections without exiting', () => {
    const proc = fakeProcess();
    const log = quietLog();
    installProcessHandlers({ close: vi.fn(async () => {}) }, proc, { log });
    proc.emit('uncaughtException', new Error('boom'));
    proc.emit('unhandledRejection', 'nope');
    expect(log.error).toHaveBeenCalledTimes(2);
    expect(proc.exit).not.toHaveBeenCalled();
  });

  it.each(['SIGTERM', 'SIGINT'])('%s closes the server once, then exits 0', async (signal) => {
    const proc = fakeProcess();
    const close = vi.fn(async () => {});
    installProcessHandlers({ close }, proc, { log: quietLog() });
    proc.emit(signal);
    proc.emit(signal);
    await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledWith(0));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('exits 1 if closing fails', async () => {
    const proc = fakeProcess();
    installProcessHandlers({ close: () => Promise.reject(new Error('stuck')) }, proc, { log: quietLog() });
    proc.emit('SIGTERM');
    await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledWith(1));
  });

  it('exits 1 if closing hangs past the timeout', async () => {
    const proc = fakeProcess();
    installProcessHandlers({ close: () => new Promise(() => {}) }, proc, { log: quietLog(), shutdownTimeoutMs: 20 });
    proc.emit('SIGTERM');
    await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledWith(1));
  });
});

/**
 * The runtime globals shared code may use: each exists in browsers and in
 * Node 22. Only `tsc -p shared` loads this file; the server and the client
 * see their own (Node, DOM) declarations of the same names.
 */
interface TimerHandle { readonly __timerHandle: never }
declare function setTimeout(handler: () => void, ms?: number): TimerHandle;
declare function clearTimeout(handle: TimerHandle | undefined): void;
declare function queueMicrotask(callback: () => void): void;
declare function structuredClone<T>(value: T): T;
declare var console: { log(...data: unknown[]): void; info(...data: unknown[]): void; warn(...data: unknown[]): void; error(...data: unknown[]): void };
declare var performance: { now(): number };
declare var crypto: { randomUUID(): string; getRandomValues<T extends Uint8Array | Uint16Array | Uint32Array>(array: T): T };

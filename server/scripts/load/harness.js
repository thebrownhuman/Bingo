#!/usr/bin/env node
'use strict';
/**
 * Boots the compiled server (dist/) exactly like src/index.ts, plus a
 * loopback-only metrics sidecar the load runner polls. Measurement only:
 * nothing here changes how the app behaves.
 *
 * Env:
 *   PORT              game server port (default 3200)
 *   METRICS_PORT      sidecar port on 127.0.0.1 (default PORT + 1)
 *   LOAD_TIMING       optional JSON passed to configureTiming (smoke runs only)
 *   LOAD_TRACK_TIMERS "0" turns off timer call-site tracking
 *   LOAD_PATCH_BYID   "1" measures the suggested userStore.byId fix (index, not a full scan;
 *                     only meaningful for the old disk-backed store)
 *   LOAD_STALL        fault injection, e.g. "120,300:10000" blocks the event loop
 *                     for 10 s at 120 s and 300 s uptime, to replay a long stall
 * Run with --expose-gc so POST /gc works.
 *
 * Sidecar endpoints: GET /metrics, GET /parties, GET /timing, GET /errors,
 * GET /invariants,
 * POST /gc, POST /heapsnapshot.
 */
const http = require('http');
const path = require('path');
const v8 = require('v8');
const { monitorEventLoopDelay, performance } = require('perf_hooks');

// The compiled server: dist/server/src (the build also compiles ../shared into dist/shared).
const DIST = path.join(__dirname, '..', '..', 'dist', 'server', 'src');
const PORT = Number(process.env.PORT) || 3200;
const METRICS_PORT = Number(process.env.METRICS_PORT) || PORT + 1;
const TRACK_TIMERS = process.env.LOAD_TRACK_TIMERS !== '0';

// ---------------------------------------------------------------------------
// Timer call-site tracking. Installed before the app loads so every
// setTimeout/setInterval the app (and socket.io) makes is labelled with the
// first stack frame outside this file. Lets the runner say *which* code owns
// any timer still alive after every room has closed.
// ---------------------------------------------------------------------------
const liveTimers = new Map(); // Timeout -> label
const createdByLabel = new Map(); // label -> count created

function callsite() {
  const lines = (new Error().stack || '').split('\n');
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('harness.js') || line.includes('node:internal') || line.includes('(node:')) continue;
    const m = line.match(/\(?([^()\s]+):(\d+):\d+\)?\s*$/);
    if (!m) continue;
    const file = m[1].replace(/\\/g, '/');
    const nm = file.lastIndexOf('node_modules/');
    const short = nm >= 0 ? file.slice(nm + 'node_modules/'.length) : file.includes('/dist/') ? 'dist/' + file.split('/dist/').pop() : path.basename(file);
    return `${short}:${m[2]}`;
  }
  return 'unknown';
}

if (TRACK_TIMERS) {
  const realSetTimeout = global.setTimeout;
  const realSetInterval = global.setInterval;
  const realClearTimeout = global.clearTimeout;
  const realClearInterval = global.clearInterval;
  const track = (handle, label) => {
    liveTimers.set(handle, label);
    createdByLabel.set(label, (createdByLabel.get(label) || 0) + 1);
  };
  global.setTimeout = function patchedSetTimeout(fn, ms, ...args) {
    const label = callsite();
    let handle;
    const wrapped =
      typeof fn === 'function'
        ? function timeoutFired(...a) {
            liveTimers.delete(handle);
            return fn.apply(this, a);
          }
        : fn;
    handle = realSetTimeout(wrapped, ms, ...args);
    track(handle, label);
    return handle;
  };
  global.setInterval = function patchedSetInterval(fn, ms, ...args) {
    const handle = realSetInterval(fn, ms, ...args);
    track(handle, callsite());
    return handle;
  };
  global.clearTimeout = function patchedClearTimeout(handle) {
    if (handle) liveTimers.delete(handle);
    return realClearTimeout(handle);
  };
  global.clearInterval = function patchedClearInterval(handle) {
    if (handle) liveTimers.delete(handle);
    return realClearInterval(handle);
  };
}

// ---------------------------------------------------------------------------
// Server log capture: count every console.error/warn and process warning.
// ---------------------------------------------------------------------------
const errorLines = [];
let errorCount = 0;
let warnCount = 0;
function capture(kind, args) {
  const text = args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : safeJson(a))).join(' ');
  if (kind === 'error') errorCount += 1;
  else warnCount += 1;
  errorLines.push(`${new Date().toISOString()} [${kind}] ${text}`.slice(0, 2000));
  if (errorLines.length > 500) errorLines.shift();
}
function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
const realError = console.error.bind(console);
const realWarn = console.warn.bind(console);
console.error = (...args) => {
  capture('error', args);
  realError(...args);
};
console.warn = (...args) => {
  capture('warn', args);
  realWarn(...args);
};
process.on('warning', (w) => capture('warn', [`process warning: ${w.name}: ${w.message}`]));

// ---------------------------------------------------------------------------
// Load the app (same modules the server uses, so partyStore etc. are shared).
// ---------------------------------------------------------------------------
const { startServer } = require(path.join(DIST, 'app'));
const { installProcessHandlers } = require(path.join(DIST, 'process.handlers'));
const { partyStore } = require(path.join(DIST, 'party', 'party.store'));
const { timing, configureTiming } = require(path.join(DIST, 'game', 'game.engine'));
const { userStore } = require(path.join(DIST, 'db', 'userStore'));

if (process.env.LOAD_TIMING) configureTiming(JSON.parse(process.env.LOAD_TIMING));

// LOAD_PATCH_BYID=1 swaps userStore.byId for an id -> username index, to
// measure the suggested fix side by side. Off by default: the app runs as shipped.
const PATCH_BYID = process.env.LOAD_PATCH_BYID === '1';
if (PATCH_BYID) {
  const originalById = userStore.byId;
  const idToUsername = new Map();
  userStore.byId = function indexedById(id) {
    const name = idToUsername.get(id);
    const hit = name ? this.byUsername(name) : undefined;
    if (hit && hit.id === id) return hit;
    for (const u of this.all()) idToUsername.set(u.id, u.username);
    const again = idToUsername.get(id);
    return again ? this.byUsername(again) : originalById.call(this, id);
  };
}

// Time the synchronous player-file IO the game path does.
const storeStats = {};
for (const name of ['recordGame', 'byId', 'byUsername', 'all', 'upsert']) {
  const original = userStore[name];
  const stats = (storeStats[name] = { calls: 0, totalMs: 0, maxMs: 0 });
  userStore[name] = function timed(...args) {
    const t0 = performance.now();
    try {
      return original.apply(this, args);
    } finally {
      const ms = performance.now() - t0;
      stats.calls += 1;
      stats.totalMs += ms;
      if (ms > stats.maxMs) stats.maxMs = ms;
    }
  };
}

let io = null;
const eld = monitorEventLoopDelay({ resolution: 10 });
eld.enable();
let lastElu = performance.eventLoopUtilization();
let lastCpu = process.cpuUsage();
let lastSampleAt = performance.now();
const startedAt = Date.now();

function countBy(items) {
  const out = {};
  for (const item of items) out[item] = (out[item] || 0) + 1;
  return out;
}

function partySummary() {
  const byStatus = { setup: 0, in_progress: 0, finished: 0 };
  let players = 0;
  let connected = 0;
  let away = 0;
  for (const party of partyStore.all()) {
    byStatus[party.status] = (byStatus[party.status] || 0) + 1;
    for (const p of party.players.values()) {
      players += 1;
      if (p.connected) connected += 1;
      if (p.away) away += 1;
    }
  }
  return { total: partyStore.all().length, byStatus, players, connected, away };
}

function timerLabels(limit = 20) {
  const counts = countBy([...liveTimers.values()]);
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([label, count]) => ({ label, count }));
}

/** One sample. Resets the interval-based numbers (CPU, ELU, loop delay), so only the runner should call it. */
function sample() {
  const now = performance.now();
  const elapsedMs = now - lastSampleAt;
  const cpu = process.cpuUsage(lastCpu);
  lastCpu = process.cpuUsage();
  const elu = performance.eventLoopUtilization(lastElu);
  lastElu = performance.eventLoopUtilization();
  lastSampleAt = now;
  const mem = process.memoryUsage();
  const loop = {
    p50: eld.percentile(50) / 1e6,
    p99: eld.percentile(99) / 1e6,
    max: eld.max / 1e6,
  };
  eld.reset();
  const resources = countBy(process.getActiveResourcesInfo());
  const stores = {};
  for (const [name, s] of Object.entries(storeStats)) stores[name] = { ...s };
  return {
    at: Date.now(),
    uptimeSec: (Date.now() - startedAt) / 1000,
    cpuPct: ((cpu.user + cpu.system) / 1000 / elapsedMs) * 100,
    elu: elu.utilization,
    loopDelayMs: loop,
    mem: {
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      external: mem.external,
      arrayBuffers: mem.arrayBuffers,
    },
    resources,
    trackedTimers: TRACK_TIMERS ? liveTimers.size : null,
    timerLabels: TRACK_TIMERS ? timerLabels() : null,
    sockets: io ? io.of('/').sockets.size : 0,
    engineClients: io ? io.engine.clientsCount : 0,
    parties: partySummary(),
    errors: { error: errorCount, warn: warnCount },
    userStore: stores,
    userStoreWrites: typeof userStore.writeStats === 'function' ? userStore.writeStats() : null,
    invariantViolations: seenViolations.size,
    stalls: { count: stalls.count, maxMs: Math.round(stalls.maxMs), list: stalls.list.slice(-10) },
    patchById: PATCH_BYID,
  };
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function startSidecar() {
  const server = http.createServer((req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/metrics') return json(res, 200, sample());
      if (req.method === 'GET' && req.url === '/timing') return json(res, 200, { ...timing });
      if (req.method === 'GET' && req.url === '/invariants') return json(res, 200, { count: seenViolations.size, violations: invariantViolations });
      if (req.method === 'GET' && req.url === '/errors') return json(res, 200, { errorCount, warnCount, lines: errorLines });
      if (req.method === 'GET' && req.url === '/parties') {
        return json(
          res,
          200,
          partyStore.all().map((p) => ({
            roomCode: p.roomCode,
            status: p.status,
            players: p.players.size,
            connected: [...p.players.values()].filter((x) => x.connected).length,
            createdAt: p.createdAt,
            finishedAt: p.finishedAt,
          }))
        );
      }
      if (req.method === 'POST' && req.url === '/gc') {
        if (typeof global.gc !== 'function') return json(res, 400, { error: 'run with --expose-gc' });
        global.gc();
        global.gc();
        return json(res, 200, { mem: process.memoryUsage(), heap: v8.getHeapStatistics() });
      }
      if (req.method === 'POST' && req.url === '/heapsnapshot') {
        const file = v8.writeHeapSnapshot(process.env.LOAD_SNAPSHOT_DIR || undefined);
        return json(res, 200, { file });
      }
      json(res, 404, { error: 'not found' });
    } catch (err) {
      json(res, 500, { error: String(err && err.stack ? err.stack : err) });
    }
  });
  server.listen(METRICS_PORT, '127.0.0.1', () => {
    console.log(`[harness] metrics on 127.0.0.1:${METRICS_PORT}`);
  });
}

// ---------------------------------------------------------------------------
// Invariant probe: a user may be a live (not quit) player in at most one
// party that hasn't finished. Checked every second; each distinct violation
// is logged once with a snapshot of the rooms involved.
// ---------------------------------------------------------------------------
const invariantViolations = [];
const seenViolations = new Set();
function checkInvariants() {
  const live = new Map();
  for (const party of partyStore.all()) {
    if (party.status === 'finished') continue;
    for (const [userId, player] of party.players) {
      if (player.quit) continue;
      if (!live.has(userId)) live.set(userId, []);
      live.get(userId).push(party);
    }
  }
  for (const [userId, parties] of live) {
    if (parties.length < 2) continue;
    const key = `${userId}|${parties.map((p) => p.roomCode).sort().join(',')}`;
    if (seenViolations.has(key)) continue;
    seenViolations.add(key);
    const rooms = parties.map((p) => ({
      roomCode: p.roomCode,
      status: p.status,
      admin: p.adminUserId,
      players: [...p.players.values()].map((pl) => `${pl.userId}${pl.connected ? '' : '/off'}${pl.away ? '/away' : ''}${pl.quit ? '/quit' : ''}`),
    }));
    const entry = { at: new Date().toISOString(), uptimeSec: Math.round(process.uptime()), userId, rooms };
    if (invariantViolations.length < 50) invariantViolations.push(entry);
    console.log(`[invariant] user live in two parties: ${JSON.stringify(entry)}`);
  }
}
setInterval(checkInvariants, 1000).unref();

// Stall detector: a 100 ms ticker. A tick more than 1 s late means the event
// loop was blocked that long. monitorEventLoopDelay alone can miss a single
// long block that ends just before a sample is taken.
const STALL_TICK_MS = 100;
const stalls = { count: 0, maxMs: 0, list: [] };
let lastTick = performance.now();
setInterval(() => {
  const now = performance.now();
  const lateMs = now - lastTick - STALL_TICK_MS;
  lastTick = now;
  if (lateMs <= 1000) return;
  stalls.count += 1;
  stalls.maxMs = Math.max(stalls.maxMs, lateMs);
  if (stalls.list.length < 50) stalls.list.push({ uptimeSec: Math.round(process.uptime()), ms: Math.round(lateMs) });
  console.log(`[harness] event loop stalled for ${Math.round(lateMs)} ms`);
}, STALL_TICK_MS).unref();

const STALL = (() => {
  const raw = process.env.LOAD_STALL;
  if (!raw) return null;
  const [times, ms] = raw.split(':');
  return { at: times.split(',').map(Number).filter((n) => n > 0), ms: Number(ms) || 10_000 };
})();
function scheduleStalls() {
  if (!STALL) return;
  for (const t of STALL.at) {
    // The block runs from setImmediate, after the I/O phase, like a slow
    // socket or HTTP handler would. Blocking inside a timer callback instead
    // lets the pings queued during the stall be read before the presence
    // watchdog's overdue tick, which hides the stall from presence entirely.
    setTimeout(() => setImmediate(() => {
      console.log(`[harness] injected stall: blocking the event loop for ${STALL.ms} ms at ${Math.round(process.uptime())} s`);
      const until = Date.now() + STALL.ms;
      while (Date.now() < until) {
        // busy wait: fault injection
      }
    }), Math.max(0, t * 1000 - process.uptime() * 1000)).unref();
  }
}

startServer(PORT).then((server) => {
  installProcessHandlers(server);
  io = server.io;
  scheduleStalls();
  console.log(`[harness] Bingo Party server listening on port ${server.port}`);
  console.log(`[harness] timing ${JSON.stringify(timing)} patchById=${PATCH_BYID}`);
  startSidecar();
});

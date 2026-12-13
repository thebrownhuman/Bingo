#!/usr/bin/env node
'use strict';
/**
 * Load / soak runner for the Bingo server.
 *
 *   npm run load -- --rooms 50 --duration 300 --speed realistic
 *   node scripts/load/run.js --rooms 200 --duration 300 --speed max --state-dir <dir>
 *   node scripts/load/run.js --rooms 50 --duration 1500 --soak      (abandon + TTL scenarios)
 *   node scripts/load/run.js --rooms 8 --duration 90 --fast-timers  (smoke)
 *   --accounts 1100   make sure at least this many bot accounts (player files) exist
 *   --patch-byid      measure the suggested userStore.byId fix (harness monkeypatch)
 *   --inject-stall T1,T2:MS  block the server's event loop for MS ms at T1, T2 s uptime (fault injection)
 *
 * What it does:
 *   1. Seeds the admin into a private players dir (state dir), then boots the
 *      compiled server through harness.js on --port (default 3200) with
 *      NODE_ENV=production and a persisted JWT secret.
 *   2. Logs in as admin (handles a forced password change), creates the bot
 *      accounts through POST /api/admin/users and caches their tokens.
 *      Login limits only count failures and a success resets them, so legit
 *      logins are never blocked; caching remember-me tokens just keeps setup
 *      fast (bcrypt) across runs.
 *   3. Checks the rate limits (event flood, join flood, password guessing).
 *   4. Forks bot workers (worker.js) that play parties of 2-8 bots until the
 *      run ends, while it samples the server (CPU, RSS, heap, loop delay,
 *      live timers/handles, party store) every few seconds.
 *   5. Waits for every room to close, then checks: party store empty, timers
 *      back to baseline, exactly one history entry per player per finished
 *      game, no server errors, no anomalies seen by the bots.
 *
 * Writes timeline.jsonl, summary.json, summary.md and server.log to
 * <state-dir>/runs/<label>/. Exit code 0 = every check passed.
 */
const { fork, spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io } = require('socket.io-client');
const { Hist } = require('./hist');

const SERVER_DIR = path.join(__dirname, '..', '..');
const DIST = path.join(SERVER_DIR, 'dist', 'server', 'src'); // the build also compiles ../shared
const SOCKET_PATH = '/bingo/socket.io';
const RATE_LIMIT_ERROR = 'Too many requests. Slow down.';

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    rooms: 50,
    duration: 300,
    speed: 'realistic',
    scenarios: 'all',
    port: 3200,
    metricsPort: 0,
    workers: 0,
    stateDir: path.join(os.tmpdir(), 'bingo-load'),
    fastTimers: false,
    gcEvery: 120,
    label: '',
    soak: false,
    allowTtl: false,
    allowAbandon: true,
    minPartyMs: 20_000,
    rampSec: 15,
    keepHistory: false,
    skipRateLimit: false,
    sampleSec: 5,
    accounts: 0,
    patchById: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    switch (arg) {
      case '--rooms': opts.rooms = Number(next()); break;
      case '--duration': opts.duration = Number(next()); break;
      case '--speed': opts.speed = next(); break;
      case '--scenarios': opts.scenarios = next(); break;
      case '--port': opts.port = Number(next()); break;
      case '--metrics-port': opts.metricsPort = Number(next()); break;
      case '--workers': opts.workers = Number(next()); break;
      case '--state-dir': opts.stateDir = path.resolve(next()); break;
      case '--fast-timers': opts.fastTimers = true; break;
      case '--gc-every': opts.gcEvery = Number(next()); break;
      case '--label': opts.label = next(); break;
      case '--soak': opts.soak = true; opts.allowTtl = true; break;
      case '--allow-ttl': opts.allowTtl = true; break;
      case '--no-abandon': opts.allowAbandon = false; break;
      case '--min-party-ms': opts.minPartyMs = Number(next()); break;
      case '--ramp': opts.rampSec = Number(next()); break;
      case '--keep-history': opts.keepHistory = true; break;
      case '--skip-rate-limit': opts.skipRateLimit = true; break;
      case '--sample': opts.sampleSec = Number(next()); break;
      case '--accounts': opts.accounts = Number(next()); break;
      case '--patch-byid': opts.patchById = true; break;
      case '--inject-stall': opts.injectStall = next(); break;
      default:
        throw new Error(`Unknown option ${arg}`);
    }
  }
  if (!['realistic', 'max', 'mixed'].includes(opts.speed)) throw new Error('--speed must be realistic, max or mixed');
  if ([3000, 4200, 3100, 4300, 4011].includes(opts.port)) throw new Error(`Port ${opts.port} is reserved for other work; pick another`);
  if (!opts.metricsPort) opts.metricsPort = opts.port + 1;
  if (!opts.workers) opts.workers = Math.max(1, Math.ceil(opts.rooms / 25));
  if (!opts.label) opts.label = `${opts.rooms}r-${opts.speed}${opts.soak ? '-soak' : ''}${opts.fastTimers ? '-fast' : ''}${opts.patchById ? '-patched' : ''}`;
  return opts;
}

const FAST_TIMING = {
  disconnectGraceMs: 10_000,
  heartbeatTimeoutMs: 6_000,
  turnTimeoutMs: 8_000,
  awayTurnDelayMs: 1_500,
  abandonedGameMs: 20_000,
  finishedPartyTtlMs: 15_000,
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (b) => Math.round((b / 1048576) * 10) / 10;
const r1 = (n) => (n == null || Number.isNaN(n) ? n : Math.round(n * 10) / 10);
const r2 = (n) => (n == null || Number.isNaN(n) ? n : Math.round(n * 100) / 100);

function log(line) {
  process.stdout.write(`[run ${new Date().toISOString().slice(11, 19)}] ${line}\n`);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

function addTo(target, source) {
  for (const [k, v] of Object.entries(source || {})) target[k] = (target[k] || 0) + v;
  return target;
}

function sumOf(obj) {
  return Object.values(obj || {}).reduce((a, b) => a + b, 0);
}

function jwtExp(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp * 1000;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
class Api {
  constructor(base) {
    this.base = base;
  }
  async req(method, url, body, token) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(this.base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null;
    try {
      data = await res.json();
    } catch {}
    return { status: res.status, data };
  }
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
/** Logs in; if the account must change its password first, changes it and returns the new token. */
async function login(api, username, password, creds) {
  const t0 = performance.now();
  const res = await api.req('POST', '/api/auth/login', { username, password, remember: true });
  const ms = performance.now() - t0;
  if (res.status !== 200) return { status: res.status, error: res.data && res.data.error, ms };
  let { token, user } = res.data;
  if (user && user.mustChangePassword) {
    const newPassword = `${password}-c${crypto.randomBytes(3).toString('hex')}`;
    const ch = await api.req('POST', '/api/auth/change-password', { currentPassword: password, newPassword }, token);
    if (ch.status !== 200) throw new Error(`change-password for ${username} failed: ${ch.status} ${JSON.stringify(ch.data)}`);
    token = ch.data.token;
    password = newPassword;
    if (creds) creds.passwordChanges = (creds.passwordChanges || 0) + 1;
  }
  return { status: 200, token, user, password, ms };
}

function slotSize(index) {
  return 2 + (index % 7);
}

async function ensureAccounts(api, opts, secrets, cacheFile, needed) {
  const cache = readJson(cacheFile, {});
  const save = () => writeJson(cacheFile, cache);
  const info = { created: 0, cachedValid: 0, relogged: 0, passwordChanges: 0 };

  // Admin.
  let admin = cache.admin;
  if (!admin || jwtExp(admin.token) < Date.now() + 3600_000 || (await api.req('GET', '/api/admin/users', undefined, admin.token)).status !== 200) {
    const res = await login(api, 'admin', secrets.adminPassword, info);
    if (res.status !== 200) throw new Error(`admin login failed: ${res.status} ${JSON.stringify(res.error)}`);
    if (res.password !== secrets.adminPassword) {
      secrets.adminPassword = res.password;
      writeJson(path.join(opts.stateDir, 'secrets.json'), secrets);
    }
    admin = cache.admin = { token: res.token };
    save();
  }

  const list = await api.req('GET', '/api/admin/users', undefined, admin.token);
  if (list.status !== 200) throw new Error(`list users failed: ${list.status}`);
  const existing = new Map(list.data.users.map((u) => [u.username, u]));

  const missing = needed.filter((name) => !existing.has(name));
  if (missing.length) log(`creating ${missing.length} accounts`);
  await pool(missing, 8, async (username) => {
    const res = await api.req('POST', '/api/admin/users', { username, password: secrets.userPassword, displayName: username.replace('load_', 'Bot ') }, admin.token);
    if (res.status !== 200) throw new Error(`create ${username} failed: ${res.status} ${JSON.stringify(res.data)}`);
    existing.set(username, res.data.user);
    delete cache[username];
    info.created += 1;
  });

  // Tokens: reuse cached remember-me tokens that still work, log in otherwise.
  const accounts = {};
  await pool(needed, 16, async (username) => {
    const cached = cache[username];
    if (cached && jwtExp(cached.token) > Date.now() + 3600_000) {
      const check = await api.req('GET', `/api/players/${username}`, undefined, cached.token);
      if (check.status === 200) {
        accounts[username] = { id: existing.get(username).id, username, token: cached.token };
        info.cachedValid += 1;
        return;
      }
    }
    const password = (cached && cached.password) || secrets.userPassword;
    const res = await login(api, username, password, info);
    if (res.status !== 200) throw new Error(`login ${username} failed: ${res.status} ${JSON.stringify(res.error)}`);
    cache[username] = { token: res.token, password: res.password };
    accounts[username] = { id: existing.get(username).id, username, token: res.token };
    info.relogged += 1;
  });
  save();
  return { accounts, adminToken: admin.token, info, cache };
}

/** A burst of real logins with the right password, to time bcrypt under concurrency and show legit logins never hit the limiter. */
async function loginBurst(api, usernames, cache, secrets) {
  const hist = new Hist();
  const statuses = {};
  await pool(usernames, 50, async (username) => {
    const password = (cache[username] && cache[username].password) || secrets.userPassword;
    const res = await login(api, username, password);
    statuses[res.status] = (statuses[res.status] || 0) + 1;
    hist.add(res.ms);
    if (res.status === 200 && cache[username]) cache[username].token = res.token;
  });
  return { n: usernames.length, statuses, latency: hist.summary() };
}

// ---------------------------------------------------------------------------
// Rate-limit checks
// ---------------------------------------------------------------------------
function connectSocket(url, token) {
  return new Promise((resolve, reject) => {
    const socket = io(url, { path: SOCKET_PATH, transports: ['websocket'], reconnection: false, auth: { token, deviceId: crypto.randomUUID() } });
    const timer = setTimeout(() => reject(new Error('connect timeout')), 10_000);
    socket.once('session:ready', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => socket.timeout(5_000).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: '__timeout' } : res)));
}

async function rateLimitChecks(api, url, account, rlPassword) {
  const out = {};
  const socket = await connectSocket(url, account.token);
  try {
    // Event flood: 60 events at once against a 20-burst / 20-per-second bucket.
    const flood = await Promise.all(Array.from({ length: 60 }, () => emitAck(socket, 'game:call', { roomCode: 'ZZZZZ', number: 1 })));
    const limited = flood.filter((r) => r && r.error === RATE_LIMIT_ERROR).length;
    const timeouts = flood.filter((r) => r && r.error === '__timeout').length;
    out.eventFlood = { sent: 60, rateLimited: limited, timeouts, pass: limited >= 30 && limited <= 40 && timeouts === 0 };

    // Join flood: 8 joins of a room that doesn't exist, 5-burst per account.
    await sleep(2_000);
    const joins = [];
    for (let i = 0; i < 8; i++) joins.push(await emitAck(socket, 'party:join', { roomCode: 'ZZZZZ' }));
    const joinLimited = joins.filter((r) => r && r.error === RATE_LIMIT_ERROR).length;
    out.joinFlood = { sent: 8, rateLimited: joinLimited, errors: [...new Set(joins.map((r) => r && r.error))], pass: joinLimited === 3 };

    // After the flood the same socket can still play: a party:create goes through once the bucket refills.
    await sleep(1_500);
    const create = await emitAck(socket, 'party:create', { maxPlayers: 2 });
    out.recoverAfterFlood = { ok: !!(create && create.ok), pass: !!(create && create.ok) };
    if (create && create.ok) await emitAck(socket, 'party:leave', { roomCode: create.roomCode });
  } finally {
    socket.disconnect();
  }

  // Password guessing: 10 failures per IP+username per 15 minutes, then 429.
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    const res = await api.req('POST', '/api/auth/login', { username: account.username, password: `wrong-password-${i}` });
    statuses.push(res.status);
  }
  const right = await api.req('POST', '/api/auth/login', { username: account.username, password: rlPassword });
  out.loginGuessing = {
    statuses,
    rightPasswordAfterLockout: right.status,
    pass: statuses.slice(0, 10).every((s) => s === 401) && statuses[10] === 429 && right.status === 429,
  };
  return out;
}

// ---------------------------------------------------------------------------
// Server process
// ---------------------------------------------------------------------------
function seedAdmin(opts, secrets, playersDir) {
  const env = { ...process.env, BINGO_PLAYERS_DIR: playersDir, SEED_ADMIN_PASSWORD: secrets.adminPassword, SEED_PLAYER_PASSWORD: secrets.userPassword };
  delete env.NODE_ENV;
  const res = spawnSync(process.execPath, [path.join(DIST, 'db', 'seed.js')], { cwd: SERVER_DIR, env, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`seed failed: ${res.stderr || res.stdout}`);
}

/** Starts every run from empty bot histories and zero totals, so the history check can compare exact counts. */
function resetBotHistories(playersDir) {
  let reset = 0;
  for (const file of fs.readdirSync(playersDir)) {
    if (!file.startsWith('load_') || !file.endsWith('.json')) continue;
    const full = path.join(playersDir, file);
    const user = readJson(full, null);
    if (user && ((user.games && user.games.length) || user.gamesPlayed || user.gamesWon)) {
      user.games = [];
      user.gamesPlayed = 0;
      user.gamesWon = 0;
      fs.writeFileSync(full, JSON.stringify(user, null, 2));
      reset += 1;
    }
  }
  return reset;
}

/** The server keeps only the newest games per player while totals keep counting. A dist from before the cap has no limit. */
function historyLimit() {
  const { GAME_HISTORY_LIMIT } = require(path.join(DIST, 'db', 'userStore.js'));
  return typeof GAME_HISTORY_LIMIT === 'number' ? GAME_HISTORY_LIMIT : Infinity;
}

/** Per player: the played total must equal the expected count, and the stored list must hold min(expected, cap) entries. */
function historyCounts(user, expected, cap) {
  const games = (user && user.games) || [];
  const played = user && typeof user.gamesPlayed === 'number' ? user.gamesPlayed : games.length;
  return { games, played, listed: games.length, ok: played === expected && games.length === Math.min(expected, cap) };
}

function readHistories(playersDir) {
  const byId = new Map();
  for (const file of fs.readdirSync(playersDir)) {
    if (!file.endsWith('.json')) continue;
    const user = readJson(path.join(playersDir, file), null);
    if (user) byId.set(user.id, user);
  }
  return byId;
}

function startHarness(opts, secrets, playersDir, runDir) {
  const logFd = fs.openSync(path.join(runDir, 'server.log'), 'a');
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(opts.port),
    METRICS_PORT: String(opts.metricsPort),
    JWT_SECRET: secrets.jwtSecret,
    BINGO_PLAYERS_DIR: playersDir,
    LOAD_SNAPSHOT_DIR: runDir,
  };
  if (opts.injectStall) env.LOAD_STALL = opts.injectStall;
  else delete env.LOAD_STALL;
  if (opts.patchById) env.LOAD_PATCH_BYID = '1';
  else delete env.LOAD_PATCH_BYID;
  if (opts.fastTimers) env.LOAD_TIMING = JSON.stringify(FAST_TIMING);
  else delete env.LOAD_TIMING;
  const child = spawn(process.execPath, ['--expose-gc', path.join(__dirname, 'harness.js')], { cwd: SERVER_DIR, env, stdio: ['ignore', logFd, logFd] });
  child.on('exit', (code, signal) => {
    if (!child.expectedExit) log(`!! server exited unexpectedly code=${code} signal=${signal}`);
  });
  return child;
}

async function waitFor(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (err) {
      lastErr = err;
    }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}${lastErr ? `: ${lastErr.message}` : ''}`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(DIST, 'app.js'))) throw new Error('dist/ is missing: run `npm run build` first');

  fs.mkdirSync(opts.stateDir, { recursive: true });
  const playersDir = path.join(opts.stateDir, 'players');
  fs.mkdirSync(playersDir, { recursive: true });
  const runDir = path.join(opts.stateDir, 'runs', `${opts.label}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(runDir, { recursive: true });

  const secretsFile = path.join(opts.stateDir, 'secrets.json');
  const secrets = readJson(secretsFile, null) || {
    jwtSecret: crypto.randomBytes(48).toString('base64'),
    adminPassword: `adm-${crypto.randomBytes(12).toString('base64url')}`,
    userPassword: `bot-${crypto.randomBytes(12).toString('base64url')}`,
  };
  writeJson(secretsFile, secrets);

  log(`label=${opts.label} rooms=${opts.rooms} duration=${opts.duration}s speed=${opts.speed} workers=${opts.workers} port=${opts.port} runDir=${runDir}`);
  seedAdmin(opts, secrets, playersDir);
  const historiesReset = opts.keepHistory ? 0 : resetBotHistories(playersDir);

  const server = startHarness(opts, secrets, playersDir, runDir);
  const base = `http://127.0.0.1:${opts.port}`;
  const metricsBase = `http://127.0.0.1:${opts.metricsPort}`;
  const api = new Api(base);
  const metricsApi = new Api(metricsBase);
  const stopServer = () => {
    server.expectedExit = true;
    try {
      server.kill();
    } catch {}
  };
  process.on('SIGINT', () => {
    stopServer();
    process.exit(130);
  });

  try {
    await waitFor(async () => (await api.req('GET', '/api/health')).status === 200, 30_000, 'server health');
    await waitFor(async () => (await metricsApi.req('GET', '/timing')).status === 200, 10_000, 'metrics sidecar');
    const timing = (await metricsApi.req('GET', '/timing')).data;
    log(`server up, timing ${JSON.stringify(timing)}`);

    // Slots and accounts.
    const slots = [];
    let userIndex = 0;
    for (let i = 0; i < opts.rooms; i++) {
      const users = [];
      for (let j = 0; j < slotSize(i); j++) users.push(`load_u${String(userIndex++).padStart(4, '0')}`);
      slots.push({ index: i, users });
    }
    const needed = [...slots.flatMap((s) => s.users), 'load_rl'];
    // Extra idle accounts, so every load level runs against the same number of player files.
    for (let i = userIndex; i < opts.accounts; i++) needed.push(`load_u${String(i).padStart(4, '0')}`);
    const t0 = Date.now();
    const { accounts, info: accountInfo, cache } = await ensureAccounts(api, opts, secrets, path.join(opts.stateDir, 'tokens.json'), needed);
    log(`accounts ready in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${JSON.stringify(accountInfo)}`);

    const burstUsers = slots.flatMap((s) => s.users).slice(0, 50);
    // Read the metrics once before the burst so the loop-delay histogram covers the burst alone.
    await metricsApi.req('GET', '/metrics');
    const burst = await loginBurst(api, burstUsers, cache, secrets);
    const afterBurst = await metricsApi.req('GET', '/metrics');
    if (afterBurst.status === 200) burst.loopDelayMs = afterBurst.data.loopDelayMs;
    writeJson(path.join(opts.stateDir, 'tokens.json'), cache);
    for (const u of burstUsers) if (cache[u]) accounts[u].token = cache[u].token;
    log(`login burst: ${JSON.stringify(burst)}`);

    let rateLimit = null;
    if (!opts.skipRateLimit) {
      const rlPassword = (cache.load_rl && cache.load_rl.password) || secrets.userPassword;
      rateLimit = await rateLimitChecks(api, base, accounts.load_rl, rlPassword);
      log(`rate limits: ${JSON.stringify(rateLimit)}`);
    }

    // Baseline after setup, with a full GC.
    await metricsApi.req('POST', '/gc');
    const baseline = (await metricsApi.req('GET', '/metrics')).data;
    const timeline = fs.createWriteStream(path.join(runDir, 'timeline.jsonl'));
    timeline.write(JSON.stringify({ phase: 'baseline', ...baseline }) + '\n');
    log(`baseline rss=${MB(baseline.mem.rss)}MB heap=${MB(baseline.mem.heapUsed)}MB timers=${baseline.trackedTimers} resources=${JSON.stringify(baseline.resources)}`);

    // Workers.
    const rampMs = opts.rampSec * 1000;
    const startAt = Date.now();
    const endAt = startAt + rampMs + opts.duration * 1000;
    const perWorker = Array.from({ length: opts.workers }, () => []);
    slots.forEach((slot, i) => perWorker[i % opts.workers].push({ index: slot.index, users: slot.users.map((name) => accounts[name]) }));

    const expectations = [];
    const progress = new Map();
    const results = [];
    const workerLog = fs.openSync(path.join(runDir, 'workers.log'), 'a');
    const workers = perWorker.map((workerSlots, workerId) => {
      const child = fork(path.join(__dirname, 'worker.js'), [], { stdio: ['ignore', workerLog, workerLog, 'ipc'] });
      child.on('message', (msg) => {
        if (msg.type === 'expectClose') expectations.push({ ...msg, workerId });
        else if (msg.type === 'progress') progress.set(workerId, msg);
        else if (msg.type === 'result') results.push(msg);
      });
      const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
      child.send({
        type: 'start',
        cfg: {
          url: base,
          path: SOCKET_PATH,
          timing,
          endAt,
          speed: opts.speed,
          scenarios: opts.scenarios,
          minPartyMs: opts.minPartyMs,
          allowAbandon: opts.allowAbandon,
          allowLateAbandon: opts.soak,
          allowTtl: opts.allowTtl,
          rampMs,
          workerId,
          slots: workerSlots,
        },
      });
      return { child, exited };
    });

    // Sampling while the run goes on.
    const samples = [];
    const gcSamples = [];
    const closeTracking = { closed: 0, late: [], delays: new Hist() };
    const pendingClose = new Map(); // roomCode -> expectation
    let lastGc = Date.now();
    let lastPrint = 0;
    let allExited = false;
    Promise.all(workers.map((w) => w.exited)).then(() => {
      allExited = true;
    });

    const trackCloses = async () => {
      while (expectations.length) {
        const e = expectations.shift();
        pendingClose.set(e.roomCode, e);
      }
      if (!pendingClose.size) return;
      const parties = (await metricsApi.req('GET', '/parties')).data || [];
      const live = new Map(parties.map((p) => [p.roomCode, p]));
      const now = Date.now();
      for (const [code, e] of pendingClose) {
        const p = live.get(code);
        // Gone, or the code now belongs to a newer party.
        if (!p || p.createdAt > e.from) {
          closeTracking.closed += 1;
          closeTracking.delays.add(Math.max(0, now - e.deadline));
          pendingClose.delete(code);
          continue;
        }
        const slack = e.kind === 'leave' ? 5_000 : 15_000;
        if (now > e.deadline + slack && !e.flaggedLate) {
          e.flaggedLate = true;
          closeTracking.late.push({ roomCode: code, kind: e.kind, overdueMs: now - e.deadline, status: p.status, players: p.players, connected: p.connected });
        }
      }
    };

    const sampleOnce = async (phase) => {
      const m = (await metricsApi.req('GET', '/metrics')).data;
      m.phase = phase;
      m.t = Math.round((Date.now() - startAt) / 1000);
      m.botCounts = {};
      for (const p of progress.values()) addTo(m.botCounts, p.counts);
      samples.push(m);
      timeline.write(JSON.stringify(m) + '\n');
      return m;
    };

    const printSample = (m) => {
      const ps = m.parties;
      log(
        `t=${m.t}s parties=${ps.total} (setup ${ps.byStatus.setup}/play ${ps.byStatus.in_progress}/fin ${ps.byStatus.finished}) players=${ps.players} conn=${ps.connected} away=${ps.away} ` +
          `sockets=${m.sockets} cpu=${r1(m.cpuPct)}% elu=${r2(m.elu)} loopP99=${r1(m.loopDelayMs.p99)}ms rss=${MB(m.mem.rss)}MB heap=${MB(m.mem.heapUsed)}MB ` +
          `timers=${m.trackedTimers} games=${m.botCounts.gamesFinished || 0} calls=${m.botCounts.manualCalls || 0} anomalies=${sumOf([...progress.values()].reduce((a, p) => addTo(a, p.anomalies), {}))} errors=${m.errors.error}`
      );
    };

    while (!allExited) {
      await sleep(opts.sampleSec * 1000);
      const m = await sampleOnce('run');
      await trackCloses();
      if (Date.now() - lastPrint >= 30_000) {
        printSample(m);
        lastPrint = Date.now();
      }
      if (opts.gcEvery > 0 && Date.now() - lastGc >= opts.gcEvery * 1000) {
        const gc = (await metricsApi.req('POST', '/gc')).data;
        gcSamples.push({ t: Math.round((Date.now() - startAt) / 1000), heapUsed: gc.mem.heapUsed, rss: gc.mem.rss, parties: m.parties.total, sockets: m.sockets });
        timeline.write(JSON.stringify({ phase: 'gc', t: gcSamples[gcSamples.length - 1].t, mem: gc.mem }) + '\n');
        lastGc = Date.now();
      }
    }
    const runEndedAt = Date.now();
    log(`workers done after ${Math.round((runEndedAt - startAt) / 1000)}s; settling`);

    // Settle: wait for every room and socket to go away.
    while (expectations.length) pendingClose.set(expectations[0].roomCode, expectations.shift());
    const latestDeadline = Math.max(Date.now(), ...[...pendingClose.values()].map((e) => e.deadline));
    const settleLimit = Math.min(latestDeadline + 30_000, Date.now() + timing.abandonedGameMs + timing.disconnectGraceMs + 30_000);
    let settled = null;
    while (Date.now() < settleLimit) {
      const m = await sampleOnce('settle');
      await trackCloses();
      if (m.parties.total === 0 && m.sockets === 0 && m.engineClients === 0) {
        settled = m;
        break;
      }
      await sleep(2_000);
    }
    const settleMs = Date.now() - runEndedAt;
    log(`settle ${settled ? 'done' : 'TIMED OUT'} in ${Math.round(settleMs / 1000)}s`);
    await sleep(3_000); // let one more watchdog tick and any just-cleared timers go
    await metricsApi.req('POST', '/gc');
    const final = (await metricsApi.req('GET', '/metrics')).data;
    timeline.write(JSON.stringify({ phase: 'final', ...final }) + '\n');
    const leftParties = (await metricsApi.req('GET', '/parties')).data;
    const errors = (await metricsApi.req('GET', '/errors')).data;
    const invariantsRes = await metricsApi.req('GET', '/invariants');
    const invariants = invariantsRes.data && typeof invariantsRes.data.count === 'number' ? invariantsRes.data : null;
    timeline.end();

    // Merge worker stats.
    const merged = { ack: {}, hists: {}, ackBySpeed: { realistic: new Hist(), max: new Hist() }, counts: {}, errors: {}, races: {}, rateLimitedLegit: {}, anomalies: {}, anomalyDetails: [], errorDetails: [], scenarios: {}, expectedHistory: {}, workerLoop: [] };
    for (const { stats } of results) {
      for (const [k, h] of Object.entries(stats.ack)) (merged.ack[k] = merged.ack[k] || new Hist()).merge(Hist.from(h));
      for (const [k, h] of Object.entries(stats.hists)) (merged.hists[k] = merged.hists[k] || new Hist()).merge(Hist.from(h));
      merged.ackBySpeed.realistic.merge(Hist.from(stats.ackBySpeed.realistic));
      merged.ackBySpeed.max.merge(Hist.from(stats.ackBySpeed.max));
      for (const key of ['counts', 'errors', 'races', 'rateLimitedLegit', 'anomalies', 'scenarios', 'expectedHistory']) addTo(merged[key], stats[key]);
      merged.anomalyDetails.push(...stats.anomalyDetails);
      merged.errorDetails.push(...(stats.errorDetails || []));
      merged.workerLoop.push(stats.workerLoop);
    }

    // History check: exactly one record per player per finished game (and per quit/kick).
    const histories = readHistories(playersDir);
    const cap = historyLimit();
    const history = { expected: 0, actual: 0, cap, capped: 0, mismatches: [], duplicates: [] };
    for (const slot of slots) {
      for (const name of slot.users) {
        const user = histories.get(accounts[name].id);
        const expected = merged.expectedHistory[accounts[name].id] || 0;
        const { games, played, listed, ok } = historyCounts(user, expected, cap);
        history.expected += expected;
        history.actual += played;
        if (expected > cap) history.capped += 1;
        if (!ok && history.mismatches.length < 20) history.mismatches.push({ username: name, expected, actual: played, listed });
        const seen = new Set();
        for (const g of games) {
          const key = `${g.roomCode}|${g.playedAt}`;
          if (seen.has(key) && history.duplicates.length < 20) history.duplicates.push({ username: name, ...g });
          seen.add(key);
        }
      }
    }
    if (history.mismatches.length || history.duplicates.length) {
      // Keep the evidence: the next run resets bot histories.
      const names = new Set([...history.mismatches, ...history.duplicates].map((m) => m.username));
      const dump = {};
      for (const name of names) {
        const user = histories.get(accounts[name].id);
        dump[name] = { id: accounts[name].id, expected: merged.expectedHistory[accounts[name].id] || 0, games: (user && user.games) || [] };
      }
      writeJson(path.join(runDir, 'history-mismatch.json'), dump);
    }
    if (history.mismatches.length) history.mismatchCount = slots.flatMap((s) => s.users).filter((n) => !historyCounts(histories.get(accounts[n].id), merged.expectedHistory[accounts[n].id] || 0, cap).ok).length;

    // Timers/handles after everything closed, against the baseline.
    const resourceDelta = {};
    for (const k of new Set([...Object.keys(baseline.resources), ...Object.keys(final.resources)])) {
      const d = (final.resources[k] || 0) - (baseline.resources[k] || 0);
      if (d) resourceDelta[k] = d;
    }

    const runSamples = samples.filter((s) => s.phase === 'run' && s.t > opts.rampSec + 10);
    const peak = (fn) => (runSamples.length ? Math.max(...runSamples.map(fn)) : null);
    const avg = (fn) => (runSamples.length ? runSamples.reduce((a, s) => a + fn(s), 0) / runSamples.length : null);
    const fin = merged.counts.gamesFinished || 0;
    const runSec = (runEndedAt - startAt) / 1000;
    const storeRecord = final.userStore.recordGame;

    const summary = {
      label: opts.label,
      opts,
      timing,
      startedAt: new Date(startAt).toISOString(),
      runSec: r1(runSec),
      settleSec: r1(settleMs / 1000),
      accounts: { bots: slots.reduce((a, s) => a + s.users.length, 0), playerFiles: fs.readdirSync(playersDir).filter((f) => f.endsWith('.json')).length, ...accountInfo, historiesReset },
      patchById: opts.patchById,
      loginBurst: burst,
      rateLimit,
      load: {
        peakParties: peak((s) => s.parties.total),
        peakSockets: peak((s) => s.sockets),
        gamesFinished: fin,
        gamesPerMin: r1((fin / runSec) * 60),
        callsPerSec: r1(((merged.counts.manualCalls || 0) + (merged.counts.autoCalls || 0)) / runSec),
        acks: merged.counts.acks || 0,
        acksPerSec: r1((merged.counts.acks || 0) / runSec),
        statesPerSec: r1((merged.counts.statesReceived || 0) / runSec),
      },
      latency: {
        ackAll: merged.hists.ackAll && merged.hists.ackAll.summary(),
        ackRealistic: merged.ackBySpeed.realistic.summary(),
        ackMax: merged.ackBySpeed.max.summary(),
        ackByEvent: Object.fromEntries(Object.entries(merged.ack).map(([k, h]) => [k, h.summary()])),
        fanout: merged.hists.fanout && merged.hists.fanout.summary(),
        fanoutLastRecipient: merged.hists.fanoutLast && merged.hists.fanoutLast.summary(),
        fanoutSpread: merged.hists.fanoutSpread && merged.hists.fanoutSpread.summary(),
        connect: merged.hists.connectMs && merged.hists.connectMs.summary(),
        awayAutoCallDelay: merged.hists.awayAutoDelay && merged.hists.awayAutoDelay.summary(),
        awayFlip: merged.hists.awayFlip && merged.hists.awayFlip.summary(),
        staleDetect: merged.hists.staleDetect && merged.hists.staleDetect.summary(),
        setupDropRemoval: merged.hists.setupDropRemoval && merged.hists.setupDropRemoval.summary(),
        ttlClose: merged.hists.ttlClose && merged.hists.ttlClose.summary(),
        roomCloseAfterDeadline: closeTracking.delays.summary(),
      },
      server: {
        cpuPctAvg: r1(avg((s) => s.cpuPct)),
        cpuPctPeak: r1(peak((s) => s.cpuPct)),
        eluAvg: r2(avg((s) => s.elu)),
        eluPeak: r2(peak((s) => s.elu)),
        loopDelayP99Peak: r1(peak((s) => s.loopDelayMs.p99)),
        loopDelayMaxPeak: r1(peak((s) => s.loopDelayMs.max)),
        rssPeakMB: MB(peak((s) => s.mem.rss) || 0),
        heapPeakMB: MB(peak((s) => s.mem.heapUsed) || 0),
        baseline: { rssMB: MB(baseline.mem.rss), heapMB: MB(baseline.mem.heapUsed), trackedTimers: baseline.trackedTimers, resources: baseline.resources },
        final: { rssMB: MB(final.mem.rss), heapMB: MB(final.mem.heapUsed), trackedTimers: final.trackedTimers, timerLabels: final.timerLabels, resources: final.resources },
        resourceDelta,
        heapAfterGc: gcSamples.map((g) => ({ t: g.t, heapMB: MB(g.heapUsed), rssMB: MB(g.rss), parties: g.parties, sockets: g.sockets })),
        userStore: final.userStore,
        recordGameAvgMs: storeRecord && storeRecord.calls ? r2(storeRecord.totalMs / storeRecord.calls) : null,
      },
      cleanup: {
        partiesLeft: leftParties.length,
        leftParties: leftParties.slice(0, 20),
        socketsLeft: final.sockets,
        engineClientsLeft: final.engineClients,
        closesTracked: closeTracking.closed,
        lateCloses: closeTracking.late.slice(0, 20),
        lateCloseCount: closeTracking.late.length,
        stillPendingAtEnd: [...pendingClose.values()].map((e) => ({ roomCode: e.roomCode, kind: e.kind, overdueMs: Date.now() - e.deadline })).slice(0, 20),
      },
      history,
      bots: {
        counts: merged.counts,
        scenarios: merged.scenarios,
        errors: merged.errors,
        errorDetails: merged.errorDetails.slice(0, 40),
        races: merged.races,
        rateLimitedLegit: merged.rateLimitedLegit,
        anomalies: merged.anomalies,
        anomalyDetails: merged.anomalyDetails.slice(0, 60),
        workerLoop: merged.workerLoop,
        workersReported: results.length,
        workersStarted: workers.length,
      },
      serverErrors: { errorCount: errors.errorCount, warnCount: errors.warnCount, lines: errors.lines.slice(-40) },
      invariants,
      // Stalls before the baseline come from the runner's own setup (the concurrent login burst is
      // bcryptjs on the main thread), not from play, so they are reported but not judged.
      stalls: final.stalls ? { ...final.stalls, duringSetup: (baseline.stalls && baseline.stalls.count) || 0, duringPlay: final.stalls.count - ((baseline.stalls && baseline.stalls.count) || 0) } : null,
    };

    const checks = [
      ['all workers reported', results.length === workers.length],
      ['no bot anomalies (dupes, missed calls, turn order, winners, presence)', sumOf(merged.anomalies) === 0],
      ['no ack timeouts', !merged.anomalies['ack-timeout']],
      ['no unexpected ack errors', sumOf(merged.errors) === 0],
      ['legit play never rate-limited', sumOf(merged.rateLimitedLegit) === 0],
      ['history: one entry per player per finished game', history.mismatches.length === 0 && history.expected > 0],
      ['history: no duplicate entries', history.duplicates.length === 0],
      ['party store empty after run', leftParties.length === 0],
      ['no sockets left', final.sockets === 0 && final.engineClients === 0],
      ['rooms closed on time (abandon/grace/TTL/leave)', closeTracking.late.length === 0 && pendingClose.size === 0],
      ['timers back to baseline', final.trackedTimers == null || final.trackedTimers <= baseline.trackedTimers],
      ['no server errors or warnings logged', errors.errorCount === 0 && errors.warnCount === 0],
      ['server stayed up', server.exitCode === null],
      ['server invariant: at most one live party per user', !invariants || invariants.count === 0],
      ['no event-loop stall over 1 s during play', !final.stalls || final.stalls.count - ((baseline.stalls && baseline.stalls.count) || 0) === 0],
    ];
    if (rateLimit) {
      checks.push(['event flood rate-limited (20 burst)', rateLimit.eventFlood.pass]);
      checks.push(['join flood rate-limited (5 burst)', rateLimit.joinFlood.pass]);
      checks.push(['socket usable after flood', rateLimit.recoverAfterFlood.pass]);
      checks.push(['password guessing locked after 10 failures', rateLimit.loginGuessing.pass]);
    }
    checks.push(['legit login burst never limited', burst.statuses['200'] === burst.n]);
    summary.checks = checks.map(([name, pass]) => ({ name, pass }));
    summary.pass = checks.every(([, pass]) => pass);

    writeJson(path.join(runDir, 'summary.json'), summary);
    fs.writeFileSync(path.join(runDir, 'summary.md'), renderMarkdown(summary));
    log(`summary: ${path.join(runDir, 'summary.md')}`);
    for (const c of summary.checks) if (!c.pass) log(`FAIL ${c.name}`);
    log(renderRow(summary));
    log(summary.pass ? 'PASS' : 'FAIL');
    return summary.pass ? 0 : 1;
  } finally {
    stopServer();
  }
}

function fmtH(h) {
  if (!h || !h.n) return '-';
  return `${r1(h.p50)} / ${r1(h.p95)} / ${r1(h.p99)} (max ${r1(h.max)})`;
}

function renderRow(s) {
  return [
    s.label,
    `peak parties ${s.load.peakParties}`,
    `sockets ${s.load.peakSockets}`,
    `games ${s.load.gamesFinished}`,
    `ack p50/p95/p99 ${fmtH(s.latency.ackAll)}`,
    `fanout ${fmtH(s.latency.fanout)}`,
    `cpu avg/peak ${s.server.cpuPctAvg}/${s.server.cpuPctPeak}%`,
    `loopP99 peak ${s.server.loopDelayP99Peak}ms`,
    `rss peak ${s.server.rssPeakMB}MB`,
    `heap peak ${s.server.heapPeakMB}MB`,
    `timers ${s.server.baseline.trackedTimers}->${s.server.final.trackedTimers}`,
    `parties left ${s.cleanup.partiesLeft}`,
  ].join(' | ');
}

function renderMarkdown(s) {
  const lines = [];
  lines.push(`# Load run ${s.label}`, '');
  lines.push(`Started ${s.startedAt}, ran ${s.runSec}s, settled in ${s.settleSec}s. Result: **${s.pass ? 'PASS' : 'FAIL'}**`, '');
  lines.push('| Metric | Value |', '|---|---|');
  const rows = [
    ['Rooms (slots) / bots / player files', `${s.opts.rooms} / ${s.accounts.bots} / ${s.accounts.playerFiles}`],
    ['userStore.byId', s.patchById ? 'PATCHED (index, harness only)' : 'as shipped (full scan)'],
    ['Speed / scenarios', `${s.opts.speed} / ${s.opts.scenarios}${s.opts.soak ? ' (soak)' : ''}`],
    ['Peak parties / sockets', `${s.load.peakParties} / ${s.load.peakSockets}`],
    ['Games finished (per min)', `${s.load.gamesFinished} (${s.load.gamesPerMin})`],
    ['Calls/s, acks/s, states/s received', `${s.load.callsPerSec}, ${s.load.acksPerSec}, ${s.load.statesPerSec}`],
    ['Ack ms p50 / p95 / p99 (all)', fmtH(s.latency.ackAll)],
    ['Ack ms realistic', fmtH(s.latency.ackRealistic)],
    ['Ack ms max speed', fmtH(s.latency.ackMax)],
    ['game:call ack ms', fmtH(s.latency.ackByEvent['game:call'])],
    ['Fan-out ms (call.at -> each recipient)', fmtH(s.latency.fanout)],
    ['Fan-out ms (call.at -> last recipient)', fmtH(s.latency.fanoutLastRecipient)],
    ['Away auto-call delay ms', fmtH(s.latency.awayAutoCallDelay)],
    ['Stale heartbeat detection ms', fmtH(s.latency.staleDetect)],
    ['Server CPU % avg / peak', `${s.server.cpuPctAvg} / ${s.server.cpuPctPeak}`],
    ['Event-loop utilisation avg / peak', `${s.server.eluAvg} / ${s.server.eluPeak}`],
    ['Loop delay p99 peak / max peak ms', `${s.server.loopDelayP99Peak} / ${s.server.loopDelayMaxPeak}`],
    ['RSS MB baseline / peak / final', `${s.server.baseline.rssMB} / ${s.server.rssPeakMB} / ${s.server.final.rssMB}`],
    ['Heap MB baseline / peak / final (after GC)', `${s.server.baseline.heapMB} / ${s.server.heapPeakMB} / ${s.server.final.heapMB}`],
    ['Tracked timers baseline -> final', `${s.server.baseline.trackedTimers} -> ${s.server.final.trackedTimers}`],
    ['Active resources delta', JSON.stringify(s.server.resourceDelta)],
    ['userStore.recordGame calls / avg ms / max ms', s.server.userStore.recordGame ? `${s.server.userStore.recordGame.calls} / ${s.server.recordGameAvgMs} / ${r1(s.server.userStore.recordGame.maxMs)}` : '-'],
    ['Parties / sockets left after settle', `${s.cleanup.partiesLeft} / ${s.cleanup.socketsLeft}`],
    ['History expected / actual records', `${s.history.expected} / ${s.history.actual}${s.history.capped ? ` (${s.history.capped} players past the ${s.history.cap}-game list cap; checked by total)` : ''}`],
    ['Login burst (50) ms', fmtH(s.loginBurst.latency)],
    ['Login burst loop delay max ms', s.loginBurst.loopDelayMs ? r1(s.loginBurst.loopDelayMs.max) : 'n/a'],
  ];
  for (const [k, v] of rows) lines.push(`| ${k} | ${v} |`);
  lines.push('', '## Checks', '');
  for (const c of s.checks) lines.push(`- [${c.pass ? 'x' : ' '}] ${c.name}`);
  lines.push('', '## Bot counters', '', '```', JSON.stringify(s.bots.counts, null, 1), '```');
  lines.push('', '## Scenarios', '', '```', JSON.stringify(s.bots.scenarios, null, 1), '```');
  if (Object.keys(s.bots.anomalies).length) lines.push('', '## Anomalies', '', '```', JSON.stringify(s.bots.anomalyDetails, null, 1), '```');
  if (Object.keys(s.bots.errors).length) lines.push('', '## Ack errors', '', '```', JSON.stringify(s.bots.errors, null, 1), '```');
  if (s.history.mismatches.length || s.history.duplicates.length) lines.push('', '## History problems', '', '```', JSON.stringify({ mismatches: s.history.mismatches, duplicates: s.history.duplicates }, null, 1), '```');
  if (s.cleanup.lateCloseCount || s.cleanup.partiesLeft) lines.push('', '## Cleanup problems', '', '```', JSON.stringify(s.cleanup, null, 1), '```');
  if (s.serverErrors.errorCount || s.serverErrors.warnCount) lines.push('', '## Server log errors', '', '```', s.serverErrors.lines.join('\n'), '```');
  if (s.invariants && s.invariants.count) lines.push('', '## Server invariant violations', '', '```', JSON.stringify(s.invariants.violations, null, 1), '```');
  if (s.stalls && s.stalls.count) lines.push('', `## Event-loop stalls over 1 s: ${s.stalls.duringPlay} during play, ${s.stalls.duringSetup} during setup (max ${s.stalls.maxMs} ms)`, '', '```', JSON.stringify(s.stalls.list), '```');
  lines.push('', '## Heap after forced GC over time', '', '| t (s) | heap MB | RSS MB | parties | sockets |', '|---|---|---|---|---|');
  for (const g of s.server.heapAfterGc) lines.push(`| ${g.t} | ${g.heapMB} | ${g.rssMB} | ${g.parties} | ${g.sockets} |`);
  lines.push('');
  return lines.join('\n');
}

main().then(
  (code) => process.exit(code),
  (err) => {
    log(`fatal: ${err && err.stack ? err.stack : err}`);
    process.exit(2);
  }
);

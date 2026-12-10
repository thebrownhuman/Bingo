'use strict';
/**
 * Bot worker, forked by run.js. Owns a set of "slots": a slot is a fixed
 * group of 2-8 accounts that keeps opening parties until the run ends. Every
 * party plays one scenario (plain, quit, kick, end game, drops, away
 * auto-calls, host migration, abandoned room, ...), then tears down.
 *
 * Every bot checks each `state` it receives (no duplicate numbers, calls only
 * ever grow, the caller was the player whose turn it was, no state skipped
 * while connected). One bot per party is the observer: it keeps the history
 * ledger (who should get a game record), learns the turn cycle, re-checks
 * winners and line counts against the real boards, and checks presence and
 * host migration.
 */
const crypto = require('crypto');
const { performance, monitorEventLoopDelay } = require('perf_hooks');
const { io } = require('socket.io-client');
const { Hist } = require('./hist');

const RATE_LIMIT_ERROR = 'Too many requests. Slow down.';
const RACE_ERRORS = new Set(['Not your turn.', 'That number was already called.', 'Game is not in progress.']);
/** Client-side pacing, under the server's 20 burst / 20 per second per connection. */
const PACE_RATE = 15;
const PACE_BURST = 15;
const HEARTBEAT_MS = 2_000;

/** First-cycle order, so every scenario runs at least once per ~12 slots. */
const SCENARIO_ORDER = ['plain', 'quit', 'kick-game', 'end', 'drop-away', 'host-migrate', 'kick-setup', 'short-drop', 'stale-drop', 'setup-drop', 'abandon', 'plain'];
const LATER_WEIGHTS = { plain: 40, quit: 10, 'kick-game': 10, end: 10, 'kick-setup': 5, 'short-drop': 7, 'drop-away': 6, 'stale-drop': 4, 'host-migrate': 6, 'setup-drop': 2 };
/** Scenarios that wait on real presence timers, so they always play at human pace. */
const SLOW_SCENARIOS = new Set(['short-drop', 'drop-away', 'stale-drop', 'host-migrate', 'setup-drop', 'abandon']);
/** Scenarios that act on the last bot, so the observer must be someone else. */
const VICTIM_SCENARIOS = new Set(['quit', 'kick-game', 'kick-setup', 'short-drop', 'drop-away', 'stale-drop', 'setup-drop']);

let cfg = null;
const workerLoop = monitorEventLoopDelay({ resolution: 10 });
workerLoop.enable();

const stats = {
  ack: new Map(),
  ackAll: new Hist(),
  ackBySpeed: { realistic: new Hist(), max: new Hist() },
  connectMs: new Hist(),
  fanout: new Hist(),
  fanoutLast: new Hist(),
  fanoutSpread: new Hist(),
  awayAutoDelay: new Hist(),
  awayFlip: new Hist(),
  staleDetect: new Hist(),
  setupDropRemoval: new Hist(),
  ttlClose: new Hist(),
  counts: {},
  errors: {},
  races: {},
  rateLimitedLegit: {},
  anomalies: {},
  anomalyDetails: [],
  errorDetails: [],
  scenarios: {},
  expectedHistory: {},
};

function inc(obj, key, n = 1) {
  obj[key] = (obj[key] || 0) + n;
}
function anomaly(type, detail) {
  inc(stats.anomalies, type);
  if (stats.anomalyDetails.filter((a) => a.type === type).length < 8) {
    stats.anomalyDetails.push({ type, detail: String(detail).slice(0, 600), at: new Date().toISOString() });
  }
}
/** Context for an unexpected ack error, so a run report can tell a server bug from a bot race. */
function errorDetail(event, error, bot) {
  if (stats.errorDetails.length >= 40) return;
  const room = bot.room;
  const s = bot.state;
  stats.errorDetails.push({
    event,
    error,
    bot: bot.name,
    role: room ? (room.victim === bot ? 'victim' : room.observer === bot ? 'observer' : 'player') : 'none',
    scenario: room && room.plan ? room.plan.scenario : null,
    room: room ? room.code : null,
    stateRoom: s ? s.roomCode : null,
    stateStatus: s ? s.status : null,
    removed: bot.removed.slice(-2),
    trace: bot.traceLog.slice(),
    at: new Date().toISOString(),
  });
}

function ackHist(event) {
  if (!stats.ack.has(event)) stats.ack.set(event, new Hist());
  return stats.ack.get(event);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const randint = (a, b) => Math.floor(rand(a, b + 1));
function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const allNumbers = () => Array.from({ length: 25 }, (_, i) => i + 1);

function countLines(layout, calledSet) {
  const m = (r, c) => calledSet.has(layout[r * 5 + c]);
  let lines = 0;
  for (let r = 0; r < 5; r++) if ([0, 1, 2, 3, 4].every((c) => m(r, c))) lines++;
  for (let c = 0; c < 5; c++) if ([0, 1, 2, 3, 4].every((r) => m(r, c))) lines++;
  if ([0, 1, 2, 3, 4].every((i) => m(i, i))) lines++;
  if ([0, 1, 2, 3, 4].every((i) => m(i, 4 - i))) lines++;
  return lines;
}

class StuckError extends Error {}

const player = (s, id) => (s ? s.players.find((p) => p.userId === id) : undefined);

class Bot {
  constructor(user) {
    this.user = user;
    this.id = user.id;
    this.name = user.username;
    this.deviceId = crypto.randomUUID();
    this.socket = null;
    this.connected = false;
    this.pingTimer = null;
    this.frozen = false;
    this.dropped = false;
    this.offlineUntil = 0;
    this.state = null;
    this.layout = null;
    this.room = null;
    this.waiters = new Set();
    this.continuous = false;
    this.expectDisconnect = false;
    this.removed = [];
    this.ended = [];
    this.resumes = [];
    this.traceLog = [];
    this.goneRoom = null;
    this.kickedEvents = 0;
    this.turnKey = null;
    this.turnRetries = 0;
    this.tokens = PACE_BURST;
    this.lastRefill = Date.now();
  }

  async ensureConnected() {
    if (this.connected && this.socket) return;
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await this.connect();
        return;
      } catch (err) {
        lastErr = err;
        inc(stats.counts, 'connectFailures');
        await sleep(1000 + attempt * 2000);
      }
    }
    throw new StuckError(`connect failed for ${this.name}: ${lastErr && lastErr.message}`);
  }

  connect() {
    this.disposeSocket();
    this.expectDisconnect = false;
    this.resumes = [];
    const socket = io(cfg.url, {
      path: cfg.path,
      transports: ['websocket'],
      auth: { token: this.user.token, deviceId: this.deviceId },
      reconnection: false,
      forceNew: true,
      timeout: 20_000,
    });
    this.socket = socket;
    this.continuous = false;
    this.wire(socket);
    const t0 = performance.now();
    return new Promise((resolve, reject) => {
      const done = (err) => {
        clearTimeout(timer);
        socket.off('session:ready', onReady);
        socket.off('connect_error', onErr);
        socket.off('session:conflict', onConflict);
        if (err) {
          this.disposeSocket();
          reject(err);
          return;
        }
        stats.connectMs.add(performance.now() - t0);
        inc(stats.counts, 'connects');
        this.connected = true;
        this.dropped = false;
        this.offlineUntil = Date.now() + 3_000;
        this.startPing();
        this.ping(); // like the client on session:ready: the server re-joins us to our live party
        resolve();
      };
      const timer = setTimeout(() => done(new Error('connect timeout')), 25_000);
      const onReady = () => {
        this.trace('connected');
        done();
      };
      const onErr = (e) => done(new Error(`connect_error: ${e && e.message}`));
      const onConflict = () => {
        inc(stats.counts, 'sessionConflicts');
        socket.emit('session:force_login', {}, () => {});
      };
      socket.on('session:ready', onReady);
      socket.on('connect_error', onErr);
      socket.on('session:conflict', onConflict);
    });
  }

  trace(ev) {
    this.traceLog.push(`${new Date().toISOString().slice(14, 23)} ${ev}`);
    if (this.traceLog.length > 14) this.traceLog.shift();
  }

  wire(socket) {
    socket.on('state', (s) => {
      if (socket === this.socket) this.onState(s);
    });
    socket.on('party:removed', (e) => {
      this.trace(`removed ${e && e.roomCode} ${e && e.reason}`);
      // Like the real client, a bot removed from a room stops acting on that room's last state.
      if (e && this.state && e.roomCode === this.state.roomCode) {
        this.goneRoom = e.roomCode;
        this.turnKey = null;
      }
      this.removed.push({ ...(e || {}), at: Date.now() });
      this.poke();
    });
    socket.on('party:kicked', () => {
      this.kickedEvents += 1;
      this.poke();
    });
    socket.on('game:ended', (e) => {
      this.ended.push({ ...(e || {}), at: Date.now() });
      this.poke();
    });
    socket.on('party:resume', (e) => {
      this.trace(`resume ${e && e.roomCode}`);
      this.resumes.push({ ...(e || {}), at: Date.now() });
      this.poke();
    });
    socket.on('session:kicked', () => anomaly('session-kicked', this.name));
    socket.on('session:revoked', () => anomaly('session-revoked', this.name));
    socket.on('disconnect', (reason) => {
      if (socket !== this.socket) return;
      this.connected = false;
      this.continuous = false;
      this.stopPing();
      if (!this.expectDisconnect) anomaly('unexpected-disconnect', `${this.name}: ${reason}`);
      this.poke();
    });
  }

  disposeSocket() {
    this.stopPing();
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      s.removeAllListeners();
      s.disconnect();
    }
    this.connected = false;
    this.continuous = false;
  }

  /** Socket closes, like a phone losing signal: the server sees "disconnecting" at once. */
  drop() {
    this.trace('drop');
    this.lastDropAt = Date.now();
    this.expectDisconnect = true;
    this.dropped = true;
    this.turnKey = null;
    this.disposeSocket();
  }

  /** Socket stays open but goes silent (screen off): only the heartbeat watchdog can notice. */
  freeze() {
    this.frozen = true;
    this.dropped = true;
    this.stopPing();
  }

  unfreeze() {
    this.frozen = false;
    this.dropped = false;
    this.offlineUntil = Date.now() + 3_000;
    this.startPing();
    this.ping();
    this.turnKey = null;
    this.maybeCall();
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => this.ping(), HEARTBEAT_MS);
  }

  stopPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  ping() {
    if (!this.connected || !this.socket || this.frozen) return;
    this.refill();
    this.tokens -= 1;
    inc(stats.counts, 'pings');
    this.socket.emit('presence:ping', {});
  }

  refill() {
    const now = Date.now();
    this.tokens = Math.min(PACE_BURST, this.tokens + ((now - this.lastRefill) / 1000) * PACE_RATE);
    this.lastRefill = now;
  }

  async pace() {
    for (;;) {
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(Math.ceil(((1 - this.tokens) / PACE_RATE) * 1000));
    }
  }

  async emitAck(event, payload, { legit = true, timeoutMs = 15_000 } = {}) {
    if (!this.connected || !this.socket) return { ok: false, error: '__not_connected' };
    if (legit) await this.pace();
    if (!this.connected || !this.socket) return { ok: false, error: '__not_connected' };
    const t0 = performance.now();
    const res = await new Promise((resolve) => {
      this.socket.timeout(timeoutMs).emit(event, payload, (err, r) => resolve(err ? { ok: false, error: '__ack_timeout' } : r || { ok: false, error: '__empty_ack' }));
    });
    const ms = performance.now() - t0;
    if (res.error === '__ack_timeout') {
      if (this.connected) anomaly('ack-timeout', `${event} by ${this.name}`);
    } else {
      ackHist(event).add(ms);
      stats.ackAll.add(ms);
      const speed = this.room && this.room.plan ? this.room.plan.speed : 'realistic';
      stats.ackBySpeed[speed].add(ms);
    }
    inc(stats.counts, 'acks');
    if (!res.ok && res.error === RATE_LIMIT_ERROR && legit) inc(stats.rateLimitedLegit, event);
    return res;
  }

  /** Records any unexpected error ack. Returns res.ok. */
  check(event, res) {
    if (!res.ok && res.error !== '__not_connected') {
      inc(stats.errors, `${event}: ${res.error}`);
      errorDetail(event, res.error, this);
    }
    return !!res.ok;
  }

  async join(code) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await this.emitAck('party:join', { roomCode: code });
      inc(stats.counts, 'joins');
      if (r.ok) return;
      if (r.error === RATE_LIMIT_ERROR) {
        await sleep(13_000);
        continue;
      }
      throw new StuckError(`party:join ${code} failed for ${this.name}: ${r.error}`);
    }
    throw new StuckError(`party:join ${code} rate-limited 4 times for ${this.name}`);
  }

  waitUntil(fn, ms, label) {
    return new Promise((resolve, reject) => {
      let ok = false;
      try {
        ok = fn();
      } catch {}
      if (ok) return resolve(true);
      const w = { fn, resolve };
      w.timer = setTimeout(() => {
        this.waiters.delete(w);
        reject(new StuckError(`${label} (${this.name}) timed out after ${ms}ms`));
      }, ms);
      this.waiters.add(w);
    });
  }

  /** Like waitUntil, but resolves false on timeout instead of failing the party. */
  waitSoft(fn, ms) {
    return this.waitUntil(fn, ms, 'soft').catch(() => false);
  }

  poke() {
    for (const w of [...this.waiters]) {
      let ok = false;
      try {
        ok = w.fn();
      } catch {}
      if (ok) {
        clearTimeout(w.timer);
        this.waiters.delete(w);
        w.resolve(true);
      }
    }
  }

  onState(s) {
    const recvAt = Date.now();
    this.trace(`state ${s.roomCode} ${s.status} calls=${s.calls.length}${s.currentTurnUserId === this.id ? ' my-turn' : ''} room=${this.room && this.room.code}`);
    inc(stats.counts, 'statesReceived');
    if (s.roomCode === this.goneRoom) this.goneRoom = null; // a fresh state means it is back in
    const prev = this.state && this.state.roomCode === s.roomCode ? this.state : null;
    const wasContinuous = this.continuous;
    this.state = s;
    this.continuous = true;
    try {
      checkInvariants(this, s);
      if (this.room && this.room.code === s.roomCode) this.room.onState(this, prev, s, recvAt, wasContinuous);
    } catch (err) {
      anomaly('checker-error', err && err.stack);
    }
    this.poke();
    this.maybeCall();
  }

  maybeCall() {
    const s = this.state;
    if (!s || !this.room || s.roomCode !== this.room.code || s.roomCode === this.goneRoom || !this.connected || this.frozen) return;
    if (s.status !== 'in_progress' || s.currentTurnUserId !== this.id) return;
    const me = player(s, this.id);
    if (!me || me.quit) return;
    const key = `${s.roomCode}|${s.calls.length}`;
    if (this.turnKey === key) return;
    if (this.turnKeyBase !== key) {
      this.turnKeyBase = key;
      this.turnRetries = 0;
    }
    this.turnKey = key;
    const delay = this.room.thinkMs();
    const go = () => this.takeTurn(key).catch((err) => anomaly('bot-error', err && err.stack));
    if (delay > 0) setTimeout(go, delay);
    else setImmediate(go);
  }

  async takeTurn(key) {
    const s = this.state;
    if (!s || `${s.roomCode}|${s.calls.length}` !== key || s.status !== 'in_progress' || s.currentTurnUserId !== this.id) return;
    if (!this.connected || this.frozen) return;
    // The think delay can outlive the room: kicked or closed meanwhile, or the slot already moved on to its next party.
    if (s.roomCode === this.goneRoom || !this.room || this.room.code !== s.roomCode) return;
    const called = new Set(s.calledNumbers);
    const options = allNumbers().filter((n) => !called.has(n));
    const number = options[Math.floor(Math.random() * options.length)];
    const room = this.room;
    this.trace(`call ${s.roomCode} #${number} room=${room && room.code}`);
    const res = await this.emitAck('game:call', { roomCode: s.roomCode, number });
    if (res.ok) {
      // Epoch at ack time: another bot can see the new game and call before the host's game:start ack is handled.
      room.acked.push({ userId: this.id, number, epoch: room.epochId });
      inc(stats.counts, 'callsAcked');
      return;
    }
    // A victim whose think timer fires just as it quits or is kicked gets "not in this game": expected.
    const victimRace = res.error === 'You are not in this game.' && room.victim === this && room.plan && ['quit', 'kick-game'].includes(room.plan.scenario);
    const staleAfterRemoval = res.error === 'Room not found.' && this.removed.some((e) => e.roomCode === s.roomCode);
    if (RACE_ERRORS.has(res.error) || victimRace) inc(stats.races, res.error);
    else if (staleAfterRemoval) inc(stats.races, 'game:call on stale state after removal');
    else if (res.error !== '__not_connected') {
      inc(stats.errors, `game:call: ${res.error}`);
      errorDetail('game:call', res.error, this);
    }
    if (this.turnKey === key && this.turnRetries < 3) {
      this.turnRetries += 1;
      this.turnKey = null;
      setTimeout(() => this.maybeCall(), 250);
    }
  }
}

/** Checks every bot runs on every state it receives. */
function checkInvariants(bot, s) {
  const nums = s.calledNumbers;
  if (new Set(nums).size !== nums.length) anomaly('duplicate-call', `${s.roomCode} ${JSON.stringify(nums)}`);
  if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > 25)) anomaly('bad-number', `${s.roomCode} ${JSON.stringify(nums)}`);
  if (nums.length !== s.calls.length || s.calls.some((c, i) => c.number !== nums[i])) anomaly('calls-mismatch', s.roomCode);
  if (s.status === 'in_progress') {
    const cur = player(s, s.currentTurnUserId);
    if (!cur || cur.quit) anomaly('turn-invalid', `${s.roomCode} current=${s.currentTurnUserId}`);
  } else if (s.currentTurnUserId !== null) {
    anomaly('turn-invalid', `${s.roomCode} status=${s.status} current=${s.currentTurnUserId}`);
  }
}

const fanoutTrack = new Map(); // `${room}|${at}|${number}` -> { at, first, last }

function sweepFanout(all = false) {
  const now = Date.now();
  for (const [key, e] of fanoutTrack) {
    if (all || now - e.at > 3_000) {
      stats.fanoutLast.add(e.last - e.at);
      stats.fanoutSpread.add(e.last - e.first);
      fanoutTrack.delete(key);
    }
  }
}

class Room {
  constructor(slot) {
    this.slot = slot;
    this.bots = slot.users.map((u) => new Bot(u));
    this.byId = new Map(this.bots.map((b) => [b.id, b]));
    this.code = null;
    this.plan = null;
    this.observer = null;
    this.victim = null;
    this.game = null;
    this.acked = [];
    this.epochId = 0;
    this.endRequested = false;
  }

  thinkMs() {
    return this.plan && this.plan.speed === 'max' ? 0 : rand(600, 2500);
  }

  setupDelay() {
    return this.plan && this.plan.speed === 'max' ? 0 : rand(150, 1000);
  }

  st(bot = this.observer) {
    return bot && bot.state && bot.state.roomCode === this.code ? bot.state : null;
  }

  hostBot() {
    const s = this.st();
    return (s && this.byId.get(s.adminUserId)) || this.bots[0];
  }

  presentBots() {
    const s = this.st();
    if (!s) return [];
    return s.players.map((p) => this.byId.get(p.userId)).filter((b) => b && !b.dropped && b.connected);
  }

  expectClose(kind, from, deadline) {
    process.send({ type: 'expectClose', roomCode: this.code, kind, from, deadline });
  }

  onState(bot, prev, s, recvAt, wasContinuous) {
    if (prev && wasContinuous && prev.status !== 'setup' && s.status !== 'setup' && !(prev.status === 'finished' && s.status === 'in_progress')) {
      const pc = prev.calls;
      const sc = s.calls;
      const prefix = pc.length <= sc.length && pc.every((c, i) => c.number === sc[i].number && c.byUserId === sc[i].byUserId && c.at === sc[i].at);
      if (!prefix) {
        anomaly('calls-rewritten', `${s.roomCode} ${bot.name} prev=${pc.length} now=${sc.length}`);
      } else {
        const d = sc.length - pc.length;
        if (d > 1) anomaly('missed-state', `${s.roomCode} ${bot.name} skipped ${d - 1} call broadcast(s)`);
        if (d === 1 && prev.status === 'in_progress' && sc[sc.length - 1].byUserId !== prev.currentTurnUserId) {
          anomaly('turn-order', `${s.roomCode} call by ${sc[sc.length - 1].byUserId}, turn was ${prev.currentTurnUserId}`);
        }
        if (d === 1) {
          const c = sc[sc.length - 1];
          stats.fanout.add(recvAt - c.at);
          const key = `${s.roomCode}|${c.at}|${c.number}`;
          const e = fanoutTrack.get(key);
          if (e) {
            e.first = Math.min(e.first, recvAt);
            e.last = Math.max(e.last, recvAt);
          } else {
            fanoutTrack.set(key, { at: c.at, first: recvAt, last: recvAt });
          }
        }
      }
    }
    if (s.status === 'in_progress' && bot.layout && !bot.layoutChecked) {
      bot.layoutChecked = true;
      if (JSON.stringify(s.yourLayout) !== JSON.stringify(bot.layout)) anomaly('layout-mismatch', `${s.roomCode} ${bot.name}`);
    }
    if (bot === this.observer) this.observe(prev, s, recvAt);
  }

  /** Observer-only bookkeeping for the current game. */
  observe(prev, s, recvAt) {
    let g = this.game;
    if (s.status === 'in_progress' && (!g || g.done)) {
      g = this.game = { quitSeen: new Set(), order: [], closed: false, seen: 0, done: false, awaySince: new Map(), lastCalls: [], finishedSeenAt: null };
    }
    if (!g || g.done) return;
    if (s.status === 'setup') {
      g.done = true;
      if (this.endRequested) inc(stats.counts, 'gamesEnded');
      else anomaly('unexpected-reset', `${s.roomCode} went back to setup without End game`);
      return;
    }

    // Presence transitions.
    for (const p of s.players) {
      const pp = prev ? player(prev, p.userId) : undefined;
      const b = this.byId.get(p.userId);
      const expectedOffline = b && (b.dropped || Date.now() < b.offlineUntil);
      if (p.away && !(pp && pp.away)) {
        g.awaySince.set(p.userId, recvAt);
        if (!expectedOffline) anomaly('unexpected-away', `${s.roomCode} ${p.userId}`);
      }
      if (!p.away) g.awaySince.delete(p.userId);
      if (!p.connected && (!pp || pp.connected) && !p.quit && !expectedOffline) {
        anomaly('spurious-disconnect', `${s.roomCode} ${b ? b.name : p.userId} shown disconnected while still pinging`);
      }
      if (p.quit && !g.quitSeen.has(p.userId)) {
        g.quitSeen.add(p.userId);
        inc(stats.expectedHistory, p.userId);
      }
    }

    // New calls: turn cycle, auto-call bookkeeping.
    const quitNow = new Set(s.players.filter((p) => p.quit).map((p) => p.userId));
    for (let i = g.seen; i < s.calls.length; i++) {
      const c = s.calls[i];
      if (quitNow.has(c.byUserId) && !(prev && player(prev, c.byUserId) && !player(prev, c.byUserId).quit)) {
        anomaly('call-by-quit-player', `${s.roomCode} ${c.byUserId}`);
      }
      const prevCaller = i > 0 ? s.calls[i - 1].byUserId : null;
      if (!g.closed) {
        if (g.order.includes(c.byUserId)) {
          g.closed = true;
          const missing = s.players.filter((p) => !p.quit && !g.order.includes(p.userId));
          if (missing.length) anomaly('player-skipped-in-cycle', `${s.roomCode} never called: ${missing.map((p) => p.userId).join(',')}`);
        } else {
          g.order.push(c.byUserId);
        }
      }
      if (g.closed && prevCaller) {
        const idx = g.order.indexOf(prevCaller);
        let expected = null;
        for (let k = 1; k <= g.order.length; k++) {
          const cand = g.order[(idx + k) % g.order.length];
          if (!quitNow.has(cand) || cand === c.byUserId) {
            expected = cand;
            break;
          }
        }
        if (expected !== c.byUserId) anomaly('turn-cycle', `${s.roomCode} expected ${expected} got ${c.byUserId}`);
      }
      if (c.auto) {
        inc(stats.counts, 'autoCalls');
        const awaySince = g.awaySince.get(c.byUserId);
        const pPrev = prev ? player(prev, c.byUserId) : undefined;
        if (i > 0 && awaySince !== undefined && awaySince <= s.calls[i - 1].at) {
          stats.awayAutoDelay.add(c.at - s.calls[i - 1].at);
          inc(stats.counts, 'awayAutoCalls');
        } else if (!(pPrev && (pPrev.away || !pPrev.connected))) {
          inc(stats.counts, 'turnTimeoutAutoCalls');
        }
      } else {
        inc(stats.counts, 'manualCalls');
      }
    }
    g.seen = s.calls.length;
    g.lastCalls = s.calls;

    if (s.status === 'finished') {
      g.done = true;
      g.finishedSeenAt = recvAt;
      this.finishedSeenAt = recvAt;
      inc(stats.counts, 'gamesFinished');
      const live = s.players.filter((p) => !p.quit);
      for (const p of live) inc(stats.expectedHistory, p.userId);
      this.checkWinners(s, live);
    }
  }

  checkWinners(s, live) {
    const called = new Set(s.calledNumbers);
    for (const p of s.players) {
      const b = this.byId.get(p.userId);
      if (!b || !b.layout) continue;
      const lines = countLines(b.layout, called);
      if (p.linesCompleted !== lines) anomaly('lines-mismatch', `${s.roomCode} ${b.name} server=${p.linesCompleted} expected=${lines}`);
    }
    let expected;
    if (live.length === 1) {
      expected = [live[0].userId];
      inc(stats.counts, 'winsByDefault');
    } else {
      expected = live.filter((p) => {
        const b = this.byId.get(p.userId);
        return b && b.layout && countLines(b.layout, called) >= 5;
      }).map((p) => p.userId);
    }
    const got = [...s.winnerUserIds].sort().join(',');
    if (got !== [...expected].sort().join(',')) anomaly('winner-mismatch', `${s.roomCode} server=${got} expected=${expected.sort().join(',')}`);
    if (s.winnerUserIds.length > 1) inc(stats.counts, 'coWinnerGames');
  }

  /** Every ack-ok call appears exactly once as a manual call by that bot, and every manual call was acked. */
  reconcileAcks() {
    const g = this.game;
    if (!g) return;
    const calls = g.lastCalls;
    const mine = this.acked.filter((a) => a.epoch === this.epochId);
    for (const a of mine) {
      const matches = calls.filter((c) => c.number === a.number && c.byUserId === a.userId && !c.auto).length;
      if (matches !== 1) anomaly(matches === 0 ? 'acked-call-missing' : 'acked-call-duplicated', `${this.code} ${a.userId} #${a.number}`);
    }
    for (const c of calls) {
      if (c.auto) continue;
      if (mine.some((a) => a.number === c.number && a.userId === c.byUserId)) continue;
      const b = this.byId.get(c.byUserId);
      // The server took the call, then the caller's socket was dropped before the ack came back.
      if (b && b.lastDropAt && Math.abs(b.lastDropAt - c.at) < 2_000) {
        inc(stats.races, 'call taken, ack lost to socket drop');
        continue;
      }
      const idx = calls.indexOf(c) + 1;
      anomaly('manual-call-without-ack', `${this.code} ${b ? b.name : c.byUserId} #${c.number} call ${idx}/${calls.length} scenario=${this.plan && this.plan.scenario} speed=${this.plan && this.plan.speed} victim=${this.victim === b} lastDrop=${b && b.lastDropAt ? b.lastDropAt - c.at : 'none'}ms`);
    }
    this.acked = this.acked.filter((a) => a.epoch !== this.epochId);
  }

  allReady() {
    const s = this.st();
    return !!s && s.status === 'setup' && s.players.length >= 2 && s.players.every((p) => p.ready);
  }

  async runParty(plan) {
    this.plan = plan;
    this.code = null;
    this.game = null;
    this.acked = [];
    this.endRequested = false;
    this.finishedSeenAt = null;
    const bots = this.bots;
    const n = bots.length;
    this.victim = bots[n - 1];
    this.observer = n >= 3 ? bots[1] : VICTIM_SCENARIOS.has(plan.scenario) ? bots[0] : bots[1];
    const obs = this.observer;
    for (const b of bots) {
      b.room = this;
      b.turnKey = null;
      b.removed = [];
      b.ended = [];
      b.kickedEvents = 0;
      b.layout = null;
    }
    await Promise.all(bots.map((b) => b.ensureConnected()));

    const maxPlayers = Math.random() < 0.3 ? n : 8;
    const created = await bots[0].emitAck('party:create', { maxPlayers });
    if (!created.ok) throw new StuckError(`party:create failed: ${created.error}`);
    this.code = created.roomCode;
    inc(stats.counts, 'partiesCreated');
    for (const b of bots.slice(1)) {
      await sleep(this.setupDelay());
      await b.join(this.code);
    }
    await obs.waitUntil(() => (this.st() ? this.st().players.length : 0) === n, 20_000, 'all joined');

    if (plan.scenario === 'kick-setup') await this.kickInSetup();
    if (plan.scenario === 'setup-drop') await this.dropInSetup();

    const partyStart = Date.now();
    let round = 0;
    for (;;) {
      round += 1;
      this.endRequested = false;
      await this.prepareBoards();
      await obs.waitUntil(() => this.allReady(), 20_000, 'all ready');
      const started = await this.hostBot().emitAck('game:start', { roomCode: this.code });
      if (!started.ok) throw new StuckError(`game:start failed: ${started.error}`);
      this.epochId += 1;
      inc(stats.counts, 'gamesStarted');
      await obs.waitUntil(() => this.st() && this.st().status !== 'setup', 10_000, 'game started');
      const outcome = await this.playRound(round === 1 ? plan.scenario : 'plain');
      if (outcome === 'abandoned') return;
      await sleep(300);
      this.reconcileAcks();
      inc(stats.counts, 'rounds');
      const now = Date.now();
      const more =
        now < cfg.endAt && (plan.speed === 'max' ? now - partyStart < cfg.minPartyMs || round < 2 : round < plan.rounds);
      if (!more) break;
      if (outcome === 'finished') {
        const r = await this.hostBot().emitAck('game:restart', { roomCode: this.code });
        if (!r.ok) throw new StuckError(`game:restart failed: ${r.error}`);
        await obs.waitUntil(() => this.st() && this.st().status === 'setup', 10_000, 'restarted');
      }
      await this.rejoinMissing();
    }
    await this.teardown(plan.teardown);
  }

  async prepareBoards() {
    const s = this.st();
    const present = s.players.map((p) => this.byId.get(p.userId)).filter(Boolean);
    await Promise.all(
      present.map(async (b) => {
        b.layoutChecked = false;
        await sleep(this.setupDelay());
        if (Math.random() < 0.5) {
          const layout = shuffle(allNumbers());
          if (b.check('board:set', await b.emitAck('board:set', { roomCode: this.code, layout }))) b.layout = layout;
        } else {
          const r = await b.emitAck('board:randomize', { roomCode: this.code });
          if (b.check('board:randomize', r)) b.layout = r.layout;
        }
        if (Math.random() < 0.1) {
          b.check('board:ready', await b.emitAck('board:ready', { roomCode: this.code }));
          b.check('board:unready', await b.emitAck('board:unready', { roomCode: this.code }));
        }
        await sleep(this.setupDelay());
        b.check('board:ready', await b.emitAck('board:ready', { roomCode: this.code }));
      })
    );
  }

  async rejoinMissing() {
    const s = this.st();
    for (const b of this.bots) {
      if (player(s, b.id)) continue;
      await b.ensureConnected();
      await sleep(this.setupDelay());
      await b.join(this.code);
    }
    await this.observer.waitUntil(() => this.st() && this.st().players.length === this.bots.length, 20_000, 'rejoined');
  }

  async kickInSetup() {
    const v = this.victim;
    const host = this.hostBot();
    const r = await host.emitAck('party:kick', { roomCode: this.code, targetUserId: v.id });
    if (!host.check('party:kick', r)) return;
    inc(stats.counts, 'kicks');
    await v.waitUntil(() => v.removed.some((e) => e.roomCode === this.code && e.reason === 'kicked') && v.kickedEvents > 0, 5_000, 'kick notice (setup)');
    await this.observer.waitUntil(() => !player(this.st(), v.id), 5_000, 'kicked player gone');
    await sleep(this.setupDelay());
    await v.join(this.code);
    await this.observer.waitUntil(() => !!player(this.st(), v.id), 5_000, 'kicked player back');
  }

  async dropInSetup() {
    const v = this.victim;
    const t0 = Date.now();
    v.drop();
    await this.observer.waitUntil(() => !player(this.st(), v.id), cfg.timing.disconnectGraceMs + 15_000, 'setup-drop removal');
    stats.setupDropRemoval.add(Date.now() - t0);
    await v.ensureConnected();
    await sleep(800);
    if (v.resumes.some((e) => e.roomCode === this.code)) anomaly('resume-after-timeout-removal', this.code);
    await v.join(this.code);
    await this.observer.waitUntil(() => !!player(this.st(), v.id), 5_000, 'setup-drop rejoin');
  }

  async playRound(scenario) {
    const obs = this.observer;
    const K = randint(2, 4);
    const inProgress = () => !!this.st() && this.st().status === 'in_progress';
    const over = () => {
      const s = this.st();
      return !!s && (s.status === 'finished' || (this.endRequested && s.status === 'setup'));
    };
    let background = null;
    if (scenario !== 'plain') {
      await obs.waitUntil(() => !inProgress() || this.st().calls.length >= K, 5 * 60_000, `reach call ${K}`);
      if (!inProgress()) inc(stats.counts, `scenarioSkipped:${scenario}`);
      else {
        background = this.applyScenario(scenario);
        // Awaited below; this only stops a failure that lands before then from counting as unhandled.
        background.catch(() => {});
      }
    }
    if (scenario === 'abandon' && background) {
      await background;
      return 'abandoned';
    }
    await obs.waitUntil(over, 10 * 60_000, 'game over');
    if (background) await background;
    return this.st().status === 'finished' ? 'finished' : 'ended';
  }

  async applyScenario(scenario) {
    const obs = this.observer;
    const v = this.victim;
    const code = this.code;
    const grace = cfg.timing.disconnectGraceMs;
    const inProgress = () => !!this.st() && this.st().status === 'in_progress';
    inc(stats.scenarios, `${scenario}:applied`);
    switch (scenario) {
      case 'quit': {
        if (v.check('game:quit', await v.emitAck('game:quit', { roomCode: code }))) inc(stats.counts, 'quits');
        return;
      }
      case 'kick-game': {
        const host = this.hostBot();
        if (host === v) return;
        const kick = await host.emitAck('party:kick', { roomCode: code, targetUserId: v.id });
        if (!kick.ok && kick.error === 'There is nobody to remove right now.' && !inProgress()) {
          inc(stats.races, 'party:kick after game finished');
          return;
        }
        if (!host.check('party:kick', kick)) return;
        inc(stats.counts, 'kicks');
        await v.waitUntil(() => v.removed.some((e) => e.roomCode === code && e.reason === 'kicked'), 5_000, 'kick notice (game)');
        return;
      }
      case 'end': {
        const host = this.hostBot();
        this.endRequested = true;
        const end = await host.emitAck('game:end', { roomCode: code });
        if (!end.ok && end.error === 'There is no game in progress to end.' && !inProgress()) {
          inc(stats.races, 'game:end after game finished');
          this.endRequested = false;
          return;
        }
        if (!host.check('game:end', end)) {
          this.endRequested = false;
          return;
        }
        inc(stats.counts, 'endsRequested');
        const listeners = this.presentBots();
        await Promise.all(listeners.map((b) => b.waitUntil(() => b.ended.some((e) => e.roomCode === code && e.byUserId === host.id), 5_000, 'game:ended event')));
        await obs.waitUntil(() => this.st() && this.st().status === 'setup', 5_000, 'reset after end');
        const s = this.st();
        if (s.calls.length || s.calledNumbers.length || s.winnerUserIds.length || s.players.some((p) => p.ready || p.quit || p.away)) {
          anomaly('end-not-reset', `${code} ${JSON.stringify({ calls: s.calls.length, winners: s.winnerUserIds })}`);
        }
        return;
      }
      case 'short-drop': {
        v.drop();
        await sleep(rand(2_000, 4_000));
        await v.ensureConnected();
        await sleep(800);
        if (inProgress() && !v.resumes.some((e) => e.roomCode === code)) anomaly('no-resume-after-drop', `${code} ${v.name}`);
        return;
      }
      case 'drop-away': {
        const t0 = Date.now();
        v.drop();
        await obs.waitSoft(() => !inProgress() || (player(this.st(), v.id) || {}).away, grace + 15_000);
        if (inProgress() && (player(this.st(), v.id) || {}).away) {
          stats.awayFlip.add(Date.now() - t0);
          inc(stats.counts, 'awayObserved');
          await sleep(rand(6_000, 10_000)); // stay away while the server auto-calls our turns
        } else if (inProgress()) {
          anomaly('away-not-set', `${code} ${v.name} not away ${Date.now() - t0}ms after drop`);
        }
        await v.ensureConnected();
        if (inProgress() && !(await obs.waitSoft(() => !inProgress() || (player(this.st(), v.id) || {}).connected, 5_000))) {
          anomaly('away-not-cleared', `${code} ${v.name}`);
        }
        return;
      }
      case 'stale-drop': {
        const t0 = Date.now();
        v.freeze();
        const detected = await obs.waitSoft(() => !inProgress() || !(player(this.st(), v.id) || {}).connected, cfg.timing.heartbeatTimeoutMs + 10_000);
        if (detected && inProgress()) {
          stats.staleDetect.add(Date.now() - t0);
          inc(stats.counts, 'staleDetected');
          await obs.waitSoft(() => !inProgress() || (player(this.st(), v.id) || {}).away, grace + 10_000);
          if (inProgress() && (player(this.st(), v.id) || {}).away) inc(stats.counts, 'awayObserved');
          await sleep(rand(3_000, 6_000));
        } else if (inProgress()) {
          anomaly('stale-not-detected', `${code} ${v.name}`);
        }
        v.unfreeze();
        if (inProgress() && !(await obs.waitSoft(() => !inProgress() || (player(this.st(), v.id) || {}).connected, 5_000))) {
          anomaly('away-not-cleared', `${code} ${v.name} (stale)`);
        }
        return;
      }
      case 'host-migrate': {
        const old = this.hostBot();
        const t0 = Date.now();
        old.drop();
        await obs.waitSoft(() => !inProgress() || (player(this.st(), old.id) || {}).away, grace + 15_000);
        let newHost = null;
        if (inProgress() && (player(this.st(), old.id) || {}).away) {
          const s = this.st();
          const expected = s.players.find((p) => p.userId !== old.id && !p.quit && p.connected);
          newHost = s.adminUserId;
          if (!expected || s.adminUserId !== expected.userId) anomaly('host-migration-wrong', `${code} admin=${s.adminUserId} expected=${expected && expected.userId}`);
          else inc(stats.counts, 'hostMigrations');
          stats.awayFlip.add(Date.now() - t0);
          await sleep(rand(4_000, 8_000));
        } else {
          inc(stats.counts, 'scenarioSkipped:host-migrate');
        }
        await old.ensureConnected();
        await sleep(800);
        if (newHost && inProgress() && this.st().adminUserId !== newHost) anomaly('host-reverted', `${code} back to ${this.st().adminUserId}`);
        return;
      }
      case 'abandon': {
        const t0 = Date.now();
        for (const b of this.bots) b.drop();
        inc(stats.counts, 'abandoned');
        this.expectClose('abandon', t0, t0 + cfg.timing.abandonedGameMs);
        await sleep(cfg.timing.abandonedGameMs + 10_000);
        await Promise.all(this.bots.map((b) => b.ensureConnected()));
        await sleep(1_500);
        if (this.bots.some((b) => b.resumes.some((e) => e.roomCode === code))) anomaly('abandoned-room-still-live', code);
        return;
      }
      default:
        return;
    }
  }

  async teardown(kind) {
    const s = this.st();
    const present = this.presentBots();
    if (kind === 'idle-ttl' && s && s.status === 'finished') {
      const ttl = cfg.timing.finishedPartyTtlMs;
      const ok = await Promise.all(present.map((b) => b.waitSoft(() => b.removed.some((e) => e.roomCode === this.code && e.reason === 'closed'), ttl + 20_000)));
      if (ok.every(Boolean)) {
        stats.ttlClose.add(Date.now() - this.finishedSeenAt);
        inc(stats.counts, 'ttlClosures');
      } else {
        anomaly('ttl-close-missing', `${this.code} not closed ${ttl + 20_000}ms after finishing`);
      }
      this.expectClose('ttl', this.finishedSeenAt, this.finishedSeenAt + ttl);
      return;
    }
    if (kind === 'disconnect-finished') {
      const t0 = Date.now();
      for (const b of this.bots) b.drop();
      this.expectClose('host-grace', t0, t0 + cfg.timing.disconnectGraceMs);
      await sleep(cfg.timing.disconnectGraceMs + 3_000);
      return;
    }
    for (const b of shuffle(present)) {
      await sleep(this.setupDelay());
      const res = await b.emitAck('party:leave', { roomCode: this.code });
      // The room may already be gone (finished-party TTL closed it): that's a clean leave too.
      // The room may already be gone: the finished-party TTL closed it, or the host left and only
      // quitters/kicked players remained (handOffHost closes it; a kicked player is no longer in the
      // socket.io room, so it never hears "closed"). Either way the bot is out: a clean leave.
      const gone = !res.ok && res.error === 'Room not found.';
      const heardClose = b.removed.some((e) => e.roomCode === this.code && e.reason === 'closed');
      const wasOut = b.removed.some((e) => e.roomCode === this.code && e.reason === 'kicked') || (this.victim === b && this.plan && this.plan.scenario === 'quit');
      if (gone && (heardClose || wasOut)) inc(stats.races, heardClose ? 'party:leave after room closed' : 'party:leave after host left (kicked/quit bot)');
      else b.check('party:leave', res);
    }
    const t = Date.now();
    this.expectClose('leave', t, t);
  }

  /** After a stuck party: try to close it cleanly so the slot can go on. */
  async bail() {
    try {
      const s = this.st();
      if (s && s.status === 'in_progress') await this.hostBot().emitAck('game:end', { roomCode: this.code }, { legit: false });
      for (const b of this.bots) {
        if (b.connected) await b.emitAck('party:leave', { roomCode: this.code }, { legit: false });
      }
    } catch {}
    const t = Date.now();
    if (this.code) this.expectClose('bail', t, t + cfg.timing.abandonedGameMs + cfg.timing.disconnectGraceMs);
  }
}

function pickWeighted(weights) {
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (const [k, w] of Object.entries(weights)) {
    r -= w;
    if (r <= 0) return k;
  }
  return 'plain';
}

function makePlan(slot, cycle) {
  let scenario;
  const forced = cfg.scenarios && !['all', 'plain'].includes(cfg.scenarios) ? cfg.scenarios.split(',') : null;
  if (cfg.scenarios === 'plain') scenario = 'plain';
  else if (forced) scenario = forced[(slot.index + cycle) % forced.length];
  else if (cycle === 0) scenario = SCENARIO_ORDER[slot.index % SCENARIO_ORDER.length];
  else {
    const weights = { ...LATER_WEIGHTS };
    if (cfg.endAt - Date.now() > cfg.timing.abandonedGameMs + 60_000 && cfg.allowLateAbandon) weights.abandon = 1;
    scenario = pickWeighted(weights);
  }
  if (scenario === 'abandon' && !cfg.allowAbandon) scenario = 'plain';
  const speed = SLOW_SCENARIOS.has(scenario) ? 'realistic' : cfg.speed === 'mixed' ? (slot.index % 2 ? 'max' : 'realistic') : cfg.speed;
  let teardown = Math.random() < 0.15 ? 'disconnect-finished' : 'leave';
  if (cfg.allowTtl && slot.index % 20 === 3 && cycle === 1) teardown = 'idle-ttl';
  return { scenario, speed, teardown, rounds: Math.random() < 0.4 ? 2 : 1 };
}

async function runSlot(slot) {
  const room = new Room(slot);
  let cycle = 0;
  let stuck = 0;
  while (Date.now() < cfg.endAt) {
    const plan = makePlan(slot, cycle);
    inc(stats.scenarios, `${plan.scenario}:started`);
    try {
      await room.runParty(plan);
      inc(stats.scenarios, `${plan.scenario}:completed`);
    } catch (err) {
      const s = room.st();
      const summary = s ? `status=${s.status} calls=${s.calls.length} turn=${s.currentTurnUserId} players=${s.players.map((p) => `${p.userId.slice(0, 6)}${p.connected ? '' : '/off'}${p.away ? '/away' : ''}${p.quit ? '/quit' : ''}${p.ready ? '/ready' : ''}`).join(' ')}` : 'no state';
      anomaly('stuck', `slot ${slot.index} ${plan.scenario} room ${room.code}: ${err && err.message} | ${summary}`);
      inc(stats.scenarios, `${plan.scenario}:stuck`);
      await room.bail();
      stuck += 1;
      if (stuck >= 2) break;
    }
    cycle += 1;
  }
  for (const b of room.bots) {
    b.expectDisconnect = true;
    b.disposeSocket();
  }
}

function serialize() {
  const ack = {};
  for (const [k, h] of stats.ack) ack[k] = h.toJSON();
  const hists = {};
  for (const [k, v] of Object.entries(stats)) if (v instanceof Hist) hists[k] = v.toJSON();
  return {
    ack,
    hists,
    ackBySpeed: { realistic: stats.ackBySpeed.realistic.toJSON(), max: stats.ackBySpeed.max.toJSON() },
    counts: stats.counts,
    errors: stats.errors,
    races: stats.races,
    rateLimitedLegit: stats.rateLimitedLegit,
    anomalies: stats.anomalies,
    anomalyDetails: stats.anomalyDetails,
    errorDetails: stats.errorDetails,
    scenarios: stats.scenarios,
    expectedHistory: stats.expectedHistory,
    workerLoop: { p99: workerLoop.percentile(99) / 1e6, max: workerLoop.max / 1e6 },
  };
}

process.on('unhandledRejection', (err) => anomaly('worker-unhandled', err && err.stack));
process.on('uncaughtException', (err) => anomaly('worker-uncaught', err && err.stack));

process.on('message', async (msg) => {
  if (!msg || msg.type !== 'start') return;
  cfg = msg.cfg;
  const sweeper = setInterval(() => sweepFanout(false), 1_000);
  const progress = setInterval(() => {
    process.send({ type: 'progress', workerId: cfg.workerId, counts: stats.counts, anomalies: stats.anomalies, workerLoopP99: workerLoop.percentile(99) / 1e6 });
  }, 5_000);
  const ramp = cfg.rampMs / Math.max(1, cfg.slots.length);
  await Promise.all(cfg.slots.map((slot, i) => sleep(i * ramp).then(() => runSlot(slot))));
  clearInterval(sweeper);
  clearInterval(progress);
  sweepFanout(true);
  process.send({ type: 'result', workerId: cfg.workerId, stats: serialize() }, () => process.exit(0));
});

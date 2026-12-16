import express, { ErrorRequestHandler } from 'express';
import cors from 'cors';
import { createServer, Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { authRouter } from './auth/auth.routes';
import { signInRouter } from './signin/signin.routes';
import { adminRouter } from './admin/admin.routes';
import { playersRouter } from './players/players.routes';
import { avatarsRouter, profileRouter } from './profile/profile.routes';
import { leaderboardRouter } from './leaderboard/leaderboard.routes';
import { guestRouter } from './guest/guest.routes';
import { pushRouter } from './push/push.routes';
import { dailyRouter } from './daily/daily.routes';
import { installDailyHooks } from './daily/daily.service';
import { gameNightRouter } from './gamenight/gamenight.routes';
import { gameNightService } from './gamenight/gamenight.service';
import { seasonService } from './seasons/season.service';
import { pushService } from './push/push.service';
import { pushStore } from './push/push.store';
import { onSessionsRevoked } from './auth/sessionRevocation';
import { userStore } from './db/userStore';
import { passwordHasher, PasswordHasherBusyError } from './auth/passwordHasher';
import { registerSocketHandlers, SocketOptions } from './socket/socket';
import { allowedOriginsFromEnv, corsDelegate, requestOriginAllowed } from './security/origins';
import { gameEngine } from './game/game.engine';
import { partyStore } from './party/party.store';
import { RoomPersistence } from './party/room.persistence';
import { BotService, BotServiceOptions } from './bot/bot.service';

/** Matches the reverse proxy's route so requests behind /bingo (LAN nginx container and the public Cloudflare deploy alike) reach this same endpoint. */
export const SOCKET_IO_PATH = '/bingo/socket.io';
/** Largest socket.io message accepted, in bytes. */
export const MAX_HTTP_BUFFER_SIZE = 16_000;

export interface ServerOptions extends SocketOptions {
  /** Extra browser origins allowed to call the API and open sockets. Defaults to ALLOWED_ORIGINS; same-origin is always allowed. */
  allowedOrigins?: string[];
  /**
   * Directory for live room snapshots, so parties survive a restart (see
   * RoomPersistence). Off when unset: only the real entry point turns it on,
   * so tests that don't ask for it never touch the disk.
   */
  roomsDir?: string;
  /** Tests flush faster than the 1s default. */
  roomFlushIntervalMs?: number;
  /** Practice bot pool settings (tests: a short think delay or a small cap). */
  bots?: BotServiceOptions;
}

export interface BingoServer {
  httpServer: HttpServer;
  io: Server;
  /**
   * Stops background work (presence watchdog) and closes every connection
   * plus the HTTP server. With room snapshots on, once every socket is
   * dropped it stops the game timers, writes a final snapshot of every room
   * and forgets them, the same as a process exit would.
   */
  close(): Promise<void>;
  /** Loads room snapshots and puts those rooms back. Resolves with how many came back (0 with snapshots off). */
  restoreRooms(): Promise<number>;
  /** Plays the practice bot seats. */
  bots: BotService;
}

/** A login burst past the password worker queue gets a quick 503 rather than a long wait. */
const hasherBusyHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (!(err instanceof PasswordHasherBusyError)) {
    next(err);
    return;
  }
  res.status(503).set('Retry-After', '2').json({ error: { message: 'The server is busy. Try again in a moment.' } });
};

export function createApp(allowedOrigins: string[] = allowedOriginsFromEnv()) {
  const app = express();
  // Trust exactly one proxy hop: the client container's nginx, the only thing
  // that can reach this server (no host port is published in docker-compose).
  // With that, req.ip is the right-most X-Forwarded-For entry, or nginx's peer
  // address when the header is absent. nginx doesn't set X-Forwarded-For itself,
  // so on the public deploy the right-most entry is the one Cloudflare appends
  // (the real visitor IP). On the LAN a client could send its own
  // X-Forwarded-For and pick its rate-limit bucket — acceptable for a party
  // game, and still capped per username+IP. Don't raise this number without
  // also changing nginx, or clients could spoof arbitrary IPs.
  app.set('trust proxy', 1);
  app.use(cors(corsDelegate(allowedOrigins)));
  app.use(express.json());
  app.use('/api/auth', authRouter);
  // Passkeys and Google: extra ways into an existing account (see signin/signin.routes.ts).
  app.use('/api/sign-in', signInRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/players', playersRouter);
  app.use('/api/leaderboard', leaderboardRouter);
  // Profiles, avatars and photo uploads (see profile/profile.routes.ts).
  app.use('/api/profile', profileRouter);
  app.use('/api/avatars', avatarsRouter);
  // Signed-out route: mints a guest pass for one room (see guest.routes.ts).
  app.use('/api/guest', guestRouter);
  // Opt-in Web Push alerts (off unless the VAPID_* env vars are set).
  app.use('/api/push', pushRouter);
  // The daily challenge: status and board are public, guests can start one (see daily.routes.ts).
  app.use('/api/daily', dailyRouter);
  // Scheduled game nights: accounts only, visible to the host and invitees alone (see gamenight.routes.ts).
  app.use('/api/gamenights', gameNightRouter);
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use(hasherBusyHandler);
  return app;
}

/** Builds the HTTP + Socket.IO server without listening, so tests can boot it on an ephemeral port. */
export function createBingoServer(options: ServerOptions = {}): BingoServer {
  const allowedOrigins = options.allowedOrigins ?? allowedOriginsFromEnv();
  pushService.configure();
  passwordHasher.retain();
  // Signed out everywhere (password change or reset, account deleted): stop
  // alerting that account's devices. A device still signed in subscribes
  // again the next time the app starts.
  const stopPushRevocations = onSessionsRevoked((userId) => {
    void pushStore.removeAll(userId).catch(() => undefined);
  });
  const httpServer = createServer(createApp(allowedOrigins));
  // Every legitimate event is a few hundred bytes (a 36-number board at most);
  // cap frames well below socket.io's 1 MB default so nobody can push huge payloads.
  const io = new Server(httpServer, {
    path: SOCKET_IO_PATH,
    maxHttpBufferSize: MAX_HTTP_BUFFER_SIZE,
    // CORS headers only cover the polling transport; WebSocket upgrades ignore
    // CORS entirely, so allowRequest checks the Origin of every handshake.
    cors: corsDelegate(allowedOrigins),
    allowRequest: (req, callback) => {
      const allowed = requestOriginAllowed(req, allowedOrigins);
      callback(allowed ? null : 'Origin not allowed', allowed);
    },
  });
  const stopSocketHandlers = registerSocketHandlers(io, options);
  // Registered before any room is restored, so a restored bot seat gets its bot back.
  const bots = new BotService(options.bots);
  const stopDailyHooks = installDailyHooks();
  const persistence = options.roomsDir
    ? new RoomPersistence({ dir: options.roomsDir, rooms: () => partyStore.all(), flushIntervalMs: options.roomFlushIntervalMs })
    : null;
  let closing: Promise<void> | null = null;
  // A closed room's snapshot goes at once rather than on the next tick, so a
  // restart right after Close party can't bring the room back.
  let stopFlushOnClose: (() => void) | null = null;
  return {
    httpServer,
    io,
    bots,
    close: () =>
      (closing ??= (async () => {
        stopSocketHandlers();
        stopPushRevocations();
        stopDailyHooks();
        gameNightService.stop();
        seasonService.stop();
        stopFlushOnClose?.();
        // Bots stop first: their seats stay in the rooms (and the snapshots).
        bots.shutdown();
        // io.close also closes the attached HTTP server. It drops every socket
        // synchronously, before its first await, and closes the transports
        // rather than sending a disconnect packet, so clients see a dropped
        // connection and keep retrying until the next server is up.
        const ioClosed = new Promise<void>((resolve) => io.close(() => resolve()));
        if (persistence) {
          // No socket can change a room now; stop the timers too, so nothing
          // moves mid-snapshot. Then the rooms live only on disk until next boot.
          gameEngine.stopAllTimers();
          await persistence.close();
          partyStore.clear();
        }
        await ioClosed;
        // Then let game-end saves still in flight finish.
        await userStore.flush().catch(() => undefined);
        await pushStore.flush().catch(() => undefined);
        // Every HTTP request is done by now. The pool is shared by every
        // server in the process: it stops only when the last one closes.
        await passwordHasher.release();
      })()),
    restoreRooms: async () => {
      if (!persistence) return 0;
      const restored = await restoreRooms(persistence);
      persistence.start();
      stopFlushOnClose ??= gameEngine.subscribe({ partyClosed: () => void persistence.flush() });
      return restored;
    },
  };
}

/**
 * Puts back every room `persistence` could load, newest first. A room is
 * skipped if one of its players is already live in a newer restored room
 * (a player can only be in one live party), which only a hand-edited or
 * badly out-of-date file could cause. If the rooms folder cannot be read at
 * all, this logs it and restores nothing; saving keeps trying (and logs its
 * own failures once per room).
 */
async function restoreRooms(persistence: RoomPersistence): Promise<number> {
  let report: Awaited<ReturnType<RoomPersistence['load']>>;
  try {
    report = await persistence.load();
  } catch (err) {
    // Saved rooms are a nice-to-have: a bad rooms folder must never stop the server starting.
    console.error('[rooms] could not read saved rooms, starting with none:', err);
    return 0;
  }
  let restored = 0;
  for (const { party, savedAt } of report.rooms) {
    const clash =
      party.status !== 'finished' &&
      [...party.players.values()].some((p) => !p.quit && gameEngine.findLiveParty(p.userId));
    if (clash || partyStore.get(party.roomCode)) {
      console.warn(`[rooms] skipping ${party.roomCode}: a player in it is already in another restored room`);
      await persistence.discard(party.roomCode);
      continue;
    }
    gameEngine.restoreParty(party);
    persistence.adopt(party, savedAt);
    restored += 1;
  }
  if (restored || report.expired.length || report.invalid.length) {
    console.log(
      `[rooms] restored ${restored} room(s); dropped ${report.expired.length} expired, skipped ${report.invalid.length} invalid`
    );
  }
  return restored;
}

/** Listens on `port` (0 = any free port) on 0.0.0.0, so other devices on the same LAN can reach it. Resolves with the bound port. */
export async function startServer(port: number, options: ServerOptions = {}): Promise<BingoServer & { port: number }> {
  const server = createBingoServer(options);
  // Rooms come back before anyone can connect, so a reconnecting player finds theirs.
  await server.restoreRooms();
  // Game night timers come back from the saved file; nothing stale is sent (see GameNightService.process).
  await gameNightService.recover().catch((err) => console.error('[gamenight] could not rebuild timers:', err));
  // Seasons that ended while the server was down are frozen now, and the month rollover timer starts.
  await seasonService.start().catch((err) => console.error('[seasons] could not start:', err));
  return new Promise((resolve) => {
    server.httpServer.listen(port, '0.0.0.0', () => {
      const address = server.httpServer.address();
      const boundPort = typeof address === 'object' && address ? address.port : port;
      resolve({ ...server, port: boundPort });
    });
  });
}

import express from 'express';
import cors from 'cors';
import { createServer, Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { authRouter } from './auth/auth.routes';
import { adminRouter } from './admin/admin.routes';
import { playersRouter } from './players/players.routes';
import { userStore } from './db/userStore';
import { registerSocketHandlers, SocketOptions } from './socket/socket';
import { allowedOriginsFromEnv, corsDelegate, requestOriginAllowed } from './security/origins';

/** Matches the reverse proxy's route so requests behind /bingo (LAN nginx container and the public Cloudflare deploy alike) reach this same endpoint. */
export const SOCKET_IO_PATH = '/bingo/socket.io';
/** Largest socket.io message accepted, in bytes. */
export const MAX_HTTP_BUFFER_SIZE = 16_000;

export interface ServerOptions extends SocketOptions {
  /** Extra browser origins allowed to call the API and open sockets. Defaults to ALLOWED_ORIGINS; same-origin is always allowed. */
  allowedOrigins?: string[];
}

export interface BingoServer {
  httpServer: HttpServer;
  io: Server;
  /** Stops background work (presence watchdog) and closes every connection plus the HTTP server. */
  close(): Promise<void>;
}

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
  app.use('/api/admin', adminRouter);
  app.use('/api/players', playersRouter);
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  return app;
}

/** Builds the HTTP + Socket.IO server without listening, so tests can boot it on an ephemeral port. */
export function createBingoServer(options: ServerOptions = {}): BingoServer {
  const allowedOrigins = options.allowedOrigins ?? allowedOriginsFromEnv();
  const httpServer = createServer(createApp(allowedOrigins));
  // Every legitimate event is a few hundred bytes (a 25-number board at most);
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
  return {
    httpServer,
    io,
    close: () =>
      new Promise<void>((resolve) => {
        stopSocketHandlers();
        // io.close also closes the attached HTTP server. Then let game-end saves still in flight finish.
        io.close(() => {
          userStore.flush().then(resolve, resolve);
        });
      }),
  };
}

/** Listens on `port` (0 = any free port) on 0.0.0.0, so other devices on the same LAN can reach it. Resolves with the bound port. */
export function startServer(port: number, options: ServerOptions = {}): Promise<BingoServer & { port: number }> {
  const server = createBingoServer(options);
  return new Promise((resolve) => {
    server.httpServer.listen(port, '0.0.0.0', () => {
      const address = server.httpServer.address();
      const boundPort = typeof address === 'object' && address ? address.port : port;
      resolve({ ...server, port: boundPort });
    });
  });
}

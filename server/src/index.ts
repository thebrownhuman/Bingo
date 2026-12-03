import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { authRouter } from './auth/auth.routes';
import { adminRouter } from './admin/admin.routes';
import { playersRouter } from './players/players.routes';
import { registerSocketHandlers } from './socket/socket';

const PORT = Number(process.env.PORT) || 3000;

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
app.use(cors());
app.use(express.json());
app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api/players', playersRouter);
app.get('/api/health', (_req, res) => res.json({ ok: true }));

const httpServer = createServer(app);
// Path matches the reverse proxy's route so requests behind /bingo (LAN nginx
// container and the public Cloudflare deploy alike) reach this same endpoint.
const io = new Server(httpServer, { cors: { origin: '*' }, path: '/bingo/socket.io' });
registerSocketHandlers(io);

// Bind to 0.0.0.0 (not just localhost) so other devices on the same LAN can reach this server.
httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Bingo Party server listening on port ${PORT}`);
  console.log('Other devices on the same WiFi can connect using this machine\'s LAN IP.');
});

/**
 * Starts the real Bingo server for the e2e run, from source, in this process.
 *
 * 1. Wipes E2E_DATA_DIR (a throwaway players folder).
 * 2. Runs the server's own seed (admin + player1-4) with passwords from env.
 * 3. Copies the seeded admin to the extra admin usernames in E2E_EXTRA_ADMINS,
 *    so tests in parallel projects each drive their own admin account (the
 *    server allows one live session per account).
 * 4. Clears the forced password change the seed sets on every account, so
 *    these accounts sign straight in to the lobby. (Accounts the tests create
 *    or reset through the admin API keep the flag, as in production.)
 * 5. Starts the server on PORT, saving live rooms under E2E_DATA_DIR/rooms.
 * 6. If E2E_CONTROL_PORT is set, listens there on localhost for
 *    POST /restart (add ?dropRooms=1 to delete the saved rooms first): the
 *    server closes the way it does on SIGTERM and starts again on the same
 *    port, so restart.spec.ts can check that parties survive a restart.
 *    POST /gamenight/start?id=<night>&inMs=<ms> moves one game night's start
 *    to <ms> from now (game-night.spec.ts: no real waiting for reminders and
 *    the start; other nights, and other tests' nights, are not touched).
 *    POST /seasons/seed?user=<id>&month=<YYYY-MM>&day=<1-28>&won=<0|1>&n=<count>
 *    records <count> finished two-player games for that account in a past IST
 *    month, then freezes that season (seasons.spec.ts: no waiting for a month
 *    to end). Only that season's archive is replaced.
 *
 * Playwright's webServer passes every value in through env (see playwright.config.ts).
 */
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');

const serverDir = path.resolve(__dirname, '..', '..', 'server');
const dataDir = process.env.E2E_DATA_DIR;
if (!dataDir) throw new Error('E2E_DATA_DIR is not set');

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(path.join(dataDir, 'players'), { recursive: true });
process.env.BINGO_PLAYERS_DIR = path.join(dataDir, 'players');
process.env.BINGO_ROOMS_DIR = path.join(dataDir, 'rooms');
process.env.BINGO_AVATARS_DIR = path.join(dataDir, 'avatars');
process.env.BINGO_DAILY_FILE = path.join(dataDir, 'daily.json');
process.env.BINGO_GAMENIGHT_FILE = path.join(dataDir, 'gamenights.json');
process.env.BINGO_SEASONS_FILE = path.join(dataDir, 'seasons.json');
// Every browser signs in from 127.0.0.1, several parties at once across the
// test workers: lift the per-IP cap on password checks well clear of that.
process.env.PASSWORD_JOBS_PER_IP ??= '1000';
// Every login page view asks for a passkey challenge (autofill): same reason.
process.env.SIGN_IN_BEGINS_PER_IP ??= '100000';

// Transpile the server's TypeScript on the fly with its own ts-node.
const serverRequire = createRequire(path.join(serverDir, 'package.json'));
serverRequire('ts-node').register({
  project: path.join(serverDir, 'tsconfig.json'),
  transpileOnly: true,
});

const { runSeed } = serverRequire('./src/db/seed.ts');
const { userStore } = serverRequire('./src/db/userStore.ts');

/** Seeds the accounts; every save is awaited, so the server starts with them all on disk. */
async function seed() {
  await runSeed([], process.env, undefined, (line) => console.log(`[seed] ${line}`));
  const seededAdmin = userStore.byUsername('admin');
  for (const username of (process.env.E2E_EXTRA_ADMINS ?? '').split(',').filter(Boolean)) {
    if (userStore.byUsername(username)) continue;
    await userStore.upsert({ ...seededAdmin, id: randomUUID(), username, displayName: `Admin ${username}`, games: [] });
    console.log(`[seed] Copied admin to: ${username}`);
  }
  for (const user of userStore.all()) {
    if (user.mustChangePassword) await userStore.upsert({ ...user, mustChangePassword: false });
  }
  console.log('[seed] Cleared the forced password change on the seeded accounts');
}

const http = require('node:http');
const { startServer } = serverRequire('./src/app.ts');
const { installProcessHandlers } = serverRequire('./src/process.handlers.ts');
const { roomsDirFromEnv } = serverRequire('./src/party/room.persistence.ts');
const { gameNightService } = serverRequire('./src/gamenight/gamenight.service.ts');
const { seasonService } = serverRequire('./src/seasons/season.service.ts');
const { seasonStart } = serverRequire('./src/seasons/season.time.ts');

const port = Number(process.env.PORT) || 3000;
const roomsDir = roomsDirFromEnv();
let server;

async function start() {
  server = await startServer(port, { roomsDir });
  console.log(`Bingo Party server listening on port ${server.port}`);
}

/** Test-only: a restart in this process, through the same close and boot paths a redeploy takes. */
async function restart(dropRooms) {
  await server.close();
  if (dropRooms) fs.rmSync(roomsDir, { recursive: true, force: true });
  await start();
}

/** Test-only: past-month games for one account, then that season frozen with its badges. */
async function seedSeason(params) {
  const userId = params.get('user') ?? '';
  const month = params.get('month') ?? '';
  const day = Math.min(28, Math.max(1, Number(params.get('day')) || 10));
  const won = params.get('won') === '1';
  const count = Math.min(20, Math.max(1, Number(params.get('n')) || 1));
  if (!userStore.byId(userId)) throw new Error('no such user');
  // Noon IST on that day of that month: well inside it, whatever the machine's time zone.
  const at = seasonStart(month) + (day - 1) * 86_400_000 + 12 * 3_600_000;
  for (let i = 0; i < count; i++) {
    userStore.recordGame(userId, {
      roomCode: `S${month.replace('-', '')}${day}${i}${randomUUID().slice(0, 4)}`.toUpperCase(),
      playedAt: new Date(at + i * 60_000).toISOString(),
      opponents: ['Seed Opponent'],
      seats: 2,
      won,
    });
  }
  await seasonService.refreezeForTests(month);
}

/** Test-only control: POST /restart, on localhost (see the header comment). */
function listenForRestarts(controlPort) {
  http
    .createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/gamenight/start') {
        gameNightService.moveStartForTests(url.searchParams.get('id') ?? '', Number(url.searchParams.get('inMs'))).then(
          (moved) => res.writeHead(moved ? 204 : 404).end(),
          (err) => res.writeHead(500).end(String(err)),
        );
        return;
      }
      if (req.method === 'POST' && url.pathname === '/seasons/seed') {
        seedSeason(url.searchParams).then(
          () => res.writeHead(204).end(),
          (err) => res.writeHead(500).end(String(err)),
        );
        return;
      }
      if (req.method !== 'POST' || url.pathname !== '/restart') {
        res.writeHead(404).end();
        return;
      }
      restart(url.searchParams.get('dropRooms') === '1').then(
        () => res.writeHead(204).end(),
        (err) => {
          console.error('[e2e] restart failed:', err);
          res.writeHead(500).end(String(err));
        },
      );
    })
    .listen(controlPort, '127.0.0.1', () => console.log(`[e2e] restart control on port ${controlPort}`));
}

seed()
  .then(start)
  .then(() => {
    installProcessHandlers({ close: () => server.close() });
    const controlPort = Number(process.env.E2E_CONTROL_PORT);
    if (controlPort) listenForRestarts(controlPort);
  })
  .catch((err) => {
    console.error('[e2e] server failed to start:', err);
    process.exit(1);
  });

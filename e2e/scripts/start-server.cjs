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
 * 5. Starts the server on PORT.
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

// Transpile the server's TypeScript on the fly with its own ts-node.
const serverRequire = createRequire(path.join(serverDir, 'package.json'));
serverRequire('ts-node').register({
  project: path.join(serverDir, 'tsconfig.json'),
  transpileOnly: true,
});

const { runSeed } = serverRequire('./src/db/seed.ts');
const { userStore } = serverRequire('./src/db/userStore.ts');

// Seeding and account saves are async: wait for every one before the server starts.
(async () => {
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

  serverRequire('./src/index.ts');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

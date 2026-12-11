/**
 * npm run bot:demo
 * 10 bot games at once on the real engine; see src/bot/bot.demo.ts.
 * The player store is pointed at an empty temp dir BEFORE the engine loads,
 * so nothing real is ever read or written.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-bot-demo-'));
process.env.BINGO_PLAYERS_DIR = dataDir;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runDemo } = require('../../src/bot/bot.demo') as typeof import('../../src/bot/bot.demo');

runDemo()
  .then(({ ok }) => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (!ok) {
      console.error('Demo finished with leaks or the pool not back to one warm bot.');
      process.exitCode = 1;
    }
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });

/**
 * npm run bot:bench [-- gamesPerTable]
 * Pure simulation, no engine: see src/bot/bot.bench.ts.
 */
import { formatBench, formatFairness, runBench, runFairness } from '../../src/bot/bot.bench';

const games = Number(process.argv[2]) || 4000;
const started = Date.now();
const rows = runBench(games);
console.log(formatBench(rows, games));
console.log('\n' + formatFairness(runFairness(games * 5)));
console.log(`\n(${((Date.now() - started) / 1000).toFixed(1)} s)`);

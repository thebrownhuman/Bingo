/**
 * npm run god:fit [-- games=400 size=5|6 levels=normal,hard,lethal seats=2,4,8]
 * Fits BOT_MODELS (godSearch.ts): plays bot games, and for every call of the
 * bot under study finds the mixture of greedy / chase / low / uniform that
 * gives its real calls the highest likelihood (EM on the mixture weights).
 *
 * The bot sits where a live bot sits: it sees the other seats' public bot
 * badges (Lethal reads them), and its board style follows the same rule.
 * Two tables per seat count: `mix` (one hard bot and people who call at
 * random) and `same` (every other seat the same level as the bot under study).
 * Prints, per cell, the fitted mixture and the mean log-likelihood of the
 * calls under it, next to the mean under the BOT_MODELS now in the code
 * (`now`), and ends with the pooled fit over all cells of a level.
 */
import { BotView, CallEntry, Level, chooseCall, chooseLayout, layoutStyleFor, linesOn, seededRng, shuffleWith } from '../../src/bot/bot.strategy';
import { BOT_MODELS, callComponents } from '../../src/godmode/godSearch';
import { boardSpec } from '../../src/game/board.util';

type Row = [number, number, number, number];
type Comp = 'mix' | 'same';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const games = Number(args.games ?? 400);
const size = args.size === '6' ? 6 : 5;
const levels = (args.levels ?? 'normal,hard,lethal').split(',') as Level[];
const seatCounts = (args.seats ?? '2,4,8').split(',').map(Number);
const { max, linesToWin } = boardSpec(size);

function collect(level: Level, tableSize: number, comp: Comp): Row[] {
  const rows: Row[] = [];
  const rng = seededRng(99 + tableSize + (comp === 'same' ? 500 : 0) + size * 7);
  for (let g = 0; g < games; g++) {
    // Seat 0 is the bot under study. 'mix': one hard bot, the rest random-calling people. 'same': all bots of its level.
    const levels: (Level | null)[] = [level, ...Array.from({ length: tableSize - 1 }, (_, i) => (comp === 'same' ? level : i === 0 ? 'hard' : null) as Level | null)];
    const isBot = levels.map((l) => l !== null);
    const badges = levels.map((l) => (l ? { level: l } : null));
    const layouts = levels.map((l, i) => (l ? chooseLayout(rng, layoutStyleFor(l, isBot.filter((_, j) => j !== i)), size) : chooseLayout(rng, 'random', size)));
    const ids = levels.map((_, i) => `p${i}`);
    const order = shuffleWith(levels.map((_, i) => i), rng);
    const called: number[] = [];
    const calls: CallEntry[] = [];
    for (let t = 0; called.length < max; t++) {
      const s = order[t % order.length];
      const view: BotView = { yourLayout: layouts[s], calledNumbers: called, calls, players: ids.map((userId, j) => ({ userId, linesCompleted: linesOn(layouts[j], called), quit: false, bot: badges[j] })) };
      const n = levels[s]
        ? chooseCall(view, ids[s], levels[s]!, rng)
        : (() => {
            const left = Array.from({ length: max }, (_, i) => i + 1).filter((x) => !called.includes(x));
            return left[Math.floor(rng() * left.length)];
          })();
      if (s === 0) rows.push(callComponents(layouts[s], called, n));
      called.push(n);
      calls.push({ number: n, byUserId: ids[s] });
      if (layouts.some((l) => linesOn(l, called) >= linesToWin)) break;
    }
  }
  return rows;
}

function em(rows: Row[]): number[] {
  let w = [0.25, 0.25, 0.25, 0.25];
  for (let it = 0; it < 500; it++) {
    const acc = [0, 0, 0, 0];
    for (const r of rows) {
      const mix = r.reduce((a, p, i) => a + w[i] * p, 0);
      r.forEach((p, i) => (acc[i] += (w[i] * p) / mix));
    }
    w = acc.map((a) => a / rows.length);
  }
  return w;
}

const meanLL = (rows: Row[], w: readonly number[]) => rows.reduce((a, r) => a + Math.log(Math.max(1e-12, r.reduce((x, p, i) => x + w[i] * p, 0))), 0) / rows.length;
const fmt = (w: readonly number[]) => `greedy ${w[0].toFixed(3)} chase ${w[1].toFixed(3)} low ${w[2].toFixed(3)} uniform ${w[3].toFixed(3)}`;

console.log(`${size}x${size}, ${games} games per cell`);
for (const level of levels) {
  const pooled: Row[] = [];
  const cur = level === 'easy' ? null : BOT_MODELS[level as keyof typeof BOT_MODELS];
  const curW = cur ? [cur.greedy, cur.chase, cur.low, cur.uniform] : null;
  for (const n of seatCounts)
    for (const comp of ['mix', 'same'] as Comp[]) {
      if (n === 2 && comp === 'same' && level === 'hard') {
        // 2p mix is already one hard bot; for hard it is the same table.
      }
      const rows = collect(level, n, comp);
      pooled.push(...rows);
      const w = em(rows);
      console.log(`${level} @${n}p ${comp}: ${fmt(w)}  (calls ${rows.length}, mean log-lik ${meanLL(rows, w).toFixed(3)}${curW ? `, now ${meanLL(rows, curW).toFixed(3)}` : ''})`);
    }
  const w = em(pooled);
  console.log(`${level} POOLED: ${fmt(w)}  (calls ${pooled.length}, mean log-lik ${meanLL(pooled, w).toFixed(3)}${curW ? `, now ${meanLL(pooled, curW).toFixed(3)} with ${fmt(curW)}` : ''})`);
}

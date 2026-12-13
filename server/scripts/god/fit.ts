/**
 * npm run god:fit [-- games=400]
 * Fits BOT_MODELS (godSearch.ts) for hard and lethal: plays bot games, and
 * for every bot call finds the mixture of greedy / chase / low / uniform that
 * gives their real calls the highest likelihood (EM on the mixture weights).
 */
import { BotView, CallEntry, Level, chooseCall, chooseLayout, layoutStyleFor, linesOn, seededRng, shuffleWith } from '../../src/bot/bot.strategy';
import { callComponents } from '../../src/godmode/godSearch';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const games = Number(args.games ?? 400);

function collect(level: Level, tableSize: number): [number, number, number, number][] {
  const rows: [number, number, number, number][] = [];
  const rng = seededRng(99 + tableSize);
  for (let g = 0; g < games; g++) {
    // The bot under study faces random-board humans and one hard bot, so its layout style is the live one.
    const levels: (Level | null)[] = [level, ...Array.from({ length: tableSize - 1 }, (_, i) => (i === 0 ? 'hard' : null) as Level | null)];
    const isBot = levels.map((l) => l !== null);
    const layouts = levels.map((l, i) => (l ? chooseLayout(rng, layoutStyleFor(l, isBot.filter((_, j) => j !== i))) : chooseLayout(rng, 'random')));
    const ids = levels.map((_, i) => `p${i}`);
    const order = shuffleWith(levels.map((_, i) => i), rng);
    const called: number[] = [];
    const calls: CallEntry[] = [];
    for (let t = 0; called.length < 25; t++) {
      const s = order[t % order.length];
      const view: BotView = { yourLayout: layouts[s], calledNumbers: called, calls, players: ids.map((userId, j) => ({ userId, linesCompleted: linesOn(layouts[j], called), quit: false })) };
      const n = levels[s] ? chooseCall(view, ids[s], levels[s]!, rng) : (() => { const left = Array.from({ length: 25 }, (_, i) => i + 1).filter((x) => !called.includes(x)); return left[Math.floor(rng() * left.length)]; })();
      if (s === 0) rows.push(callComponents(layouts[s], called, n));
      called.push(n);
      calls.push({ number: n, byUserId: ids[s] });
      if (layouts.some((l) => linesOn(l, called) >= 5)) break;
    }
  }
  return rows;
}

function em(rows: [number, number, number, number][]): number[] {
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

for (const level of ['normal', 'hard', 'lethal'] as Level[]) {
  for (const size of [2, 4]) {
    const rows = collect(level, size);
    const w = em(rows);
    const ll = rows.reduce((a, r) => a + Math.log(r.reduce((x, p, i) => x + w[i] * p, 0)), 0) / rows.length;
    console.log(`${level} @${size}p: greedy ${w[0].toFixed(3)} chase ${w[1].toFixed(3)} low ${w[2].toFixed(3)} uniform ${w[3].toFixed(3)}  (calls ${rows.length}, mean log-lik ${ll.toFixed(3)})`);
  }
}

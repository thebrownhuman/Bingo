/**
 * npm run badges:fast [-- games=200000 seed=1]
 *
 * How rare a fast win is on each board size, to set the 6x6 Speedster and
 * Perfect card thresholds at the same rarity as 5x5's (17 and 16 calls).
 * Plays tables of 2-4 seats drawn from bots (normal, hard), human-like
 * callers, or both and prints, per size, the share of games won in at
 * most t calls. See profile/badges.ts for the numbers chosen.
 */
import { seededRng } from '../../src/bot/bot.rng';
import { SeatKind, simulateGame } from '../../src/bot/bot.sim';

const arg = (name: string, fallback: string) => process.argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const games = Number(arg('games', '200000'));
const seed = Number(arg('seed', '1'));

const BOTS: SeatKind[] = [
  { kind: 'bot', level: 'normal' },
  { kind: 'bot', level: 'hard' },
];
const PEOPLE: SeatKind[] = [{ kind: 'biased' }, { kind: 'lazy' }, { kind: 'lowFirst' }, { kind: 'random' }];
/** Each table draws its seats from one of these. */
const MIXES: Record<string, SeatKind[]> = { bots: BOTS, people: PEOPLE, mixed: [...BOTS, ...PEOPLE] };

const started = Date.now();
const results: string[] = [];
for (const [mix, kinds] of Object.entries(MIXES)) {
  const share = new Map<number, number[]>();
  for (const size of [5, 6] as const) {
    const rng = seededRng(seed * 101 + size + mix.length);
    const hist = new Array(size * size + 1).fill(0);
    for (let g = 0; g < games; g++) {
      const players = 2 + Math.floor(rng() * 3);
      const seats = Array.from({ length: players }, () => kinds[Math.floor(rng() * kinds.length)]);
      hist[simulateGame(seats, rng, size).calls]++;
    }
    let cum = 0;
    share.set(size, hist.map((h) => (cum += h) / games));
  }
  const s5 = share.get(5)!;
  const s6 = share.get(6)!;
  console.log(`\n${mix}: share of games won in at most t calls (${games} games per size)`);
  console.log('t(5x5)  share       t(6x6)  share');
  for (let t = 16; t <= 20; t++) console.log(`${String(t).padStart(6)}  ${(100 * s5[t]).toFixed(2).padStart(7)}%   ${String(t + 8).padStart(6)}  ${(100 * s6[t + 8]).toFixed(2).padStart(7)}%`);
  for (const [name, t5] of [['Perfect card', 16], ['Speedster', 17]] as const) {
    // The 6x6 threshold whose share is nearest the 5x5 one, on a log scale.
    let best = 24;
    for (let t = 24; t <= 36; t++) if (Math.abs(Math.log((s6[t] || 1e-12) / s5[t5])) < Math.abs(Math.log((s6[best] || 1e-12) / s5[t5]))) best = t;
    results.push(`${mix.padEnd(7)} ${name.padEnd(13)} 5x5 <= ${t5}: ${(100 * s5[t5]).toFixed(2)}%   nearest 6x6: <= ${best}: ${(100 * s6[best]).toFixed(2)}%`);
  }
}
console.log('\n' + results.join('\n'));
console.log(`\n(${((Date.now() - started) / 1000).toFixed(1)} s)`);

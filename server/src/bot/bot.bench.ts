/**
 * Benchmark tables for `npm run bot:bench`: thousands of pure simulated
 * games (no engine, no timers) per table, reporting each seat's win share
 * against its fair share 1/N (co-wins split), with a 95% CI.
 */
import { Level, LEVELS, seededRng } from './bot.strategy';
import { PositionStats, SeatKind, runPositions, runTable } from './bot.sim';

export interface BenchRow {
  players: number;
  table: string;
  seat: string;
  share: number;
  ci95: number;
  fair: number;
}

const bot = (level: Level, layout: 'exploit' | 'random' = 'exploit'): SeatKind => ({ kind: 'bot', level, layout });
const many = (seat: SeatKind, n: number): SeatKind[] => Array.from({ length: n }, () => seat);

/**
 * The tables. 'lazy' seats are never stacked: patterned boards (row-major,
 * column-major and their reversals) share the same 12 line sets, so a table
 * of lazy humans co-wins together almost every game, which says nothing
 * about the bot. One lazy human among random callers is the realistic mix.
 */
export function benchTables(n: number): { name: string; seats: SeatKind[] }[] {
  const others = n - 1;
  const lazyMix = (): SeatKind[] => [{ kind: 'lazy' }, ...many({ kind: 'random' }, n - 2)];
  const lazyName = n === 2 ? '1 lazy' : `1 lazy + ${n - 2} random`;
  const tables: { name: string; seats: SeatKind[] }[] = [];
  for (const level of LEVELS) {
    tables.push({ name: `${level} vs ${others} random`, seats: [bot(level), ...many({ kind: 'random' }, others)] });
    tables.push({ name: `${level} vs ${others} lowFirst`, seats: [bot(level), ...many({ kind: 'lowFirst' }, others)] });
    tables.push({ name: `${level} vs ${lazyName}`, seats: [bot(level), ...lazyMix()] });
  }
  // Layout ablation: same caller, random board, against low-first humans.
  tables.push({ name: `normal(rndLayout) vs ${others} lowFirst`, seats: [bot('normal', 'random'), ...many({ kind: 'lowFirst' }, others)] });
  if (n === 2) {
    tables.push({ name: 'hard vs normal', seats: [bot('hard'), bot('normal')] });
    tables.push({ name: 'normal vs easy', seats: [bot('normal'), bot('easy')] });
    tables.push({ name: 'hard vs easy', seats: [bot('hard'), bot('easy')] });
  } else if (n === 4) {
    tables.push({ name: 'hard, normal, easy, random', seats: [bot('hard'), bot('normal'), bot('easy'), { kind: 'random' }] });
    tables.push({ name: 'hard, normal, lazy, random', seats: [bot('hard'), bot('normal'), { kind: 'lazy' }, { kind: 'random' }] });
  } else {
    tables.push({
      name: '2 hard, 2 normal, 2 easy, random, lazy',
      seats: [bot('hard'), bot('hard'), bot('normal'), bot('normal'), bot('easy'), bot('easy'), { kind: 'random' }, { kind: 'lazy' }],
    });
    tables.push({ name: 'hard, normal, lazy, 5 random', seats: [bot('hard'), bot('normal'), { kind: 'lazy' }, ...many({ kind: 'random' }, 5)] });
  }
  return tables;
}

export function runBench(games: number, seed = 2026, sizes: number[] = [2, 4, 8]): BenchRow[] {
  const rows: BenchRow[] = [];
  for (const n of sizes) {
    for (const { name, seats } of benchTables(n)) {
      const rng = seededRng(seed + n * 1000 + rows.length);
      for (const s of runTable(seats, games, rng)) {
        rows.push({ players: n, table: name, seat: s.label, share: s.mean, ci95: s.ci95, fair: s.fair });
      }
    }
  }
  return rows;
}

export function formatBench(rows: BenchRow[], games: number): string {
  const pct = (x: number) => (100 * x).toFixed(1);
  const lines = [
    `Games per table: ${games}. Share = average win share per seat of that kind (co-wins split). x fair = share / (1/N).`,
    '',
    '| N | table | seat | win share % | 95% CI ± | fair % | x fair |',
    '|---|---|---|---:|---:|---:|---:|',
  ];
  for (const r of rows) {
    lines.push(`| ${r.players} | ${r.table} | ${r.seat} | ${pct(r.share)} | ${pct(r.ci95)} | ${pct(r.fair)} | ${(r.share / r.fair).toFixed(2)} |`);
  }
  return lines.join('\n');
}

/** All-hard tables: is the game fair by turn position when every seat plays the same strong strategy? */
export interface FairnessTable extends PositionStats {
  layout: 'exploit' | 'random';
}

/** Product layout ('exploit') and random layouts, to tell a layout effect from a turn-position one. */
export function runFairness(games: number, seed = 2026, sizes: number[] = [2, 4, 8]): FairnessTable[] {
  const out: FairnessTable[] = [];
  for (const layout of ['exploit', 'random'] as const) {
    for (const n of sizes) out.push({ layout, ...runPositions(bot('hard', layout), n, games, seededRng(seed + 77 * n + (layout === 'random' ? 1 : 0))) });
  }
  return out;
}

export function formatFairness(stats: FairnessTable[]): string {
  const pct = (x: number) => (100 * x).toFixed(1);
  const lines = [
    'All-hard tables: win share by turn position (1 = calls first), co-wins split. "*" = 95% CI excludes the fair share.',
    '',
    '| layout | N | games | position | win share % | 95% CI ± | fair % | x fair |',
    '|---|---|---:|---:|---:|---:|---:|---:|',
  ];
  for (const s of stats) {
    s.byPosition.forEach((p, i) => {
      const off = Math.abs(p.mean - s.fair) > p.ci95 ? ' *' : '';
      lines.push(`| ${s.layout} | ${s.players} | ${s.games} | ${i + 1} | ${pct(p.mean)}${off} | ${pct(p.ci95)} | ${pct(s.fair)} | ${(p.mean / s.fair).toFixed(2)} |`);
    });
  }
  lines.push('', '| layout | N | co-win rate % | avg calls to finish |', '|---|---|---:|---:|');
  for (const s of stats) lines.push(`| ${s.layout} | ${s.players} | ${pct(s.coWinRate)} | ${s.avgCalls.toFixed(2)} |`);
  return lines.join('\n');
}

/**
 * npm run bot:teams [-- games=2000 levels=hard,lethal sizes=5,6 blind=both tables=all seed=1 samples=120 compare=aware]
 *
 * Teams win rate of team-aware bots against the bots as they were before
 * (no team labels, no teammates' boards: teammates looked like opponents).
 * Each game puts the aware bots on one team and the old ones on the other,
 * alternating colours, so turn order and colour even out: 50% means no
 * gain. Tables:
 *
 *   bots 2v2, 3v3   bots only, on random boards (their own 'exploit'
 *                   boards make nearly every all-bot game a draw on call 16)
 *   1p+1b, 1p+2b    each team is a person (label-biased human-like caller)
 *                   and one or two bots on the boards bots pick live
 *
 * compare=badges instead puts team-aware bots on both teams, one team's
 * Lethal reading the bot badges and the other's not (`badges: false`); only
 * the 1p+ tables show a difference, since all-bot tables use random boards.
 *
 * Pure simulation, no engine: see simulateTeamGame in bot.sim.ts.
 */
import { seededRng } from '../../src/bot/bot.rng';
import { Level } from '../../src/bot/bot.strategy';
import { TeamSeat, TeamSimOptions, simulateTeamGame } from '../../src/bot/bot.sim';
import type { TeamId } from '../../src/types';

const arg = (name: string, fallback: string) => process.argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const games = Number(arg('games', '2000'));
const levels = arg('levels', 'hard,lethal').split(',') as Level[];
const sizes = arg('sizes', '5,6').split(',').map(Number) as (5 | 6)[];
const blindArg = arg('blind', 'both');
const blinds = blindArg === 'both' ? [false, true] : [blindArg === 'true' || blindArg === 'yes'];
const seed = Number(arg('seed', '1'));
const tablesArg = arg('tables', 'all');
const samples = Number(arg('samples', '120'));
/** compare=badges: both teams team-aware; one team's lethal reads the bot badges, the other's doesn't (badges: false). */
const compare = arg('compare', 'aware');

/** Per team: how many people, how many bots, and the bots' boards. */
const TABLES: { name: string; people: number; bots: number; layouts: TeamSimOptions['layouts'] }[] = [
  { name: 'bots 2v2', people: 0, bots: 2, layouts: 'random' },
  { name: 'bots 3v3', people: 0, bots: 3, layouts: 'random' },
  { name: '1p+1b', people: 1, bots: 1, layouts: 'bot' },
  { name: '1p+2b', people: 1, bots: 2, layouts: 'bot' },
];

console.log(
  compare === 'badges'
    ? `Teams: bots reading the bot badges vs the same bots without them (both team-aware), ${games} games per row (the badge-reading team's share; a draw counts half)\n`
    : `Teams: team-aware bots vs the old bots, ${games} games per row (the aware team's share of wins; a draw counts half)\n`,
);
console.log('level   table      size  blind   aware win%   ±2se   draws   calls');
const started = Date.now();
for (const level of levels) {
  for (const table of TABLES.filter((t) => tablesArg === 'all' || tablesArg.split(',').includes(t.name))) {
    for (const size of sizes) {
      for (const blind of blinds) {
        const rng = seededRng(seed * 7919 + table.name.length * 31 + table.bots * 13 + size * 7 + (blind ? 1 : 0) + level.length);
        let aware = 0;
        let sq = 0;
        let draws = 0;
        let calls = 0;
        for (let g = 0; g < games; g++) {
          const awareTeam: TeamId = g % 2 === 0 ? 'red' : 'blue';
          const seats: TeamSeat[] = [];
          for (const team of ['red', 'blue'] as TeamId[]) {
            for (let i = 0; i < table.people; i++) seats.push({ level: 'person', team, aware: false });
            for (let i = 0; i < table.bots; i++) {
              if (compare === 'badges') seats.push({ level, team, aware: true, ...(team === awareTeam ? {} : { lethal: { badges: false } }) });
              else seats.push({ level, team, aware: team === awareTeam });
            }
          }
          const r = simulateTeamGame(seats, rng, { size, blind, layouts: table.layouts, lethal: { budgetMs: Infinity, maxSamples: samples } });
          const s = awareTeam === 'red' ? r.red : r.blue;
          aware += s;
          sq += s * s;
          if (r.red === r.blue) draws++;
          calls += r.calls;
        }
        const mean = aware / games;
        const se = Math.sqrt(Math.max(0, sq / games - mean * mean) / games);
        console.log(
          `${level.padEnd(8)}${table.name.padEnd(11)}${`${size}x${size}`.padEnd(6)}${(blind ? 'yes' : 'no').padEnd(8)}${(100 * mean).toFixed(1).padStart(10)}  ${(200 * se).toFixed(1).padStart(5)}  ${((100 * draws) / games).toFixed(0).padStart(5)}%  ${(calls / games).toFixed(1).padStart(6)}`,
        );
      }
    }
  }
}
console.log(`\n(${((Date.now() - started) / 1000).toFixed(1)} s)`);

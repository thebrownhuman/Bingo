# Bot and suggestions study

Status: DRAFT (baseline only; ceiling, phase split, cost and God mode sections follow).

Questions:
1. Can the Lethal bot be made stronger?
2. If yes, how? Ideas ranked by gain and cost.
3. How can God mode suggestions be made a lot better?

No game, bot or suggestion code was changed. All numbers come from
`npm run bot:study` (new: `server/src/bot/bot.study.ts`,
`server/scripts/bot/study.ts`).

## Method

- One simulated game per seed, the same rules as the engine (random turn
  order, every call marks every board, 5 lines to win on 5x5 and 6 on 6x6,
  co-winners share).
- Seat 0 is the player under test. The other seats are the real bots (their
  own code, their own board style) or the scripted human-like callers from
  `bot.sim.ts`:
  - `biased`: random board, half its calls greedy, half low numbers;
  - `random`: random board, random calls;
  - `lazy`: a 1..25 patterned board, greedy calls.
- The deal (opponent boards, turn order) depends only on the seed. Every
  variant of seat 0 plays the same deals, so differences are paired per game.
- Win share: 1 for a win alone, 1/k for k co-winners. ± is a 95% confidence
  interval. Δ is the paired difference to the first variant, in points.
- Lethal runs with its live settings: a 20 ms budget and up to 240 sampled
  opponent boards.

## 1. Where Lethal stands today

1000 games per cell (126,000 games, 132 s on 24 threads). Seat 0 is Lethal,
easy or hard; the opponents are all of one kind.

| table | fair | lethal | easy | hard | Δ easy | Δ hard |
|---|---:|---:|---:|---:|---:|---:|
| 5x5 2p vs 1 easy | 50.0 | 97.0 ± 0.8 | 48.4 ± 2.5 | 95.4 ± 1.0 | -48.7 ± 2.6 | -1.7 ± 1.2 |
| 5x5 2p vs 1 normal | 50.0 | 57.1 ± 2.6 | 5.6 ± 1.1 | 49.4 ± 2.1 | -51.5 ± 2.9 | -7.7 ± 3.2 |
| 5x5 2p vs 1 hard | 50.0 | 59.0 ± 2.6 | 4.3 ± 0.9 | 48.8 ± 2.1 | -54.7 ± 2.7 | -10.2 ± 3.2 |
| 5x5 2p vs 1 lethal | 50.0 | 54.0 ± 2.6 | 3.0 ± 0.8 | 43.6 ± 2.6 | -51.0 ± 2.8 | -10.4 ± 3.6 |
| 5x5 2p vs 1 biased | 50.0 | 92.1 ± 1.5 | 27.7 ± 2.4 | 90.7 ± 1.5 | -64.4 ± 2.7 | -1.4 ± 1.8 |
| 5x5 2p vs 1 random | 50.0 | 97.5 ± 0.8 | 48.9 ± 2.5 | 96.5 ± 0.9 | -48.6 ± 2.6 | -1.1 ± 1.1 |
| 5x5 2p vs 1 lazy | 50.0 | 68.0 ± 2.4 | 3.3 ± 0.9 | 64.4 ± 2.7 | -64.8 ± 2.6 | -3.6 ± 3.3 |
| 5x5 4p vs 3 easy | 25.0 | 59.6 ± 2.5 | 24.1 ± 2.2 | 59.6 ± 2.5 | -35.5 ± 3.3 | +0.1 ± 3.1 |
| 5x5 4p vs 3 normal | 25.0 | 23.0 ± 1.1 | 11.4 ± 1.2 | 24.6 ± 1.5 | -11.6 ± 1.6 | +1.7 ± 1.6 |
| 5x5 4p vs 3 hard | 25.0 | 24.0 ± 1.2 | 10.0 ± 1.2 | 24.5 ± 1.5 | -14.0 ± 1.6 | +0.5 ± 1.7 |
| 5x5 4p vs 3 lethal | 25.0 | 25.3 ± 0.7 | 14.9 ± 1.3 | 27.6 ± 1.2 | -10.4 ± 1.4 | +2.3 ± 1.3 |
| 5x5 4p vs 3 biased | 25.0 | 68.0 ± 2.5 | 23.7 ± 2.2 | 63.4 ± 2.6 | -44.3 ± 3.2 | -4.7 ± 3.1 |
| 5x5 4p vs 3 random | 25.0 | 65.7 ± 2.5 | 25.2 ± 2.2 | 62.8 ± 2.5 | -40.5 ± 3.2 | -2.9 ± 2.9 |
| 5x5 4p vs 3 lazy | 25.0 | 2.7 ± 0.8 | 0.1 ± 0.1 | 3.0 ± 0.9 | -2.7 ± 0.8 | +0.3 ± 0.9 |
| 5x5 8p vs 7 easy | 12.5 | 26.9 ± 2.3 | 11.3 ± 1.5 | 24.7 ± 2.2 | -15.6 ± 2.6 | -2.2 ± 2.4 |
| 5x5 8p vs 7 normal | 12.5 | 11.3 ± 0.6 | 9.5 ± 1.0 | 12.9 ± 1.0 | -1.8 ± 1.2 | +1.6 ± 1.1 |
| 5x5 8p vs 7 hard | 12.5 | 10.9 ± 0.7 | 8.8 ± 0.9 | 12.2 ± 1.0 | -2.2 ± 1.1 | +1.2 ± 1.0 |
| 5x5 8p vs 7 lethal | 12.5 | 12.6 ± 0.2 | 10.9 ± 0.8 | 14.1 ± 0.8 | -1.6 ± 0.8 | +1.5 ± 0.7 |
| 5x5 8p vs 7 biased | 12.5 | 42.4 ± 2.6 | 21.8 ± 2.2 | 40.2 ± 2.6 | -20.6 ± 3.1 | -2.2 ± 2.8 |
| 5x5 8p vs 7 random | 12.5 | 28.8 ± 2.3 | 12.6 ± 1.6 | 27.2 ± 2.3 | -16.3 ± 2.5 | -1.6 ± 2.4 |
| 5x5 8p vs 7 lazy | 12.5 | 0.0 ± 0.0 | 0.0 ± 0.0 | 0.0 ± 0.0 | -0.0 ± 0.0 | +0.0 ± 0.0 |
| 6x6 2p vs 1 easy | 50.0 | 99.4 ± 0.4 | 49.3 ± 2.6 | 98.4 ± 0.6 | -50.1 ± 2.6 | -0.9 ± 0.7 |
| 6x6 2p vs 1 normal | 50.0 | 55.5 ± 2.7 | 1.4 ± 0.6 | 50.4 ± 2.0 | -54.1 ± 2.8 | -5.1 ± 3.4 |
| 6x6 2p vs 1 hard | 50.0 | 54.3 ± 2.7 | 1.6 ± 0.6 | 50.6 ± 2.1 | -52.7 ± 2.8 | -3.7 ± 3.5 |
| 6x6 2p vs 1 lethal | 50.0 | 48.8 ± 2.7 | 1.1 ± 0.5 | 44.3 ± 2.6 | -47.7 ± 2.8 | -4.5 ± 3.8 |
| 6x6 2p vs 1 biased | 50.0 | 96.5 ± 1.0 | 23.2 ± 2.3 | 93.7 ± 1.4 | -73.3 ± 2.5 | -2.8 ± 1.6 |
| 6x6 2p vs 1 random | 50.0 | 99.3 ± 0.4 | 50.8 ± 2.6 | 99.7 ± 0.3 | -48.5 ± 2.7 | +0.4 ± 0.5 |
| 6x6 2p vs 1 lazy | 50.0 | 59.9 ± 2.7 | 0.8 ± 0.4 | 59.7 ± 2.8 | -59.2 ± 2.8 | -0.2 ± 3.8 |
| 6x6 4p vs 3 easy | 25.0 | 68.0 ± 2.5 | 24.4 ± 2.2 | 66.6 ± 2.4 | -43.6 ± 3.3 | -1.4 ± 3.0 |
| 6x6 4p vs 3 normal | 25.0 | 23.5 ± 0.8 | 9.0 ± 1.2 | 26.2 ± 1.3 | -14.5 ± 1.4 | +2.7 ± 1.5 |
| 6x6 4p vs 3 hard | 25.0 | 24.6 ± 1.0 | 8.1 ± 1.1 | 24.1 ± 1.1 | -16.6 ± 1.4 | -0.5 ± 1.5 |
| 6x6 4p vs 3 lethal | 25.0 | 25.0 ± 0.0 | 12.3 ± 1.1 | 27.8 ± 0.9 | -12.7 ± 1.1 | +2.8 ± 0.9 |
| 6x6 4p vs 3 biased | 25.0 | 76.2 ± 2.3 | 22.7 ± 2.2 | 69.9 ± 2.5 | -53.6 ± 3.0 | -6.3 ± 3.1 |
| 6x6 4p vs 3 random | 25.0 | 72.5 ± 2.3 | 23.8 ± 2.2 | 69.6 ± 2.4 | -48.7 ± 3.1 | -2.9 ± 3.2 |
| 6x6 4p vs 3 lazy | 25.0 | 0.7 ± 0.5 | 0.1 ± 0.2 | 0.8 ± 0.5 | -0.6 ± 0.5 | +0.1 ± 0.7 |
| 6x6 8p vs 7 easy | 12.5 | 29.1 ± 2.4 | 11.3 ± 1.6 | 29.8 ± 2.4 | -17.8 ± 2.7 | +0.7 ± 2.9 |
| 6x6 8p vs 7 normal | 12.5 | 12.2 ± 0.5 | 9.4 ± 0.9 | 12.8 ± 0.7 | -2.8 ± 1.0 | +0.6 ± 0.9 |
| 6x6 8p vs 7 hard | 12.5 | 12.0 ± 0.5 | 8.6 ± 0.8 | 12.6 ± 0.7 | -3.3 ± 0.9 | +0.7 ± 0.8 |
| 6x6 8p vs 7 lethal | 12.5 | 12.5 ± 0.0 | 11.1 ± 0.6 | 12.8 ± 0.3 | -1.4 ± 0.6 | +0.3 ± 0.3 |
| 6x6 8p vs 7 biased | 12.5 | 53.8 ± 2.8 | 23.0 ± 2.2 | 49.5 ± 2.7 | -30.7 ± 3.3 | -4.3 ± 3.3 |
| 6x6 8p vs 7 random | 12.5 | 31.5 ± 2.5 | 12.1 ± 1.7 | 28.6 ± 2.4 | -19.4 ± 2.8 | -2.9 ± 2.8 |
| 6x6 8p vs 7 lazy | 12.5 | 0.0 ± 0.0 | 0.0 ± 0.0 | 0.0 ± 0.0 | +0.0 ± 0.0 | +0.0 ± 0.0 |

Time per decision, seat 0, all tables (24 threads busy): Lethal p50 2.3 ms,
p95 16.5 ms, p99 21.8 ms; hard p50 0.1 ms.

What this says:
- Against people-like callers Lethal is the best level everywhere: +1 to +6
  points over hard, the most against low-number callers (`biased`).
- In 2-player games against a bot it beats hard by 4-10 points.
- At 4 and 8 seats full of bots, Lethal is no better than hard and often
  slightly worse: hard in the same seat gets +1.5 to +2.8 points against
  tables of Lethal bots (5x5 4p: 27.6 vs 25.3; 6x6 4p: 27.8 vs 25.0). The
  bots' shared board style (1-16 on a minimal line set) makes these tables
  end in co-wins, which Lethal's model (random opponent boards) misreads.
- Several lazy players (1..25 typed in order) all but shut everyone else
  out: 2.7% for Lethal at 4p, 0% at 8p, the same for hard and easy. Their
  boards share most lines, so their calls complete each other's boards.
- Skill spread (luck): with the same deals, a random caller (easy) wins
  3-5% against one bot where Lethal wins 54-59%. The game is far from pure
  luck between a random and a good caller; the question below is how much
  room is left above Lethal.

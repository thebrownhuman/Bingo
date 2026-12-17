# Bot and suggestions study

Status: final for this round.

## Answers

1. **Can Lethal be made stronger?**
   - Not against people, and not one-on-one. A 14x-slower and a 250x-slower
     fair reference player gain nothing significant there (-4 to +4 points,
     every CI crosses 0). Lethal is at the fair ceiling where it matters
     most.
   - Yes at tables with 2 or more other bots: +12 to +23 points at 4
     players and +7.5 at 8. All of that gain comes from one thing, modelling
     the other bots' boards as what they are (1..16 on a minimal line set).
     Deeper search adds nothing.
   - **Verdict:** GO for that one targeted change. NO-GO for a deeper
     search.
2. **How:** in priority order, the board-style-aware opponent sampler, then
   a 6x6 layout check. Details in section 5.
3. **God mode suggestions** (all-seeing):
   - Without swaps, v2 is already within 1-3 points of a 10x deeper search.
     The big gains are elsewhere.
   - (a) A swap planner that may rearrange the whole board: +34 points at
     8 players, +30 against typed-in-order players.
   - (b) The v2 search on 6x6, where only v1 runs today: +28 points at
     4 players.
   - (c) Truer models of typed-in-order players: +6 points at that table.

Questions:
1. Can the Lethal bot be made stronger?
2. If yes, how? Ideas ranked by gain and cost.
3. How can God mode suggestions be made a lot better?

No game, bot or suggestion code was changed in the study itself. Section 6
is the follow-up that built S1, S3 and S6, measured with `npm run god:bench`.
The other numbers come from `npm run bot:study` (new: `server/src/bot/bot.study.ts`,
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

## 2. The ceiling for a fair bot

### The reference player

`ref` in `bot.study.ts`, public information only:

- **Opponent boards.** Per opponent, a particle filter (200 particles) over
  their hidden board, updated on every call. A called number is placed on a
  cell consistent with:
  - the board style the opponent is known to use: a bot's 'exploit'/'edge'
    board puts 1..16 on a minimal 5-line set; a lazy player typed a
    patterned board;
  - for the opponent's own calls, how likely their calling model makes that
    call from that cell (greedy bots: the greedy argmax);
  - their public line count after every call.
- **Search.** At each decision, every number left is tried with 200
  rollouts to the end of the game. Each rollout:
  - draws a board for every opponent from the filters;
  - lets the opponents call by their model and us greedily;
  - uses common random numbers across candidates.
  `ref` picks the number with the best mean win share.
- **Upper bound.** `ref` is told each opponent's true kind (bot level, or
  biased/random/lazy human), which is more than a real player knows.

Ablations, all on the same deals:

| variant | what changes |
|---|---|
| `ref-noinfer` | boards follow the known style, but particles are not weighted by the opponents' own call choices |
| `ref-noprior` | infers from calls, but assumes random boards (like Lethal) |
| `ref-blind` | random boards, uniform callers, no inference |
| `ref-x20` | 4000 rollouts per candidate: p50 500 ms a decision, about 250x Lethal |
| `ref-early+lethal` | ref until 15 numbers are left, then Lethal |
| `lethal+ref-late` | Lethal until 15 numbers are left, then ref |

### Results

600 games per cell. Δ is against Lethal on the same deals.

| table | lethal | ref | Δ ref | Δ ref-noinfer | Δ ref-noprior | Δ ref-blind | Δ ref-early+lethal | Δ lethal+ref-late |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 5x5 2p vs hard | 59.9 ± 3.3 | 58.3 ± 3.4 | -1.7 ± 4.6 | -3.1 ± 4.5 | -11.7 ± 4.4 | -16.6 ± 4.7 | -0.5 ± 4.5 | +4.3 ± 3.8 |
| 5x5 2p vs lethal | 50.2 ± 3.5 | 49.5 ± 3.5 | -0.7 ± 4.6 | -3.8 ± 4.7 | -10.2 ± 4.4 | -10.9 ± 4.6 | -4.9 ± 4.3 | -1.3 ± 3.8 |
| 5x5 2p vs biased | 93.3 ± 1.7 | 90.7 ± 2.0 | -2.6 ± 2.4 | -3.8 ± 2.5 | -2.6 ± 2.4 | -5.3 ± 2.4 | -2.1 ± 2.3 | -0.7 ± 1.7 |
| 5x5 2p vs random | 98.7 ± 0.7 | 95.8 ± 1.3 | -2.9 ± 1.4 | -2.9 ± 1.4 | -2.9 ± 1.4 | -2.9 ± 1.4 | -2.0 ± 1.3 | -1.4 ± 1.2 |
| 5x5 4p vs lethal, hard, biased | 33.5 ± 2.2 | 45.5 ± 3.1 | +12.0 ± 3.8 | +7.3 ± 3.7 | -1.6 ± 2.8 | -3.5 ± 2.8 | +5.5 ± 3.6 | +10.0 ± 3.2 |
| 5x5 4p vs 3 biased | 67.4 ± 3.3 | 63.7 ± 3.4 | -3.7 ± 3.8 | -3.8 ± 3.9 | -3.7 ± 3.8 | -2.5 ± 4.0 | -0.6 ± 3.8 | +0.0 ± 2.8 |
| 5x5 4p vs 3 hard | 22.1 ± 1.5 | 37.5 ± 3.0 | +15.3 ± 3.4 | +15.0 ± 3.3 | -0.2 ± 2.0 | -0.1 ± 2.0 | +12.7 ± 3.2 | +19.1 ± 3.0 |
| 5x5 4p vs 3 lethal | 25.2 ± 1.0 | 46.7 ± 3.0 | +21.5 ± 3.2 | +22.8 ± 3.1 | -0.9 ± 1.3 | +0.4 ± 1.4 | +21.4 ± 3.1 | +19.7 ± 2.9 |
| 5x5 4p vs 3 lazy | 2.0 ± 0.8 | 25.5 ± 3.1 | +23.5 ± 3.1 | +22.6 ± 3.1 | -0.7 ± 1.0 | -0.6 ± 1.1 | +14.3 ± 2.7 | +6.5 ± 1.6 |
| 5x5 8p vs lethal, 2 hard, normal, biased, lazy, random | 18.9 ± 2.1 | 26.4 ± 2.7 | +7.5 ± 3.3 | +6.3 ± 3.3 | -1.8 ± 2.6 | -1.6 ± 2.6 | +2.0 ± 2.9 | +4.2 ± 2.5 |
| 6x6 2p vs lethal | 47.6 ± 3.5 | 41.5 ± 3.6 | -6.1 ± 4.9 | -9.2 ± 4.8 | -9.7 ± 4.6 | -23.3 ± 4.6 | -6.0 ± 4.8 | +0.2 ± 3.5 |
| 6x6 2p vs biased | 95.8 ± 1.3 | 91.6 ± 2.1 | -4.3 ± 2.4 | -4.0 ± 2.3 | -4.3 ± 2.4 | -11.1 ± 2.6 | -2.4 ± 2.1 | -1.7 ± 1.4 |
| 6x6 4p vs lethal, hard, biased | 31.7 ± 2.0 | 44.0 ± 3.4 | +12.3 ± 3.9 | +11.0 ± 3.9 | -0.5 ± 2.8 | -2.7 ± 2.9 | +8.7 ± 3.7 | +8.7 ± 2.5 |

The 250x-slower reference (300 games):

| table | lethal | ref-x20 | Δ |
|---|---:|---:|---:|
| 5x5 2p vs hard | 59.3 ± 4.7 | 63.0 ± 4.7 | +3.7 ± 6.4 |
| 5x5 2p vs lethal | 51.0 ± 5.1 | 52.8 ± 4.9 | +1.8 ± 6.5 |
| 5x5 2p vs biased | 91.3 ± 2.7 | 90.8 ± 2.9 | -0.5 ± 3.4 |
| 5x5 4p vs 3 hard | 20.9 ± 1.9 | 41.6 ± 4.3 | +20.8 ± 4.7 |

Time per decision, seat 0 (desktop, 26 threads busy):

| player | p50 | p95 | p99 |
|---|---:|---:|---:|
| lethal | 2.4 ms | 16.5 ms | 26.7 ms |
| ref | 34 ms | 173 ms | 272 ms |
| ref-x20 | 497 ms | 1673 ms | 2880 ms |

### What this says

- **Against people and one-on-one, Lethal is at the ceiling.** Against
  random-board callers (biased, random) and in 2-player games against a
  bot, no variant beats Lethal by a significant margin. The 14x-slower
  `ref` is 1-4 points worse. The 250x-slower `ref-x20` is within noise
  (-0.5 to +3.7, all CIs cross 0).
  - This matches the theory in `bot.lethal.ts`. With random opponent boards
    every uncalled number looks the same to us from the opponents' side, so
    our calls cannot change when they finish. All a fair player can do is
    play its own board as well as possible against their finish-time curve.
    Lethal does that exactly in the last 15 numbers.
  - The old offline oracle (an exact programme over all 2^25 own-board
    states) reached 54.6% against hard with random boards.
  - Possible gain here: under 1-2 points. Not worth it.
- **At tables with 2+ other bots, Lethal leaves 12-23 points on the
  table.** Opponents there: hard, lethal, or a mix with a person. The gain
  has a single source: knowing the bots' board style.
  - `ref-noinfer` (style known, calls not read) keeps nearly all of it.
  - `ref-noprior` (calls read, random boards) keeps none of it.
  - Every bot puts 1..16 on a minimal 5-line set, so each low number a bot
    calls also advances every other bot. Lethal's sampler puts other
    players' calls on random cells of each bot's board, so it thinks the
    bots are further from winning than they are. These tables end in
    co-wins on call 16-18 that Lethal does not see coming. Hard in the same
    seat does a little better than Lethal (section 1).
- **The same holds for several lazy players** (1..25 typed in order):
  Lethal 2.0%, `ref` 25.5% at 4 players.
- **Reading call choices adds little.** `ref` minus `ref-noinfer` is +4.7
  points at the 4p mixed table and within ±2 elsewhere. Once a board's
  style is right, its own calls tell little more.

### Phase breakdown (where Lethal loses)

- **Layout at setup.** Layout experiment (600 games): the 'anti' board puts
  the numbers 17-25 on the line set, to need as little as possible of what
  the bots need.
  - Against one hard bot, 'anti' is +2.2 ± 4.9, not significant.
  - With 2+ bots it costs 1-9 points: the bots finish on 1..16 before the
    late numbers come.
  - 'random' is worse than Lethal's pick everywhere on 5x5.
  - On **6x6 2p vs Lethal**, 'random' is +7.4 ± 5.1 and 'anti' +5.3 ± 5.2
    over 'edge', and Lethal's mirror match sits at 47-49% (should be 50).
    'Edge' was tuned on 5x5 only. Worth a confirming run before changing.
- **Early calls vs endgame.** In multi-bot tables most of the gain comes
  from the endgame with the right model:
  - `lethal+ref-late` gets +19.1 (4p vs 3 hard) and +19.7 (4p vs 3 lethal);
  - `ref-early+lethal` gets +12.7 and +21.4;
  - against a mixed 4p table: +10.0 late vs +5.5 early.
  The fix belongs in Lethal's finish-time sampler (used from 15 left) and,
  more weakly, its opening's "what will opponents call" term.
- **Table size.** 2p: nothing to gain. 4p with 2+ bots: +12 to +23. 8p mixed:
  +7.5. Against people only: nothing at any size.
- **Board size.** 6x6 behaves like 5x5: +12.3 at 4p mixed, nothing at 2p.
  The 6x6 layout question is above.

### Luck

- Same deals, one opponent:
  - a random caller (easy) wins 3-5% against a bot where Lethal wins 54-60%;
  - against people (biased/random) it is 28-49% vs 92-98%.
- Against one strong fair opponent, the best fair player we could build
  wins 50-60%. The rest is luck: about 40% of games are lost whatever a
  fair player does. The edge over a coin flip is at most 5-10 points.
- An all-seeing player wins 95-100% of the same 2-player games (section 4).
  The hidden boards, not calling skill, decide most of a fair game.

## 3. Cost limits

### Budget sensitivity

600 games, 12 threads.

| table | lethal unlimited | live 20 ms | 5 ms budget | 8 samples |
|---|---:|---:|---:|---:|
| 5x5 2p vs hard | 60.0 | +0.0 | -0.3 ± 0.6 | -0.6 ± 1.5 |
| 5x5 2p vs lethal | 50.2 | +0.0 | -0.4 ± 0.6 | -0.5 ± 1.2 |
| 5x5 2p vs biased | 93.3 | +0.0 | +0.0 ± 0.4 | -0.2 ± 1.0 |
| 5x5 4p vs lethal, hard, biased | 33.6 | +0.0 | -0.1 ± 0.4 | -0.1 ± 0.6 |
| 5x5 8p mixed | 18.9 | +0.0 | -0.0 ± 0.2 | -0.7 ± 0.6 |
| 6x6 2p vs lethal | 47.4 | -0.1 ± 0.4 | +0.4 ± 1.1 | -0.7 ± 1.3 |
| 6x6 4p vs lethal, hard, biased | 31.7 | +0.0 | -0.2 ± 0.3 | +0.0 ± 0.5 |

All 13 tables are in the run log; the other six are equally flat.

Lethal time per decision on desktop:

| setting | p50 | p95 | p99 |
|---|---:|---:|---:|
| live 20 ms budget | 1.9 ms | 11.2 ms | 17.1 ms |
| 5 ms budget | 1.9 ms | 8.1 ms | 10.6 ms |
| 8 samples per opponent | 1.7 ms | 5.9 ms | 8.5 ms |

### Phone

At 4x desktop time, Lethal's live settings are about 45 ms at p95 and 70 ms
at p99.

- The fast pace waits 0.4 x 800-2500 ms = 320-1000 ms before each call, and
  Speed mode gives 10 s. Lethal fits easily.
- Cutting the sample count to 8 costs at most 0.7 points (within noise) and
  halves the phone tail (about 24 ms at p95).
- `ref`-style search is 34 ms at p50 and 173 ms at p95 on desktop, so about
  0.7 s at p95 on a phone. That eats most of the fast pace, and `ref-x20` is
  far out of budget. Neither is needed: the gain they show comes from the
  model, not the search depth.

## 4. God mode suggestions (all-seeing)

The holder is on a random board in every variant, on the same deals:

| variant | what the holder does |
|---|---|
| lethal | no advice (calls like Lethal) |
| v1 | follows the old engine |
| v2 | follows today's engine, 6000 rollouts, exact endgame at 16 left |
| v2-deep | 60,000 rollouts, exact at 18 left |
| god-rollouts | the reference search above with the true boards: 300 rollouts per candidate, opponents modelled by their true kind |
| v2swap | v2 with the swap switch on, following its swap tips (plans of up to 3 swaps) |
| swapmax | v2's calls, plus the most aggressive swap use: once 15 numbers are called, put them on a minimal line set and call the last one; once 16 are called, rearrange to a full board, which wins on the next call |

### 5x5

400 games per cell. Δ is against no advice.

| table | no advice | v1 | v2 | v2-deep | god-rollouts | v2swap | swapmax |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2p vs hard | 56.9 ± 4.4 | 94.0 ± 1.9 | 100.0 ± 0.0 | 100.0 ± 0.0 | 97.6 ± 1.0 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| 2p vs lethal | 51.7 ± 4.3 | 85.1 ± 2.8 | 99.6 ± 0.4 | 99.6 ± 0.4 | 92.5 ± 1.8 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| 2p vs biased | 88.4 ± 2.7 | 98.0 ± 1.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 99.3 ± 0.6 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| 2p vs random | 98.6 ± 0.8 | 99.4 ± 0.5 | 100.0 ± 0.0 | 100.0 ± 0.0 | 99.3 ± 0.6 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| 4p vs lethal, hard, biased | 25.7 ± 3.6 | 35.3 ± 3.9 | 59.9 ± 3.7 | 61.8 ± 3.7 | 55.0 ± 4.0 | 96.4 ± 1.7 | 94.0 ± 1.9 |
| 4p vs 3 biased | 48.0 ± 4.1 | 54.0 ± 4.1 | 73.1 ± 3.5 | 76.3 ± 3.3 | 69.8 ± 3.8 | 99.0 ± 0.9 | 100.0 ± 0.0 |
| 4p vs 3 hard | 17.2 ± 3.1 | 54.3 ± 4.2 | 81.8 ± 3.2 | 84.8 ± 2.9 | 78.6 ± 3.4 | 98.8 ± 0.9 | 96.8 ± 1.5 |
| 4p vs 3 lethal | 11.9 ± 2.6 | 25.2 ± 3.5 | 44.1 ± 3.8 | 47.4 ± 3.8 | 43.1 ± 4.1 | 90.9 ± 2.6 | 77.7 ± 3.3 |
| 4p vs 3 lazy | 2.5 ± 1.1 | 8.7 ± 2.3 | 27.0 ± 3.6 | 28.0 ± 3.6 | 33.5 ± 4.1 | 69.1 ± 4.5 | 99.1 ± 0.8 |
| 8p vs lethal, 2 hard, normal, biased, lazy, random | 12.5 ± 2.7 | 14.6 ± 2.8 | 21.1 ± 3.2 | 20.3 ± 3.0 | 22.6 ± 3.4 | 52.2 ± 4.6 | 86.3 ± 2.9 |

Paired differences that decide the recommendations:

| comparison | 4p mixed | 4p vs 3 hard | 4p vs 3 lethal | 4p vs 3 lazy | 8p mixed |
|---|---:|---:|---:|---:|---:|
| v2-deep - v2 | +1.9 | +3.0 | +3.3 | +1.0 | -0.8 |
| god-rollouts - v2 | -4.9 | -3.2 | -1.0 | +6.5 | +1.5 |
| swapmax - v2swap | -2.4 | -2.0 | -13.2 | +30.0 | +34.1 |

The paired CIs are about ±3-5 points.

Time per decision (26 threads busy):

| variant | p50 | p95 | p99 |
|---|---:|---:|---:|
| v1 | 0.4 ms | 3.9 ms | 8.4 ms |
| v2 (6000 rollouts, no time cap) | 95 ms | 272 ms | 420 ms |
| v2-deep | 156 ms | 2632 ms | 4201 ms |
| god-rollouts | 27 ms | 114 ms | 279 ms |

Live, v2 has a 90 ms cap and stops early.

### 6x6

400 games per cell. Today only v1 runs on 6x6: no win chance, no swap plans.

| table | no advice | v1 | god-rollouts | Δ v1 | Δ god-rollouts |
|---|---:|---:|---:|---:|---:|
| 2p vs lethal | 53.0 ± 4.4 | 90.9 ± 2.3 | 95.0 ± 1.5 | +37.9 ± 5.1 | +42.0 ± 4.6 |
| 2p vs biased | 93.4 ± 2.1 | 98.9 ± 0.8 | 98.5 ± 0.8 | +5.5 ± 2.3 | +5.1 ± 2.2 |
| 4p vs lethal, hard, biased | 23.9 ± 3.7 | 41.1 ± 4.2 | 69.2 ± 3.9 | +17.1 ± 5.4 | +45.3 ± 5.2 |

god-rollouts on 6x6: p50 65 ms, p95 265 ms with 300 rollouts per
candidate. 100-150 rollouts would fit the 150 ms worker budget.

### What this says

- **Today's lift is large.**
  - v2 against no advice: +43 to +48 points in 2-player games against a
    bot, +25 to +65 at 4 players, +8.5 at 8.
  - v1 gets about half of that.
- **Deeper search without swaps is not worth it.**
  - 10x the rollouts plus a bigger exact endgame gains 1-3 points at 4
    players and nothing at 8, for a 10x slower p95 (2.6 s).
  - The no-swap ceiling at 8 players is low for any search: the holder makes
    only 1 call in 8.
  - The avoid list was not re-measured. It comes from the same evaluation,
    which more search barely changes, so it is close to what this search
    can give.
- **Swaps are where the gain is, and the 3-swap plan limit is the
  bottleneck at big tables.**
  - Rearranging the whole board as soon as 15-16 numbers are called takes
    8p from 52% to 86% and 4p vs typed-in-order players from 69% to 99%.
  - It is worse than v2swap against a table of Lethal bots (78% vs 91%).
    Those bots co-win on call 16, and v2's search sees that while swapmax's
    fixed rule does not.
  - A planner that takes the better of the two (v2swap's short plans, or a
    full rearrangement when that completes sooner) should keep the best of
    each column: about 90%+ everywhere at 4p and about 86% at 8p.
  - **Rate-limit caveat:** a full rearrangement takes up to about 16 swaps.
    At SWAP_BURST 4 and 4 a second that is about 4 s. It fits in the
    holder's own turn (and in Speed mode's 10 s), but not between two fast
    bot calls. The sim lets the holder rearrange instantly between calls,
    so the 8p number is an upper bound. Plan the rearrangement for the
    holder's own turn.
- **Modelling the others as what they are matters only for typed-in-order
  players.** god-rollouts uses each seat's true kind. Against three lazy
  players it beats v2's fitted human model by +6.5. Elsewhere v2's models
  plus its exact endgame win: god-rollouts is 1-5 points behind v2.
- **6x6 is the biggest gap without swaps.** At 4 players v1 gets 41% where
  the simple all-seeing search gets 69% (+28), and +4 at 2 players. 6x6
  also gets no swap plans today.
- **Lethal's engine as the base (the old owner note)** is the "no advice"
  column: Lethal does not see the boards, so it is the weakest option. Its
  useful idea, an exact endgame, is already in v2.

## 5. Recommendations

### Lethal

| # | change | expected gain (win-share points) | cost per decision / phone | risk | go? |
|---|---|---|---|---|---|
| L1 | Board-style-aware opponent sampler: seats with a bot badge get 'exploit'/'edge' boards (1..16 on a minimal line set); a seat whose calls fit a typed-in-order board gets those boards | +12 to +23 at 4p with 2+ other bots; +7.5 at 8p mixed; +23 at 4p vs 3 lazy; ~+3 at 2p vs hard (n.s.); 0 vs people with random boards | same sample count, <1 ms more; phone unchanged | low: uses only the public bot badge and the bots' known habit. Makes Lethal beat other bots more, which is mostly at their expense | **GO** |
| L2 | Re-tune the 6x6 layout against one bot ('edge' was tuned on 5x5) | +5 to +7 at 6x6 2p vs a bot (to confirm with ~3000 games) | none | low | **GO after a confirming run** |
| L3 | 8 samples per opponent on phones (offline, hotspot) | -0.7 at worst (noise) | p95 ~24 ms on a phone instead of ~45 ms | none | optional (already fits) |
| L4 | Deeper search (rollouts/MCTS over sampled boards, 14x-250x slower) | -4 to +4, n.s. | 34-500 ms desktop p50; 0.7-7 s p95 on a phone | breaks the phone and fast-pace budget | **NO-GO** |
| L5 | Reading opponents' call choices (posterior weighting) on top of L1 | +0 to +5, only at bot-heavy tables | small | low | no-go on its own; fold into L1 only if free |

Implementation plan for L1, in `shared/src/bot/bot.lethal.ts` (after the
modes-polish branch lands):

1. Let `BotView.players` carry the optional public `bot` level, like the
   agent's layout pick already reads it. The sim and agent pass it through.
2. In the sampler behind `finishValues`, for a bot seat:
   - draw a minimal line set per sample (and, for an 'edge' board, the 2
     traded numbers);
   - place each called number only on cells of its class: 1..16 on the
     set, the rest off it. The bot's own calls keep the greedy placement.
3. Same for the opening's opponent term. A number in 1..16 advances every
   exploit bot, so treat it as "likely to be called by them" (it already
   does this through the label fit).
4. For typed-in-order players, reuse hard's pattern posterior. When it is
   above ~0.5, sample those boards instead of random ones.
5. Check with `npm run bot:study -- exp=ceiling`: Lethal should match `ref`
   at the multi-bot tables and not move at the 2p/people tables. The
   current Lethal tests must stay green.

**Follow-up (feature/lethal-upgrade).** L1 is done; see docs/bot-poc.md,
"Lethal v2". Measured gains: +12.5 / +20.9 at 5x5 / 6x6 4p vs 3 hard, +4.0 /
+14.7 at 8p vs 7 hard, +5.4 / +6.9 at the 4p mixed tables, +9 at Teams 1p+2b.
Nothing moved at the 2p and people tables. Lethal now matches `ref` at the
multi-bot ceiling tables. Phone p95 is about 48 ms (desktop x4). L5 was not
folded in (not free).

L2: with badges on both sides the 6x6 gain shrank to +2.5 ± 2.2 for 'anti'
vs hard (3000 games) and 0 vs lethal, so 'edge' stays (no re-tune).

Still open: 4p vs 3 lazy (Lethal about 3%, `ref` 25%). Hard's pattern
posterior does fire (0.9+ by call 8-12), and counting those seats like bots
for the per-candidate curves gained nothing (+0.2 ± 1.4). The gap is in what
Lethal does with that knowledge, most likely in the opening (`ref` gains
+14 from the opening alone), not in detection.

### God mode suggestions

| # | change | expected gain (win-share points) | cost | risk | go? |
|---|---|---|---|---|---|
| S1 | Swap planner: besides v2's ≤3-swap plans, a full rearrangement onto a minimal line set when that completes sooner, planned for the holder's own turn | +34 at 8p (52 → ~86, upper bound); +30 at 4p vs typed-in-order players; keeps v2swap's 91-99% elsewhere | combinatorial, <5 ms; up to ~16 swaps ≈ 4 s at the rate limit | medium: the sudden jump in public line count is visible, though that is true of any completing swap; must respect SWAP_BURST | **GO** |
| S2 | v2 search on 6x6 (two-word masks, as in Lethal) | +28 at 6x6 4p (41 → 69 with the simple search as a floor), +4 at 2p; enables 6x6 swap plans and win % | ~100-150 rollouts/candidate fit 150 ms; exact endgame needs 36-cell masks | medium: a large engine change in a parallel-edited file | **GO** |
| S3 | Truer seat models: a typed-in-order player's board and greedy calls (and the bots' real policy) inside v2 | +6.5 at 4p vs 3 lazy, +1.5 at 8p, 0 elsewhere | none | low | GO (low priority) |
| S4 | Deeper search (10x rollouts, exact at 18) | +1 to +3 at 4p, 0 at 8p | p95 2.6 s | blows the 150 ms budget | **NO-GO** |
| S5 | Lethal's engine as the base | negative (it cannot see the boards) | - | - | **NO-GO** |
| S6 | Presentation: one best action (call or swap), with its win % and the gain over the next best ("+12%") | not measurable by sim; makes S1's plans followable | UI only | low | GO with S1 |

Implementation plan, in order:

1. **S1** in `godSearch.ts` (swap plans):
   - At the holder's turn with ≥ k-1 numbers called, compare v2's best
     plan with "rearrange onto a minimal set and call the hole number".
     Pick the hole number with the search: it must not complete anyone
     else's board.
   - Off-turn, only plans that fit SWAP_BURST.
   - The client shows the swaps one at a time (as today) with "N swaps
     left".
   - Bench: add a `swapmax`-style mode to `god:bench`. In the plan's
     sim, rearrange off-turn only within the rate limit.
2. **S2:** two-word cell masks in `godSearch.ts` (as `bot.lethal.ts`
   does). Start with rollouts only and the exact endgame at ≤ 14 left,
   then raise it. Remove the 6x6 fallback to v1.
3. **S3:** in `fitHuman`, add a "patterned board" check (the holder can
   see that board) and lower the prior strength once a player's calls are
   all greedy.
4. **S6:** with S1.

## 6. Follow-up: suggestions upgrade (S1, S3, S6)

Built on `feature/suggestions-upgrade`. S2 (v2 on 6x6) had already landed.

### What changed

- **S1, swap planner** (`godSearch.ts`):
  - **Staging.** With the swap switch on, every marked number is kept on one
    smallest winning set of lines: 16 cells on 5x5 (8 such sets), 24 on 6x6
    (30 sets). A called number off the set is swapped onto it, so each call
    needs at most one swap. The board completes on the call that fills the
    set, or one call later.
  - **Rearranging.** Once the holder has enough marks, the planner finds the
    completion with the fewest swaps. It takes v2's ≤3-swap plan when that
    is shorter. Off-turn with one hole left, it swaps into the hole the
    number the next caller is most likely to call ("bait").
  - **Safety.** While staging, calls are ranked by the risk of handing
    someone else the win first, then by value. No hole number completes
    another board: tests cover random tables of up to 8 players.
  - **Rate limit.** Plans are sized to what can really be made.
    - Off-turn: at most what the bucket lets through within 0.5 s, never
      more than SWAP_BURST (4).
    - On-turn: what fits in the turn timer, less a 3 s margin, at 0.5 s per
      swap and 4 a second (54 on a 30 s turn, 14 on Speed's 10 s).
  - **Off-turn content.** The server sends off-turn only the swap: no call
    and no avoid list. It is computed on the main thread (`decisive`).
- **S3, seat models:**
  - `fitHuman` starts from a greedy-heavy prior (0.7 greedy) for a board
    typed in order.
  - Once every call a person has made was the greedy pick, the prior's
    strength drops from 3 to 1.
  - Bots keep `BOT_MODELS`. They will need a re-fit with `god:fit` once
    `feature/lethal-upgrade` lands, because Lethal's policy changes there.
- **S6, presentation:**
  - The board head leads with one action.
    - A call: "Call 14 · 63% · +12". The win chance and the lead over the
      next best call appear only when the search is exact.
    - A swap: "Swap 14 ⇄ 22 · 3 swaps left", with a one-tap **Swap**
      button.
  - The swap is shown on or off the holder's turn.
  - It replaces the lines text in the same 32 px row, on one line with an
    ellipsis, so there is no layout shift.
  - Nothing new goes to other sockets, the TV, records or the replay. The
    God mode e2e asserts this.

### Results

`npm run god:bench`. Holder modes:

| mode | what the holder does |
|---|---|
| v2plain | v2 calls, old people model (S3 off) |
| v2 | v2 calls, S3 on |
| v2swap | the old planner: plans of ≤ 3 swaps on its turn. Generous: a completing swap ends the game at once |
| swapturn | the new planner, swaps on its own turn only, within the turn timer and the rate limit |
| swapmax | swapturn plus swaps between other players' calls, at most SWAP_BURST within the next caller's think time (bots 0.8-2.5 s, people 2-6 s), 0.5 s per swap |

Holder win % (alone or co-winner), 1000 deals per cell on 5x5 and 600 on
6x6. The deals are the same in every mode, and the differences are paired.
The tables at 2-3 players and 4p vs 3 hard are at 98-100% in every swap
mode and are left out.

**5x5:**

| table | v2plain | v2 | v2swap | swapturn | swapmax | v2 − v2plain | swapturn − v2swap | swapmax − v2swap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 4p vs lethal, hard, biased | 81.7 | 84.3 | 97.6 | 99.7 | 100.0 | +2.6 ± 1.5 | +2.1 ± 1.0 | +2.4 ± 0.9 |
| 4p vs 3 lethal | 75.6 | 75.6 | 92.6 | 98.1 | 100.0 | +0.0 | +5.5 ± 1.8 | +7.4 ± 1.6 |
| 4p vs 3 lazy (typed in order) | 48.6 | 60.8 | 78.6 | 92.1 | 100.0 | **+12.2 ± 2.8** | +13.5 ± 2.6 | **+21.4 ± 2.5** |
| 6p mixed | 51.3 | 51.5 | 76.5 | 87.9 | 100.0 | +0.2 ± 1.9 | +11.4 ± 3.0 | +23.5 ± 2.6 |
| 8p mixed | 44.3 | 41.3 | 60.6 | 74.5 | 100.0 | -3.0 ± 2.6 | +13.9 ± 3.2 | **+39.4 ± 3.0** |

**6x6:**

| table | v2plain | v2 | v2swap | swapturn | swapmax | v2 − v2plain | swapturn − v2swap | swapmax − v2swap |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 4p vs lethal, hard, biased | 89.8 | 88.2 | 99.3 | 100.0 | 100.0 | -1.7 ± 2.3 | +0.7 ± 0.7 | +0.7 ± 0.7 |
| 4p vs 3 lethal | 79.2 | 79.2 | 97.8 | 99.7 | 100.0 | +0.0 | +1.8 ± 1.3 | +2.2 ± 1.2 |
| 4p vs 3 lazy (typed in order) | 48.8 | 65.8 | 82.8 | 95.7 | 100.0 | **+17.0 ± 4.4** | +12.8 ± 3.3 | +17.2 ± 3.0 |
| 6p mixed | 53.3 | 52.0 | 82.8 | 98.7 | 100.0 | -1.3 ± 3.6 | +15.8 ± 3.1 | +17.2 ± 3.0 |
| 8p mixed | 41.3 | 45.0 | 69.8 | 90.7 | 100.0 | +3.7 ± 4.6 | +20.8 ± 4.0 | **+30.2 ± 3.7** |

The holder is a stronger player in `god:bench` than in the `bot:study`
runs of section 4, because of how the other seats are drawn. Compare
columns within a table, not with section 4.

### What this says

- **S1 beats its forecast.**
  - At 8 players: +39 on 5x5 and +30 on 6x6 with off-turn swaps. The
    forecast was +34, as an upper bound.
  - Against typed-in-order players: +21 and +17. The forecast was +30,
    but v2swap starts higher here than in section 4.
- **swapmax wins every game in the bench.**
  - A staged board completes at call 16 (5x5) or 24 (6x6), before any
    other board can.
  - It needs the holder to keep up: one swap per call, made before the
    next caller calls. The one-tap button makes that about 0.5 s.
  - swapturn is the floor for a holder who swaps only on their own turn:
    +11 to +21 at 6-8 players.
- **S3 is worth +12 (5x5) and +17 (6x6) against typed-in-order players.**
  The forecast was +6.5. It is 0 elsewhere, and the 8p moves (-3.0 ± 2.6,
  +3.7 ± 4.6) are inside the noise.
- **Calibration is unchanged.** v2's win chance stays within about 4
  points of the real rate in every band.

### Cost

`npm run god:timing` (now also times the swap paths): one thread, the
live options (90 ms budget), every holder turn of the bench's v2 games.
Milliseconds.

| what | 5x5 p50 | 5x5 p95 | 6x6 p50 | 6x6 p95 |
|---|---:|---:|---:|---:|
| worker search, swaps off | 42.2 | 91.7 | 79.0 | 94.4 |
| worker search, swaps on (staging) | 43.6 | 92.1 | 82.2 | 94.8 |
| main thread, decisive step, swaps on | 0.2 | 0.5 | 0.5 | 0.7 |
| main thread, off-turn swap step | 0.2 | 0.4 | 0.2 | 0.5 |

- The worker's p95 is under the 150 ms budget on both sizes: the 90 ms
  cap holds.
- The off-turn step runs on the main thread, and is at most 2.2 ms.
- The bench's own time tables (above 150 ms at p95) are with 28 games
  at once, with no time cap.

### Left for later

- ~~Re-fit `BOT_MODELS` once `feature/lethal-upgrade` lands.~~ Done, see
  "Follow-up: bot models re-fit" below.
- swapmax assumes the holder swaps before each next call. A measure of
  real holders' swap pace would tell how close live play gets to it
  (swapturn is the floor).

### Follow-up: bot models re-fit (Lethal v2)

Lethal now reads the public bot badges (`feature/lethal-upgrade`). Two
things were stale, not just the weights:

- `god:bench` and `god:fit` built the bots' view without the badges, so
  the Lethal seats played the old policy. Both now pass each seat's badge,
  as a live room does. This also shifts the bench's "before" numbers for
  Lethal tables, so the numbers below are not comparable with the tables
  above.
- `god:fit` fitted 5x5 only. It now takes `size=5|6`, `seats=2,4,8`, and
  fits two table kinds per seat count: `mix` (one hard bot, people who call
  at random) and `same` (every other seat the same level).

**Fit** (`npm run god:fit -- games=1500 size=5`, `games=1000 size=6`):
mean log-likelihood of the bot's real calls, per call. "Now" is the old
`BOT_MODELS`.

| level | table | fit (5x5) | LL fit / now | fit (6x6) | LL fit / now |
|---|---|---|---:|---|---:|
| lethal | 2p mix | .45 / .55 / 0 / 0 | -1.546 / -1.552 | .40 / .60 / 0 / .01 | -1.751 / -1.757 |
| lethal | 4p mix | .44 / .49 / 0 / .08 | -1.759 / -1.760 | .41 / .57 / 0 / .03 | -1.901 / -1.903 |
| lethal | 8p mix | .37 / .44 / 0 / .19 | -1.978 / -2.002 | .39 / .57 / 0 / .04 | -2.045 / -2.049 |
| lethal | 4p same | .20 / .64 / 0 / .16 | -2.148 / -2.249 | .07 / .83 / 0 / .10 | -2.463 / -2.636 |
| lethal | 8p same | .18 / .66 / 0 / .16 | -2.199 / -2.310 | .09 / .85 / 0 / .06 | -2.455 / -2.610 |
| lethal | pooled | .38 / .58 / 0 / .04 | -1.757 / -1.762 | .32 / .66 / 0 / .02 | -1.969 / -1.985 |
| hard | pooled | .967 / .033 / 0 / 0 | -0.320 / -0.327 | .982 / .018 / 0 / 0 | -0.401 / -0.414 |

Weights are greedy / chase / low / uniform. Normal stays exactly greedy.

- **The old model was close for the table people play** (Lethal with
  people): the gain in likelihood is under 0.01 per call at 2p and 4p mix.
- **It was off for bots against bots.** At 4p and 8p with only Lethal
  seats, Lethal chases more (0.64-0.85 against 0.5) and is greedy less.
  The log-likelihood gain there is 0.1-0.17 per call. That table kind is
  the badge reader's own: it adapts to other bots' boards, which a
  mixture of fixed callers can only approximate.
- **Hard** was and is nearly pure greedy (0.97-0.98).

**New `BOT_MODELS`** (one set for both sizes, pooled over every cell, call
weighted): hard 0.97 / 0.025 / 0 / 0.005, lethal 0.35 / 0.62 / 0 / 0.03.
Sizes differ by 8 points at most (Lethal chase 0.58 vs 0.66), less than the spread between table kinds,
so there is no per-size table. A model that depends on the table kind
(people or only bots) would catch the large gap above: left for later.

**Bench** (`god:bench`, same deals before and after, 800 deals per cell on
5x5 and 500 on 6x6, tables 2p vs lethal, 2p vs hard, 4p vs lethal+hard+
biased, 4p vs 3 lethal, 4p vs 3 hard, 8p mixed). Holder win %, 95% CI. 2p
tables are 100% in every mode, before and after.

| 5x5 table | v2 before | v2 after | v2swap before | v2swap after | swapmax |
|---|---:|---:|---:|---:|---:|
| 4p lethal, hard, biased | 83.4 ± 2.6 | 83.6 ± 2.6 | 97.1 ± 1.2 | 98.4 ± 0.9 | 100.0 |
| 4p 3 lethal | 66.3 ± 3.3 | 69.3 ± 3.2 | 93.0 ± 1.8 | 95.0 ± 1.5 | 100.0 |
| 4p 3 hard | 93.5 ± 1.7 | 93.9 ± 1.7 | 98.6 ± 0.8 | 98.8 ± 0.8 | 100.0 |
| 8p mixed | 44.4 ± 3.4 | 43.4 ± 3.4 | 62.6 ± 3.4 | 61.6 ± 3.4 | 100.0 |

| 6x6 table | v2 before | v2 after | v2swap before | v2swap after | swapmax |
|---|---:|---:|---:|---:|---:|
| 4p lethal, hard, biased | 88.4 ± 2.8 | 88.2 ± 2.8 | 99.4 ± 0.7 | 99.6 ± 0.6 | 100.0 |
| 4p 3 lethal | 69.8 ± 4.0 | 72.4 ± 3.9 | 97.6 ± 1.3 | 97.8 ± 1.3 | 100.0 |
| 4p 3 hard | 99.2 ± 0.8 | 98.0 ± 1.2 | 100.0 | 100.0 | 100.0 |
| 8p mixed | 40.2 ± 4.3 | 40.2 ± 4.3 | 69.2 ± 4.0 | 68.8 ± 4.1 | 100.0 |

The wins are within the noise (the +3.0 on 5x5 4p vs 3 lethal and the +2.6
on 6x6 are the largest, each about one CI). swapmax wins every game before
and after.

**Calibration** of the shown win % (v2, searched decisions, all tables).
Mean gap between predicted and actual, weighted by decisions, bands below
90% (the 90-100% band is 98-99% either way):

| board | before | after |
|---|---:|---:|
| 5x5 | 5.1 points | 3.1 points |
| 6x6 | 5.5 points | 3.0 points |

Before, the win % was 4-7 points high in the 60-90% bands (5x5: predicted
65.3 / 75.3 / 85.5, actual 58.9 / 68.2 / 81.0). After: 65.3 / 75.4 / 85.2
predicted, 62.4 / 73.9 / 82.1 actual. 6x6 follows the same pattern
(70-80%: 75.3 vs 69.1 before, 75.3 vs 74.3 after).

**Cost.** `god:timing`, one thread, idle machine: search p95 54.9 ms on 5x5
(max 81) and 93.3 ms on 6x6 (max 97); main thread p95 0.2 / 0.4 ms. Under
the 150 ms budget, unchanged.

**Decision.** Kept: wins are within noise, and calibration improves on both
sizes. The golden file (`godSearch.golden.json`) was re-recorded, since
the models and the bench's bot view changed; `god:golden` now sets
`plainHumanPrior` like the test does.

## Files

- `server/src/bot/bot.study.ts`: the study's simulation, reference player,
  all-seeing search, swap variants and experiment tables.
- `server/scripts/bot/study.ts`, `study.worker.ts`: the parallel driver.
  Run `npm run bot:study -- exp=<baseline|ceiling|layout|budget|god5|god6>
  games=N`.

Run times on this machine (24-26 threads): baseline 132 s, ceiling 681 s,
layout 115 s, budget 98 s, god6 77 s, god5 1202 s, ref-x20 282 s. In total
about 265,000 games were simulated:

| experiment | games |
|---|---:|
| baseline | 126,000 |
| ceiling | 54,600 + 2,400 |
| layout | 19,200 |
| budget | 31,200 |
| god6 | 3,600 |
| god5 | 28,000 |

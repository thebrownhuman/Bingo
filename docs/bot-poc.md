# Bingo bot: phase 1 proof of concept

Status: phase 2 done. Bots play in real rooms: **Practice vs bot** in the
lobby and **Add bot** in room setup (see [phase 2 status](#phase-2-status)).
Sections 1-4 are the phase 1 write-up (strategy, benchmark, pool, demo).

Code: `server/src/bot/` (+ `server/scripts/bot/`).

| file | what |
|---|---|
| `bot.strategy.ts` | pure brain: `chooseLayout`, `chooseCall(publicView, selfId, level, rng)`, opponent model, seeded RNG |
| `bot.sim.ts`, `bot.bench.ts` | pure game simulation and benchmark tables (no engine, no timers) |
| `bot.adapter.ts` | `BotSeat` interface: what a bot sees and does in one seat |
| `bot.inprocess.ts` | `InProcessHub` + in-process `BotSeat` driving `gameEngine` directly |
| `bot.agent.ts` | `BotAgent`: plays one seat, think delay, rematch, clean stop |
| `bot.pool.ts` | `BotPool`: warm house bot, acquire/release, cap, metrics |
| `bot.demo.ts` | 10 concurrent games on the real engine |
| `bot.identity.ts` | `bot-<uuid>` seat ids, levels, `isBotSeat` (phase 2) |
| `bot.service.ts` | `BotService`: the product's pool + hub, attaches agents to bot seats (phase 2) |

Commands (from `server/`):

```
npm run bot:bench            # 4000 games per mixed table + 20000 per all-hard table, ~90 s
npm run bot:bench -- 500     # quicker
npm run bot:demo             # ~9 s
npx vitest run src/bot       # 28 tests
```

## 1. Strategy

### Does the layout matter?

Every call marks every board, so against callers who ignore labels (a
uniformly random caller, or any strategy that depends only on board geometry,
like `normal`/`hard` against a random board) **no layout is better than any
other**: relabelling your board is invisible to them, so all layouts have the
same win chance by symmetry. The bot's own calls don't care either; it calls
whatever numbers its cells need.

Layout matters only when callers are biased by label, and humans are: they
call low numbers first and favourites like 7 early. So `chooseLayout`'s
default `'exploit'` style puts 1-16 (shuffled) on a **minimal 5-line cell
set**. Brute force over all C(12,5) = 792 line combinations shows the minimum
is 16 cells (e.g. rows 0 and 4, an off-centre column, both diagonals). Against
an ascending caller that board has 5 lines by call 16; a row-major 1..25 board
needs 21. Against unbiased callers it is exactly as good as random (the
symmetry argument), so the edge costs nothing. It would lose only against
callers biased towards high numbers, which we have no reason to expect.

Benchmark ablation, `normal` vs low-first callers: tuned board 100% vs random
board 63% at 4 players, 100% vs 26% at 8.

### Calling

- `easy`: a random uncalled number.
- `normal`: greedy on its own board. Score per candidate: immediate win
  (1,000,000) > lines completed now (1,000 each) > progress on unfinished
  lines through it (a line reaching k marks is worth 3^(k-1), so nearest-
  complete lines first) > cell flexibility (on more lines) > seeded random tie-break.
- `hard`: `normal` minus a danger score from opponent modelling (below).

`chooseCall` only reads the public view (see "Information boundary" below),
never returns a called number, and throws only when nothing is left to call.

### Information boundary: the bot never sees another board

A bot plays like a real player: it knows its own board and what everyone can
see on screen, nothing else. This is enforced by types and by the data path,
not by convention.

- **Type.** The strategy's only input is `BotView`, a structural subset of
  what `gameEngine.toPublicState(party, botUserId)` returns: `yourLayout`
  (own board), `calledNumbers`, `calls` (number, by whom, auto), and
  `players` as `Pick<PublicPlayer, 'userId' | 'linesCompleted' | 'quit'>`.
  `PublicPlayer` has no `layout` field, so there is nowhere to put an
  opponent's board; `PartyState` (with `players: Map<…, PlayerState>`) does
  not fit `BotView` and fails to compile.
- **Data path.** `BotSeat.snapshot()` returns `BotPublicState`, defined as
  `PublicPartyState & { yourLayout }`. The in-process seat acts through
  engine methods, but what it hands the agent is
  `structuredClone(gameEngine.toPublicState(party, this.userId))`: the same
  object the socket layer sends that player's browser, deep-copied so the
  agent holds no reference into engine state. The agent passes that object
  straight to `chooseCall(view, selfId, ...)`; it adds nothing.
- **Fair inputs used.** Opponents' public `linesCompleted` (shown in the UI)
  and the call log (who called what, and whether it was an auto-call). The
  hard level's opponent model reasons only from these.
- **Simulator.** `bot.sim.ts` follows the same rule: for each turn it builds a
  fresh `BotView` holding only that seat's board, the call log and every
  player's public line count.
- **Test** (`bot.boundary.test.ts`): `chooseCall` is wrapped in a spy. A full
  real-engine game (scripted human host, a hard and a normal pooled bot, three
  distinct boards) and 20 simulated 5-seat games (hard, normal, easy, lazy,
  random) record every strategy input. Each input is deep-searched: it must
  contain exactly one 25-entry array, equal to the caller's own board, and no
  key named like `layout`/`board` other than `yourLayout`. A third test proves
  the detector catches a board smuggled in at any depth.

### Opponent modelling, and why it is narrow

The task asked `hard` to avoid numbers that probably complete an opponent's
line. Thinking about it carefully, **for most opponents that is impossible,
not just hard**:

> Every uncalled number has the same public history: never called, passed
> over at every turn. If an opponent's board is random and their calls depend
> only on board geometry (any sensible bot, and most humans who arrange their
> own board), then swapping two uncalled labels on their board changes
> nothing anyone has observed. So every uncalled number is *exactly* equally
> likely to sit on their nearly finished lines, whatever the call log says.

So there is nothing to avoid, and the right move is to play for your own
board, i.e. `normal`. A Monte Carlo over plausible random opponent boards
would burn CPU to rediscover this.

The edge exists only when an opponent's board is tied to labels: a "lazy"
human who typed 1..25 in order (by rows, by columns, snaking, or reversed).
Then positions are guessable and their calls show which lines they chase. So
`hard` keeps, per opponent, a tiny Bayesian belief:

- hypotheses: "random board" (prior 0.7) or one of 6 patterned boards (0.05 each);
- likelihood of each non-auto call: "random" gives exactly 1/|uncalled|
  (by the symmetry above); patterned board B gives a softmax (beta 2) over
  "progress of the best line through it" on B, mixed with 20% uniform;
- if the room shows their public line count, a B that disagrees is ruled out;
- danger(n) = sum over opponents and boards of weight x (300 per line n
  completes + 5,000 if it gives them the win). Own immediate wins still come first.

Cost: 6 boards x one replay of at most 24 calls x 25 candidates, well under a
millisecond per decision. The constructed test: an opponent has called
1, 2, 3, 4; `normal` calls 5 (best for its own board) and `hard` never does
(row-major, column-major and both reversals all say 5 completes their line).

## 2. Benchmark

`npm run bot:bench`, 4000 games per table, fixed seeds. Seat kinds:

- `easy` / `normal` / `hard`: the bot (tuned layout unless `rndLayout`);
- `random`: random board, random calls;
- `lowFirst`: random board, always calls the lowest number left;
- `lazy`: patterned board (1..25 by rows/columns/snake/reversed), calls like `normal`.

Win share = average share of wins per seat of that kind (co-wins split);
fair share is 1/N. CI is 95% (normal approximation).

Games per table: 4000. Share = average win share per seat of that kind (co-wins split). x fair = share / (1/N).

| N | table | seat | win share % | 95% CI ± | fair % | x fair |
|---|---|---|---:|---:|---:|---:|
| 2 | easy vs 1 random | easy | 49.1 | 1.3 | 50.0 | 0.98 |
| 2 | easy vs 1 random | random | 50.9 | 1.3 | 50.0 | 1.02 |
| 2 | easy vs 1 lowFirst | easy | 79.0 | 1.1 | 50.0 | 1.58 |
| 2 | easy vs 1 lowFirst | lowFirst | 21.0 | 1.1 | 50.0 | 0.42 |
| 2 | easy vs 1 lazy | easy | 3.2 | 0.4 | 50.0 | 0.06 |
| 2 | easy vs 1 lazy | lazy | 96.8 | 0.4 | 50.0 | 1.94 |
| 2 | normal vs 1 random | normal | 97.5 | 0.4 | 50.0 | 1.95 |
| 2 | normal vs 1 random | random | 2.5 | 0.4 | 50.0 | 0.05 |
| 2 | normal vs 1 lowFirst | normal | 100.0 | 0.0 | 50.0 | 2.00 |
| 2 | normal vs 1 lowFirst | lowFirst | 0.0 | 0.0 | 50.0 | 0.00 |
| 2 | normal vs 1 lazy | normal | 54.2 | 1.4 | 50.0 | 1.08 |
| 2 | normal vs 1 lazy | lazy | 45.8 | 1.4 | 50.0 | 0.92 |
| 2 | hard vs 1 random | hard | 97.2 | 0.4 | 50.0 | 1.94 |
| 2 | hard vs 1 random | random | 2.8 | 0.4 | 50.0 | 0.06 |
| 2 | hard vs 1 lowFirst | hard | 100.0 | 0.0 | 50.0 | 2.00 |
| 2 | hard vs 1 lowFirst | lowFirst | 0.0 | 0.0 | 50.0 | 0.00 |
| 2 | hard vs 1 lazy | hard | 63.7 | 1.4 | 50.0 | 1.27 |
| 2 | hard vs 1 lazy | lazy | 36.3 | 1.4 | 50.0 | 0.73 |
| 2 | normal(rndLayout) vs 1 lowFirst | normal(rndLayout) | 97.2 | 0.4 | 50.0 | 1.94 |
| 2 | normal(rndLayout) vs 1 lowFirst | lowFirst | 2.8 | 0.4 | 50.0 | 0.06 |
| 2 | hard vs normal | hard | 50.0 | 1.0 | 50.0 | 1.00 |
| 2 | hard vs normal | normal | 50.0 | 1.0 | 50.0 | 1.00 |
| 2 | normal vs easy | normal | 94.2 | 0.6 | 50.0 | 1.88 |
| 2 | normal vs easy | easy | 5.8 | 0.6 | 50.0 | 0.12 |
| 2 | hard vs easy | hard | 94.8 | 0.5 | 50.0 | 1.90 |
| 2 | hard vs easy | easy | 5.2 | 0.5 | 50.0 | 0.10 |
| 4 | easy vs 3 random | easy | 24.4 | 1.1 | 25.0 | 0.98 |
| 4 | easy vs 3 random | random | 25.2 | 0.4 | 25.0 | 1.01 |
| 4 | easy vs 3 lowFirst | easy | 94.9 | 0.6 | 25.0 | 3.80 |
| 4 | easy vs 3 lowFirst | lowFirst | 1.7 | 0.2 | 25.0 | 0.07 |
| 4 | easy vs 1 lazy + 2 random | easy | 12.8 | 0.8 | 25.0 | 0.51 |
| 4 | easy vs 1 lazy + 2 random | lazy | 61.8 | 1.3 | 25.0 | 2.47 |
| 4 | easy vs 1 lazy + 2 random | random | 12.7 | 0.6 | 25.0 | 0.51 |
| 4 | normal vs 3 random | normal | 63.6 | 1.3 | 25.0 | 2.55 |
| 4 | normal vs 3 random | random | 12.1 | 0.4 | 25.0 | 0.48 |
| 4 | normal vs 3 lowFirst | normal | 100.0 | 0.0 | 25.0 | 4.00 |
| 4 | normal vs 3 lowFirst | lowFirst | 0.0 | 0.0 | 25.0 | 0.00 |
| 4 | normal vs 1 lazy + 2 random | normal | 44.0 | 1.3 | 25.0 | 1.76 |
| 4 | normal vs 1 lazy + 2 random | lazy | 41.6 | 1.3 | 25.0 | 1.66 |
| 4 | normal vs 1 lazy + 2 random | random | 7.2 | 0.4 | 25.0 | 0.29 |
| 4 | hard vs 3 random | hard | 60.8 | 1.3 | 25.0 | 2.43 |
| 4 | hard vs 3 random | random | 13.1 | 0.4 | 25.0 | 0.52 |
| 4 | hard vs 3 lowFirst | hard | 99.9 | 0.1 | 25.0 | 4.00 |
| 4 | hard vs 3 lowFirst | lowFirst | 0.0 | 0.0 | 25.0 | 0.00 |
| 4 | hard vs 1 lazy + 2 random | hard | 48.5 | 1.3 | 25.0 | 1.94 |
| 4 | hard vs 1 lazy + 2 random | lazy | 33.5 | 1.2 | 25.0 | 1.34 |
| 4 | hard vs 1 lazy + 2 random | random | 9.0 | 0.5 | 25.0 | 0.36 |
| 4 | normal(rndLayout) vs 3 lowFirst | normal(rndLayout) | 62.9 | 1.3 | 25.0 | 2.52 |
| 4 | normal(rndLayout) vs 3 lowFirst | lowFirst | 12.4 | 0.4 | 25.0 | 0.49 |
| 4 | hard, normal, easy, random | hard | 40.9 | 1.2 | 25.0 | 1.64 |
| 4 | hard, normal, easy, random | normal | 42.1 | 1.2 | 25.0 | 1.68 |
| 4 | hard, normal, easy, random | easy | 11.0 | 0.7 | 25.0 | 0.44 |
| 4 | hard, normal, easy, random | random | 6.0 | 0.6 | 25.0 | 0.24 |
| 4 | hard, normal, lazy, random | hard | 39.0 | 1.2 | 25.0 | 1.56 |
| 4 | hard, normal, lazy, random | normal | 37.9 | 1.2 | 25.0 | 1.51 |
| 4 | hard, normal, lazy, random | lazy | 19.4 | 1.0 | 25.0 | 0.78 |
| 4 | hard, normal, lazy, random | random | 3.7 | 0.5 | 25.0 | 0.15 |
| 8 | easy vs 7 random | easy | 12.6 | 0.8 | 12.5 | 1.01 |
| 8 | easy vs 7 random | random | 12.5 | 0.1 | 12.5 | 1.00 |
| 8 | easy vs 7 lowFirst | easy | 99.5 | 0.2 | 12.5 | 7.96 |
| 8 | easy vs 7 lowFirst | lowFirst | 0.1 | 0.0 | 12.5 | 0.01 |
| 8 | easy vs 1 lazy + 6 random | easy | 10.8 | 0.8 | 12.5 | 0.86 |
| 8 | easy vs 1 lazy + 6 random | lazy | 27.5 | 1.1 | 12.5 | 2.20 |
| 8 | easy vs 1 lazy + 6 random | random | 10.3 | 0.2 | 12.5 | 0.82 |
| 8 | normal vs 7 random | normal | 25.7 | 1.1 | 12.5 | 2.06 |
| 8 | normal vs 7 random | random | 10.6 | 0.2 | 12.5 | 0.85 |
| 8 | normal vs 7 lowFirst | normal | 100.0 | 0.0 | 12.5 | 8.00 |
| 8 | normal vs 7 lowFirst | lowFirst | 0.0 | 0.0 | 12.5 | 0.00 |
| 8 | normal vs 1 lazy + 6 random | normal | 24.3 | 1.1 | 12.5 | 1.95 |
| 8 | normal vs 1 lazy + 6 random | lazy | 24.3 | 1.1 | 12.5 | 1.94 |
| 8 | normal vs 1 lazy + 6 random | random | 8.6 | 0.2 | 12.5 | 0.69 |
| 8 | hard vs 7 random | hard | 25.5 | 1.1 | 12.5 | 2.04 |
| 8 | hard vs 7 random | random | 10.6 | 0.2 | 12.5 | 0.85 |
| 8 | hard vs 7 lowFirst | hard | 100.0 | 0.0 | 12.5 | 8.00 |
| 8 | hard vs 7 lowFirst | lowFirst | 0.0 | 0.0 | 12.5 | 0.00 |
| 8 | hard vs 1 lazy + 6 random | hard | 25.0 | 1.1 | 12.5 | 2.00 |
| 8 | hard vs 1 lazy + 6 random | lazy | 19.7 | 1.0 | 12.5 | 1.58 |
| 8 | hard vs 1 lazy + 6 random | random | 9.2 | 0.2 | 12.5 | 0.74 |
| 8 | normal(rndLayout) vs 7 lowFirst | normal(rndLayout) | 25.8 | 1.1 | 12.5 | 2.06 |
| 8 | normal(rndLayout) vs 7 lowFirst | lowFirst | 10.6 | 0.2 | 12.5 | 0.85 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | hard | 18.2 | 0.6 | 12.5 | 1.45 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | normal | 17.0 | 0.6 | 12.5 | 1.36 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | easy | 8.8 | 0.4 | 12.5 | 0.70 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | random | 4.1 | 0.5 | 12.5 | 0.33 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | lazy | 8.1 | 0.7 | 12.5 | 0.65 |
| 8 | hard, normal, lazy, 5 random | hard | 22.2 | 1.0 | 12.5 | 1.77 |
| 8 | hard, normal, lazy, 5 random | normal | 23.8 | 1.1 | 12.5 | 1.90 |
| 8 | hard, normal, lazy, 5 random | lazy | 16.3 | 0.9 | 12.5 | 1.30 |
| 8 | hard, normal, lazy, 5 random | random | 7.6 | 0.2 | 12.5 | 0.61 |


### What it says

- **`normal` and `hard` crush casual callers**: about 1.95x fair share
  heads-up, 2.5x at 4 players, 2.1x at 8 vs random callers, and 100% vs
  low-first callers at every size (that last part is mostly the tuned layout,
  see the `rndLayout` rows).
- **`easy` is fair**: about 1.0x against random callers, as it should be, since
  it *is* a random caller. (It still beats low-first humans thanks to the tuned board.)
- **`hard` is not better than `normal` in general, and the benchmark shows it
  honestly**: head-to-head it is exactly 50.0% vs 50.0%, and at mixed tables
  the two are within each other's CI. That is the symmetry argument above in
  numbers: against geometry-driven opponents there is no signal.
- **`hard` beats `normal` against a lazy human**: 63.7% vs 54.2% heads-up
  (+9.5 points, CIs ±1.4), 48.5% vs 44.0% at 4 players; at 8 players the gain
  is inside the noise (25.0% vs 24.3%), because with 7 others calling, one
  avoided number rarely matters.
- **When both are at the table, `normal` free-rides**: `hard`'s blocking of
  the lazy human helps every other seat as much as it helps `hard`, so in
  "hard, normal, lazy, ..." tables they come out level.
- **Lazy humans gang up by accident**: row-major, column-major and their
  reversals have the *same 12 line sets*, so several lazy humans finish
  together. In a first run with all-lazy opponents they co-won every single
  game (e.g. 3 lazy vs `normal`: lazies 32.7% each, `normal` 1.8%). Those
  tables were replaced by "1 lazy + randoms", which is the realistic mix.

So for the product: `easy` is a fair opponent, `normal` is already strong,
and `hard` is `normal` plus a cheap edge against people who don't arrange
their board. Naming suggestion: Easy / Normal / Hard stays honest if Hard's
description doesn't promise more than that.

### Hard vs hard: is the game fair by turn position?

All seats `hard`, 20,000 games per table. Turn order is random per game, as
in the engine. Rows give the win share by turn position (1 = calls first);
co-wins are split. `exploit` is the product board (1-16 on a minimal 5-line
cell set); `random` is a shuffled board, to separate a layout effect from a
position effect. Reproduce with `npm run bot:bench`.

| layout | N | games | position | win share % | 95% CI ± | fair % | x fair |
|---|---|---:|---:|---:|---:|---:|---:|
| exploit | 2 | 20000 | 1 | 46.1 * | 0.5 | 50.0 | 0.92 |
| exploit | 2 | 20000 | 2 | 53.9 * | 0.5 | 50.0 | 1.08 |
| exploit | 4 | 20000 | 1 | 23.9 * | 0.3 | 25.0 | 0.96 |
| exploit | 4 | 20000 | 2 | 22.8 * | 0.3 | 25.0 | 0.91 |
| exploit | 4 | 20000 | 3 | 23.4 * | 0.3 | 25.0 | 0.94 |
| exploit | 4 | 20000 | 4 | 29.9 * | 0.4 | 25.0 | 1.20 |
| exploit | 8 | 20000 | 1 | 13.2 * | 0.2 | 12.5 | 1.06 |
| exploit | 8 | 20000 | 2 | 11.9 * | 0.2 | 12.5 | 0.96 |
| exploit | 8 | 20000 | 3 | 11.3 * | 0.2 | 12.5 | 0.90 |
| exploit | 8 | 20000 | 4 | 11.2 * | 0.2 | 12.5 | 0.90 |
| exploit | 8 | 20000 | 5 | 11.2 * | 0.2 | 12.5 | 0.90 |
| exploit | 8 | 20000 | 6 | 11.4 * | 0.2 | 12.5 | 0.91 |
| exploit | 8 | 20000 | 7 | 12.5 | 0.2 | 12.5 | 1.00 |
| exploit | 8 | 20000 | 8 | 17.3 * | 0.3 | 12.5 | 1.38 |
| random | 2 | 20000 | 1 | 48.7 * | 0.6 | 50.0 | 0.97 |
| random | 2 | 20000 | 2 | 51.3 * | 0.6 | 50.0 | 1.03 |
| random | 4 | 20000 | 1 | 20.5 * | 0.5 | 25.0 | 0.82 |
| random | 4 | 20000 | 2 | 26.7 * | 0.5 | 25.0 | 1.07 |
| random | 4 | 20000 | 3 | 30.8 * | 0.5 | 25.0 | 1.23 |
| random | 4 | 20000 | 4 | 22.0 * | 0.5 | 25.0 | 0.88 |
| random | 8 | 20000 | 1 | 13.8 * | 0.4 | 12.5 | 1.10 |
| random | 8 | 20000 | 2 | 16.8 * | 0.4 | 12.5 | 1.34 |
| random | 8 | 20000 | 3 | 20.6 * | 0.5 | 12.5 | 1.65 |
| random | 8 | 20000 | 4 | 15.0 * | 0.4 | 12.5 | 1.20 |
| random | 8 | 20000 | 5 | 7.8 * | 0.3 | 12.5 | 0.62 |
| random | 8 | 20000 | 6 | 8.2 * | 0.3 | 12.5 | 0.66 |
| random | 8 | 20000 | 7 | 8.4 * | 0.3 | 12.5 | 0.67 |
| random | 8 | 20000 | 8 | 9.5 * | 0.3 | 12.5 | 0.76 |

| layout | N | co-win rate % | avg calls to finish |
|---|---|---:|---:|
| exploit | 2 | 55.3 | 16.68 |
| exploit | 4 | 74.0 | 16.56 |
| exploit | 8 | 79.1 | 16.48 |
| random | 2 | 18.9 | 18.14 |
| random | 4 | 39.2 | 19.13 |
| random | 8 | 48.7 | 19.38 |

**Finding: there is no first-caller edge. There is a "who is on the move when
boards ripen" edge, and it is large at 8 players.**

- Heads-up it is mild: 46/54 (exploit) and 49/51 (random), second caller ahead.
- At 8 players with random boards, positions 2-4 get 1.2-1.65x fair share and
  positions 5-8 get 0.62-0.76x. With product boards the last seat gets 1.38x.
- The peaks sit exactly at the typical finishing call. Product boards finish
  at about call 16.5, which is position 16 mod N: 2 heads-up, 4 at 4 players,
  8 at 8 players. Random boards finish at about call 19, which falls in
  positions 1-3 of a round (calls 17-19 at 8 players, call 19 = position 3 at
  4 players). The best positions match those calls.
- Why: a call marks everyone's board, but the player on the move can call
  their *own* winning number (strong players always do), taking a sole win
  before the others reach their turn. The seats that tend to be on the move
  around call 16-19 convert "one away" into a win first.
- Co-wins are common among strong players: 55-79% of games with product
  boards. Every hard bot puts 1-16 on its 5 lines, so calls that help one
  help all. With random boards the rate is 19-49%. Games last 16.5 calls with
  product boards and 18-19 with random ones.

What this means for the rules (product decision, not changed here):

- Random turn order per game already makes it fair in expectation over many
  games. No single game is fair by position, and at 8 strong players the
  spread is wide (0.62x to 1.65x).
- Phase 2 options, if wanted: rotate the starting seat across rematches in a
  party, so every player gets each position equally. Or show the turn order
  before the game so it is at least visible. Changing the win rule (for
  example, a called number only counts for the caller on that turn) would
  remove the edge but would be a different game.
- The co-win rate with product boards says the 'exploit' layout makes bot vs
  bot games samey: bots co-win most games. That is fine against humans,
  who are the real audience. If bot-only tables ever appear (spectator demos),
  give bots random boards.

## 3. Elastic pool: one brain, many games

```
            BotPool (one per process)                    gameEngine (same process)
  +-------------------------------------------+
  | warm house bot  [idle]                    |
  | game 5UAT  -> BotAgent(hard)  --BotSeat-->|--> joinParty / setLayout / setReady / callNumber
  | game UJ22  -> BotAgent(normal)--BotSeat-->|
  | game R8TS  -> BotAgent(easy), BotAgent(hard)
  +-------------------------------------------+
        all agents call the same stateless strategy (bot.strategy.ts)
```

- `new BotPool()` holds one warm idle **house bot**, so the first practice
  game starts with no setup.
- `acquire(gameId, { seat, level })` binds the warm bot (or a fresh one) to a
  seat, starts its agent and refills the warm slot. A game may have several bots.
- `release(gameId)` stops that game's agents; the pool drops back to the warm
  bot. Agents release their game themselves when it finishes or the room
  closes (`autoRelease`, default on). On a finish with the room still open
  the bot first leaves its seat, so the host's restart is not blocked.
- Cap: `maxActive` (default 50). Past it `acquire` throws `BotPoolFullError`:
  "All practice bots are busy right now (50 games). Try again in a minute."
- Metrics: `active`, `idle`, `size`, `peak`, `spawned`, `released`, `refused`, `games`.
- `shutdown()` stops everything, drops the warm bot and refuses new work.

A `BotAgent` plays one seat through the `BotSeat` interface (`join`,
`setLayout`, `ready`, `call`, `leave`, `snapshot`, `subscribe`; all actions
return Promises so a socket.io seat can implement the same interface). On
every room change it checks whether it is its turn; if so it waits a think
delay (product 0.8-2.5 s, tests and demo much shorter), **re-reads the room**
(an auto-call or quit may have happened meanwhile) and calls. A lost race is
logged and ignored; the next room change re-arms it. Back in setup (rematch)
it re-arranges and readies again. `stop()` is idempotent and clears its
timer and subscription.

No leaks, checked by tests with fake timers (`vi.getTimerCount() === 0`)
after release, after a party is closed mid-think, after a finished game and
after `shutdown()`, and by the demo's leak check (agents, hub listeners,
rooms all 0).

### Why not a container (or process) per game

A bot decision is microseconds to under a millisecond of CPU, and a bot in
play is a few hundred bytes plus one timer. The whole "scale up" is creating
an object. A container per game would cost seconds to start, tens of MB of
memory each, an orchestrator, and a network hop for every move, on a small
home server, to run code that needs none of that isolation. Even 50
concurrent bot games is noise next to the Socket.IO traffic of their human
players. If bots ever needed isolation (e.g. heavy search), the next step
would be one separate bot *process* using a socket adapter, still one brain
for many games, not one per game.

## 4. Demo

`npm run bot:demo`: 10 games at once on the real `gameEngine`, each with a
scripted human host (low-first or random caller, random board) and one or two
pooled bots. The entry script points `BINGO_PLAYERS_DIR` at an empty temp
dir before the engine loads, and all seat ids are made up, so `recordGame`
finds no account and nothing real is read or written. Output of one run:

```
t= 0.0s  pool ready with 1 warm house bot
t= 0.0s  pool size  2  (active 1, idle 1)  ##
t= 0.2s  pool size  3  (active 2, idle 1)  ###
t= 0.4s  pool size  4  (active 3, idle 1)  ####
t= 0.6s  pool size  5  (active 4, idle 1)  #####
t= 0.6s  pool size  6  (active 5, idle 1)  ######
t= 0.8s  pool size  7  (active 6, idle 1)  #######
t= 0.8s  pool size  8  (active 7, idle 1)  ########
t= 1.0s  pool size  9  (active 8, idle 1)  #########
t= 1.2s  pool size 10  (active 9, idle 1)  ##########
t= 1.4s  pool size 11  (active 10, idle 1)  ###########
t= 1.4s  pool size 12  (active 11, idle 1)  ############
t= 1.7s  pool size 13  (active 12, idle 1)  #############
t= 1.7s  pool size 14  (active 13, idle 1)  ##############
t= 1.9s  pool size 15  (active 14, idle 1)  ###############
t= 5.2s  game  1 [L4G4] random   vs normal      -> winner bot(normal) after 17 calls
t= 5.2s  pool size 14  (active 13, idle 1)  ##############
t= 5.9s  game  3 [R8TS] random   vs easy+hard   -> winner bot(hard) after 20 calls
t= 5.9s  pool size 12  (active 11, idle 1)  ############
t= 6.1s  game  2 [NAAP] lowFirst vs hard        -> winner bot(hard) after 17 calls
t= 6.1s  pool size 11  (active 10, idle 1)  ###########
t= 6.3s  game  4 [JXT7] lowFirst vs normal+hard -> winner bot(normal) + bot(hard) after 16 calls
t= 6.3s  pool size  9  (active 8, idle 1)  #########
t= 6.9s  game  0 [G3NE] lowFirst vs easy        -> winner human(lowFirst) + bot(easy) after 21 calls
t= 6.9s  pool size  8  (active 7, idle 1)  ########
t= 7.0s  game  5 [SZ9H] random   vs hard        -> winner bot(hard) after 19 calls
t= 7.0s  pool size  7  (active 6, idle 1)  #######
t= 7.2s  game  6 [JKUY] lowFirst vs normal      -> winner bot(normal) after 18 calls
t= 7.2s  pool size  6  (active 5, idle 1)  ######
t= 7.3s  game  8 [Y6V7] lowFirst vs hard+hard   -> winner bot(hard) + bot(hard) after 16 calls
t= 7.3s  pool size  4  (active 3, idle 1)  ####
t= 8.1s  game  7 [RDW5] random   vs easy+normal -> winner human(random) after 19 calls
t= 8.1s  pool size  2  (active 1, idle 1)  ##
t= 8.6s  game  9 [B283] random   vs easy        -> winner bot(easy) after 21 calls
t= 8.6s  pool size  1  (active 0, idle 1)  #

Results:
  game  0 [G3NE] lowFirst vs easy        -> winner human(lowFirst) + bot(easy) after 21 calls
  game  1 [L4G4] random   vs normal      -> winner bot(normal) after 17 calls
  game  2 [NAAP] lowFirst vs hard        -> winner bot(hard) after 17 calls
  game  3 [R8TS] random   vs easy+hard   -> winner bot(hard) after 20 calls
  game  4 [JXT7] lowFirst vs normal+hard -> winner bot(normal) + bot(hard) after 16 calls
  game  5 [SZ9H] random   vs hard        -> winner bot(hard) after 19 calls
  game  6 [JKUY] lowFirst vs normal      -> winner bot(normal) after 18 calls
  game  7 [RDW5] random   vs easy+normal -> winner human(random) after 19 calls
  game  8 [Y6V7] lowFirst vs hard+hard   -> winner bot(hard) + bot(hard) after 16 calls
  game  9 [B283] random   vs easy        -> winner bot(easy) after 21 calls

Final pool metrics: {"active":0,"idle":1,"size":1,"peak":14,"spawned":15,"released":14,"refused":0,"games":0}
Leak check: {"agents":0,"hubListeners":0,"rooms":0}
t= 8.7s  pool size  0  (active 0, idle 0)  
t= 8.7s  done
```

Pool: 1 warm bot -> 15 (14 active + 1 warm) -> back to 1 warm bot, in about 9 s.

## 5. Phase 2: wiring into the product

### Phase 2 status

Shipped on `feature/bot-phase2`. Decisions taken: any game with a bot is
practice (no history for anyone in it); Easy/Normal/Hard all ship, with Hard
described only as "Normal, plus an edge against predictable boards"; pool cap
50; bots leave when their game ends and the host re-adds them for a rematch.

- **Seats.** `bot-<uuid>` ids with `bot: { level }` on the seat and on
  `PublicPlayer`. `gameEngine.addBot(roomCode, hostId, level)`: host only,
  setup only, within the seat cap and the pool cap. Bots are named
  "Bot N" (lowest free number), always connected (no heartbeat, no grace,
  never away), never host. A room with only bots, or only bots and guests,
  closes. A kick removes the bot and releases its agent.
- **Events.** The engine keeps its primary listener (the socket layer) and
  adds `subscribe(observer)` for more; `publishStateChange` notifies both.
  The bot hub is an observer, so bots see every human call.
- **BotService** (`server/src/bot/bot.service.ts`): one pool (cap 50,
  think time 0.8-2.5 s), an in-process hub; reactions are coalesced per room.
  Agents are released when the game finishes, the party closes or the seat
  goes. Pool metrics (`active`, `peak`, `refused`, `games`) go to a log line.
- **Practice.** `practice: true` on public state when any seat is a bot;
  `recordGame` is skipped for everyone in such a game.
- **Snapshots.** Bot seats persist with their level and are validated (id
  and level match, host is never a bot); on restore a pool bot is
  re-acquired for each and picks up mid-game. If the pool is full on
  restore, the turn timer's auto-calls cover the seat.
- **Sockets.** `party:practice { level }` (creates a room, adds one bot) and
  `party:addBot { roomCode, level }`, both rate-limited per account (burst
  8, 16 a minute) and refused for guests. Removing a bot is `party:kick`.
- **Client.** Lobby **Practice vs bot** and host **Add bot** (setup cards,
  and the room menu for a phone still arranging), each with a level picker; a bot chip with its level in the player list, strip, turn
  banner, called numbers and game over; a "practice game, not saved" note on
  game over. The session dialogs and the level picker are lazy-loaded, which
  keeps the initial bundle under the 500 kB budget.
- **Tests.** `bot.product.test.ts`, `socket.bots.test.ts`, the information
  boundary test played through `addBot` with 2 humans and 3 bots, client
  specs, and `e2e/tests/bots.spec.ts`.

**Still open:** "keep bots for rematch"; pool metrics on an admin page
rather than a log line; a separate "vs bots" record.

### Original phase 2 plan

Kept for reference; the status above is what shipped.

**Engine/server hooks needed** (none were made in phase 1):

1. **Event fan-out.** `gameEngine.onStateChange` / `onPartyClosed` /
   `onPlayerRemoved` each hold one listener, owned by `socket.ts`. Either make
   them multi-listener, or have the socket layer forward to the bot hub after
   its own broadcast. Also every socket handler that mutates a room must
   notify the hub (or the hub listens to the same broadcast path), so bots see
   human calls.
2. **Bot seats.** A `kind: 'bot'` (or the guest flag) on `PlayerState`, set by
   a new `addBot(roomCode, level)` engine call. Bot seats are always
   `connected`, exempt from the heartbeat watchdog (`socket.ts` interval) and
   the disconnect grace.
3. **Never host.** `handOffHost` and `migrateHostFromAway` skip bot seats; if
   only bots would remain, close the party (and the pool releases them).
4. **Presence.** `anyLivePlayerConnected` / the abandon timer count humans
   only, so a room whose humans all left doesn't keep bots playing forever.
5. **Stats.** Bots have no account (recordGame is a no-op for them). Practice
   games (any game with a bot) are kept out of the humans' win/loss stats by
   default via a `practice` flag on the party; the user decides whether to
   show them separately later.
6. **Snapshots.** `room.snapshot.ts` persists bot seats with their level; on
   restore the server re-acquires a pool bot for each (the agent re-reads
   state, so it picks up mid-game).
7. **Opponent view.** Room snapshots/`PublicPlayer` get `isBot` and `level`
   so the client can show a bot badge.

**Product features:**

- **Practice vs bot** button in the lobby: creates a room hosted by the
  user, adds one bot (level picker: Easy/Normal/Hard), skips the waiting
  screen. Refusal from the cap shows the pool's message.
- **Add bot** for the host in room setup (any level, up to the 8-seat limit),
  and **Remove bot** (kick works for bots).
- Bot seats in room snapshots, with a bot badge in the player list.
- A bot never becomes host (hook 3).
- Practice games out of win/loss stats unless the user decides otherwise (hook 5).
- **Rematches.** Today a pooled bot leaves its seat when its game finishes
  (auto-release calls `BotSeat.leave()`, then releases), so a host restart is
  never stuck on an unready bot; the host adds a bot again for the next game.
  A "keep bots for rematch" option (the agent's `stayForRematch`, with the
  pool holding the bot across restarts) comes later.
- Think delay 0.8-2.5 s in product (`PRODUCT_THINK_MS`).
- Pool metrics on the admin/ops page (`active`, `peak`, `refused`).
- Later and optional: a socket.io `BotSeat` so bots can run in a separate
  process (same agent and pool code), if the game server ever needs it.

**Open questions for the user:**

- Should practice games count in stats at all (separate "vs bots" record?)
- Keep Hard as a level given it only beats Normal against patterned boards,
  or ship Easy/Normal only plus a "Hard" that is Normal with less think time?
- Cap of 50 concurrent bots OK for the NUC?

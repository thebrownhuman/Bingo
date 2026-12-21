# Bingo bot: phase 1 proof of concept

Status: phase 2 done. Bots play in real rooms: **Practice vs bot** in the
lobby and **Add bot** in room setup (see [phase 2 status](#phase-2-status)).
Sections 1-4 are the phase 1 write-up (strategy, benchmark, pool, demo).

Code: `server/src/bot/` (+ `server/scripts/bot/`).

| file | what |
|---|---|
| `bot.strategy.ts` | pure brain: `chooseLayout`, `chooseCall(publicView, selfId, level, rng)`, opponent model |
| `bot.lethal.ts` | the `lethal` level's caller (see [Lethal](#lethal)) |
| `bot.rng.ts` | seeded RNG and shuffle |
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
npm run bot:bench            # 4000 games per mixed table (20000 for lethal vs hard) + 20000 per all-hard table, ~17 min (lethal tables are most of it)
npm run bot:bench -- 500     # quicker
npm run bot:demo             # ~9 s
npx vitest run src/bot       # 61 tests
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
- `lethal`: plays to finish first rather than to complete lines now (see
  [Lethal](#lethal)).

`chooseCall` only reads the public view (see "Information boundary" below),
never returns a called number, and throws only when nothing is left to call.

### Information boundary: the bot never sees an opponent's board

A bot plays like a real player: it knows its own board and what everyone can
see on screen (in Teams, its teammates' boards too, as a person in that seat
sees them), nothing else. This is enforced by types and by the data path,
not by convention.

- **Type.** The strategy's only input is `BotView`, a structural subset of
  what `gameEngine.toPublicState(party, botUserId)` returns: `yourLayout`
  (own board), `calledNumbers`, `calls` (number, by whom, auto), and
  `players` as `Pick<PublicPlayer, 'userId' | 'linesCompleted' | 'quit'>`.
  `PublicPlayer` has no `layout` field, so there is nowhere to put an
  opponent's board; `PartyState` (with `players: Map<…, PlayerState>`) does
  not fit `BotView` and fails to compile. In a teams game the view also
  carries each player's `team` and `yourTeammates`: the engine's
  `teammateBoards`, the seat's teammates' boards as of the last call (a God
  mode swap since then never shows), the same thing a person in the seat
  sees. A board listed for anyone but a teammate is ignored
  (`teammateLayouts`). See [Teams](#teams).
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
- **Blind mode.** In a Blind game the engine sends a bot `null` for every
  opponent's count (teammates' stay visible in Teams), exactly as it does a
  person's browser. Hard rules nothing out on a `null` count; Lethal's board
  sampling accepts any board short of the winning lines. Tested in
  `shared/src/bot/bot.blind.test.ts`.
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
- if the room shows their public line count, a B that disagrees is ruled out
  (in Blind mode the count is `null` and rules nothing out);
- danger(n) = sum over opponents and boards of weight x (300 per line n
  completes + 5,000 if it gives them the win). Own immediate wins still come first.

Cost: 6 boards x one replay of at most 24 calls x 25 candidates, well under a
millisecond per decision. The constructed test: an opponent has called
1, 2, 3, 4; `normal` calls 5 (best for its own board) and `hard` never does
(row-major, column-major and both reversals all say 5 completes their line).

## 2. Benchmark

`npm run bot:bench`, 4000 games per table, fixed seeds. Seat kinds:

- `easy` / `normal` / `hard` / `lethal`: the bot (tuned layout unless `rndLayout`;
  `lethal` plays the `edge` layout when another seat is a bot);
- `random`: random board, random calls;
- `lowFirst`: random board, always calls the lowest number left;
- `lazy`: patterned board (1..25 by rows/columns/snake/reversed), calls like `normal`;
- `biased`: random board; each call is greedy like `normal` half the time, else
  a low number (the k-th lowest left with weight e^(-k/1.5)).

Win share = average share of wins per seat of that kind (co-wins split);
fair share is 1/N. CI is 95% (normal approximation).

Games per table: 4000 unless the games column says more. Share = average win share per seat of that kind (co-wins split). x fair = share / (1/N). "*" = 95% CI excludes the fair share.

| N | table | games | seat | win share % | 95% CI ± | fair % | x fair |
|---|---|---:|---|---:|---:|---:|---:|
| 2 | easy vs 1 random | 4000 | easy | 49.1 | 1.3 | 50.0 | 0.98 |
| 2 | easy vs 1 random | 4000 | random | 50.9 | 1.3 | 50.0 | 1.02 |
| 2 | easy vs 1 lowFirst | 4000 | easy | 79.0 * | 1.1 | 50.0 | 1.58 |
| 2 | easy vs 1 lowFirst | 4000 | lowFirst | 21.0 * | 1.1 | 50.0 | 0.42 |
| 2 | easy vs 1 lazy | 4000 | easy | 3.2 * | 0.4 | 50.0 | 0.06 |
| 2 | easy vs 1 lazy | 4000 | lazy | 96.8 * | 0.4 | 50.0 | 1.94 |
| 2 | easy vs 1 biased | 4000 | easy | 27.4 * | 1.2 | 50.0 | 0.55 |
| 2 | easy vs 1 biased | 4000 | biased | 72.6 * | 1.2 | 50.0 | 1.45 |
| 2 | normal vs 1 random | 4000 | normal | 97.2 * | 0.4 | 50.0 | 1.94 |
| 2 | normal vs 1 random | 4000 | random | 2.8 * | 0.4 | 50.0 | 0.06 |
| 2 | normal vs 1 lowFirst | 4000 | normal | 100.0 * | 0.0 | 50.0 | 2.00 |
| 2 | normal vs 1 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 50.0 | 0.00 |
| 2 | normal vs 1 lazy | 4000 | normal | 56.1 * | 1.4 | 50.0 | 1.12 |
| 2 | normal vs 1 lazy | 4000 | lazy | 43.9 * | 1.4 | 50.0 | 0.88 |
| 2 | normal vs 1 biased | 4000 | normal | 89.5 * | 0.8 | 50.0 | 1.79 |
| 2 | normal vs 1 biased | 4000 | biased | 10.5 * | 0.8 | 50.0 | 0.21 |
| 2 | hard vs 1 random | 4000 | hard | 97.4 * | 0.4 | 50.0 | 1.95 |
| 2 | hard vs 1 random | 4000 | random | 2.6 * | 0.4 | 50.0 | 0.05 |
| 2 | hard vs 1 lowFirst | 4000 | hard | 100.0 * | 0.0 | 50.0 | 2.00 |
| 2 | hard vs 1 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 50.0 | 0.00 |
| 2 | hard vs 1 lazy | 4000 | hard | 64.2 * | 1.3 | 50.0 | 1.28 |
| 2 | hard vs 1 lazy | 4000 | lazy | 35.8 * | 1.3 | 50.0 | 0.72 |
| 2 | hard vs 1 biased | 4000 | hard | 89.8 * | 0.8 | 50.0 | 1.80 |
| 2 | hard vs 1 biased | 4000 | biased | 10.2 * | 0.8 | 50.0 | 0.20 |
| 2 | lethal vs 1 random | 4000 | lethal | 97.8 * | 0.4 | 50.0 | 1.96 |
| 2 | lethal vs 1 random | 4000 | random | 2.2 * | 0.4 | 50.0 | 0.04 |
| 2 | lethal vs 1 lowFirst | 4000 | lethal | 100.0 * | 0.0 | 50.0 | 2.00 |
| 2 | lethal vs 1 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 50.0 | 0.00 |
| 2 | lethal vs 1 lazy | 4000 | lethal | 66.6 * | 1.2 | 50.0 | 1.33 |
| 2 | lethal vs 1 lazy | 4000 | lazy | 33.4 * | 1.2 | 50.0 | 0.67 |
| 2 | lethal vs 1 biased | 4000 | lethal | 92.4 * | 0.7 | 50.0 | 1.85 |
| 2 | lethal vs 1 biased | 4000 | biased | 7.6 * | 0.7 | 50.0 | 0.15 |
| 2 | normal(rndLayout) vs 1 lowFirst | 4000 | normal(rndLayout) | 97.3 * | 0.4 | 50.0 | 1.95 |
| 2 | normal(rndLayout) vs 1 lowFirst | 4000 | lowFirst | 2.7 * | 0.4 | 50.0 | 0.05 |
| 2 | lethal vs hard | 20000 | lethal | 57.5 * | 0.6 | 50.0 | 1.15 |
| 2 | lethal vs hard | 20000 | hard | 42.5 * | 0.6 | 50.0 | 0.85 |
| 2 | lethal vs normal | 4000 | lethal | 56.5 * | 1.3 | 50.0 | 1.13 |
| 2 | lethal vs normal | 4000 | normal | 43.5 * | 1.3 | 50.0 | 0.87 |
| 2 | hard vs normal | 4000 | hard | 49.6 | 1.0 | 50.0 | 0.99 |
| 2 | hard vs normal | 4000 | normal | 50.4 | 1.0 | 50.0 | 1.01 |
| 2 | normal vs easy | 4000 | normal | 94.5 * | 0.5 | 50.0 | 1.89 |
| 2 | normal vs easy | 4000 | easy | 5.5 * | 0.5 | 50.0 | 0.11 |
| 2 | hard vs easy | 4000 | hard | 94.8 * | 0.5 | 50.0 | 1.90 |
| 2 | hard vs easy | 4000 | easy | 5.2 * | 0.5 | 50.0 | 0.10 |
| 3 | lethal vs 2 hard | 4000 | lethal | 31.4 * | 0.7 | 33.3 | 0.94 |
| 3 | lethal vs 2 hard | 4000 | hard | 34.3 * | 0.4 | 33.3 | 1.03 |
| 3 | lethal, hard, biased | 4000 | lethal | 48.4 * | 1.3 | 33.3 | 1.45 |
| 3 | lethal, hard, biased | 4000 | hard | 43.3 * | 1.2 | 33.3 | 1.30 |
| 3 | lethal, hard, biased | 4000 | biased | 8.3 * | 0.7 | 33.3 | 0.25 |
| 3 | lethal, hard, lazy | 4000 | lethal | 44.4 * | 1.3 | 33.3 | 1.33 |
| 3 | lethal, hard, lazy | 4000 | hard | 41.6 * | 1.3 | 33.3 | 1.25 |
| 3 | lethal, hard, lazy | 4000 | lazy | 14.0 * | 0.8 | 33.3 | 0.42 |
| 4 | easy vs 3 random | 4000 | easy | 26.0 | 1.1 | 25.0 | 1.04 |
| 4 | easy vs 3 random | 4000 | random | 24.7 | 0.4 | 25.0 | 0.99 |
| 4 | easy vs 3 lowFirst | 4000 | easy | 95.0 * | 0.6 | 25.0 | 3.80 |
| 4 | easy vs 3 lowFirst | 4000 | lowFirst | 1.7 * | 0.2 | 25.0 | 0.07 |
| 4 | easy vs 1 lazy + 2 random | 4000 | easy | 13.3 * | 0.9 | 25.0 | 0.53 |
| 4 | easy vs 1 lazy + 2 random | 4000 | lazy | 62.6 * | 1.3 | 25.0 | 2.50 |
| 4 | easy vs 1 lazy + 2 random | 4000 | random | 12.0 * | 0.5 | 25.0 | 0.48 |
| 4 | easy vs 3 biased | 4000 | easy | 26.2 * | 1.2 | 25.0 | 1.05 |
| 4 | easy vs 3 biased | 4000 | biased | 24.6 * | 0.4 | 25.0 | 0.98 |
| 4 | normal vs 3 random | 4000 | normal | 62.8 * | 1.3 | 25.0 | 2.51 |
| 4 | normal vs 3 random | 4000 | random | 12.4 * | 0.4 | 25.0 | 0.50 |
| 4 | normal vs 3 lowFirst | 4000 | normal | 100.0 * | 0.0 | 25.0 | 4.00 |
| 4 | normal vs 3 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 25.0 | 0.00 |
| 4 | normal vs 1 lazy + 2 random | 4000 | normal | 44.9 * | 1.3 | 25.0 | 1.79 |
| 4 | normal vs 1 lazy + 2 random | 4000 | lazy | 41.7 * | 1.3 | 25.0 | 1.67 |
| 4 | normal vs 1 lazy + 2 random | 4000 | random | 6.7 * | 0.4 | 25.0 | 0.27 |
| 4 | normal vs 3 biased | 4000 | normal | 63.4 * | 1.3 | 25.0 | 2.54 |
| 4 | normal vs 3 biased | 4000 | biased | 12.2 * | 0.4 | 25.0 | 0.49 |
| 4 | hard vs 3 random | 4000 | hard | 61.4 * | 1.3 | 25.0 | 2.46 |
| 4 | hard vs 3 random | 4000 | random | 12.9 * | 0.4 | 25.0 | 0.51 |
| 4 | hard vs 3 lowFirst | 4000 | hard | 100.0 * | 0.0 | 25.0 | 4.00 |
| 4 | hard vs 3 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 25.0 | 0.00 |
| 4 | hard vs 1 lazy + 2 random | 4000 | hard | 48.9 * | 1.3 | 25.0 | 1.96 |
| 4 | hard vs 1 lazy + 2 random | 4000 | lazy | 34.6 * | 1.2 | 25.0 | 1.39 |
| 4 | hard vs 1 lazy + 2 random | 4000 | random | 8.2 * | 0.5 | 25.0 | 0.33 |
| 4 | hard vs 3 biased | 4000 | hard | 63.6 * | 1.3 | 25.0 | 2.54 |
| 4 | hard vs 3 biased | 4000 | biased | 12.1 * | 0.4 | 25.0 | 0.49 |
| 4 | lethal vs 3 random | 4000 | lethal | 63.8 * | 1.2 | 25.0 | 2.55 |
| 4 | lethal vs 3 random | 4000 | random | 12.1 * | 0.4 | 25.0 | 0.48 |
| 4 | lethal vs 3 lowFirst | 4000 | lethal | 100.0 * | 0.0 | 25.0 | 4.00 |
| 4 | lethal vs 3 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 25.0 | 0.00 |
| 4 | lethal vs 1 lazy + 2 random | 4000 | lethal | 50.4 * | 1.3 | 25.0 | 2.02 |
| 4 | lethal vs 1 lazy + 2 random | 4000 | lazy | 34.4 * | 1.2 | 25.0 | 1.38 |
| 4 | lethal vs 1 lazy + 2 random | 4000 | random | 7.6 * | 0.4 | 25.0 | 0.30 |
| 4 | lethal vs 3 biased | 4000 | lethal | 67.9 * | 1.2 | 25.0 | 2.72 |
| 4 | lethal vs 3 biased | 4000 | biased | 10.7 * | 0.4 | 25.0 | 0.43 |
| 4 | normal(rndLayout) vs 3 lowFirst | 4000 | normal(rndLayout) | 63.4 * | 1.2 | 25.0 | 2.54 |
| 4 | normal(rndLayout) vs 3 lowFirst | 4000 | lowFirst | 12.2 * | 0.4 | 25.0 | 0.49 |
| 4 | lethal vs 3 hard | 8000 | lethal | 23.2 * | 0.4 | 25.0 | 0.93 |
| 4 | lethal vs 3 hard | 8000 | hard | 25.6 * | 0.1 | 25.0 | 1.02 |
| 4 | lethal, hard, biased, random | 4000 | lethal | 43.5 * | 1.3 | 25.0 | 1.74 |
| 4 | lethal, hard, biased, random | 4000 | hard | 39.3 * | 1.2 | 25.0 | 1.57 |
| 4 | lethal, hard, biased, random | 4000 | biased | 12.9 * | 0.9 | 25.0 | 0.52 |
| 4 | lethal, hard, biased, random | 4000 | random | 4.4 * | 0.5 | 25.0 | 0.17 |
| 4 | lethal, hard, normal, lazy | 4000 | lethal | 29.5 * | 0.9 | 25.0 | 1.18 |
| 4 | lethal, hard, normal, lazy | 4000 | hard | 34.9 * | 1.0 | 25.0 | 1.40 |
| 4 | lethal, hard, normal, lazy | 4000 | normal | 30.2 * | 0.9 | 25.0 | 1.21 |
| 4 | lethal, hard, normal, lazy | 4000 | lazy | 5.3 * | 0.5 | 25.0 | 0.21 |
| 4 | hard, normal, easy, random | 4000 | hard | 41.6 * | 1.2 | 25.0 | 1.66 |
| 4 | hard, normal, easy, random | 4000 | normal | 41.0 * | 1.2 | 25.0 | 1.64 |
| 4 | hard, normal, easy, random | 4000 | easy | 11.7 * | 0.8 | 25.0 | 0.47 |
| 4 | hard, normal, easy, random | 4000 | random | 5.8 * | 0.6 | 25.0 | 0.23 |
| 4 | hard, normal, lazy, random | 4000 | hard | 39.7 * | 1.2 | 25.0 | 1.59 |
| 4 | hard, normal, lazy, random | 4000 | normal | 37.4 * | 1.2 | 25.0 | 1.50 |
| 4 | hard, normal, lazy, random | 4000 | lazy | 19.0 * | 1.0 | 25.0 | 0.76 |
| 4 | hard, normal, lazy, random | 4000 | random | 3.9 * | 0.5 | 25.0 | 0.16 |
| 8 | easy vs 7 random | 4000 | easy | 12.2 | 0.8 | 12.5 | 0.98 |
| 8 | easy vs 7 random | 4000 | random | 12.5 | 0.1 | 12.5 | 1.00 |
| 8 | easy vs 7 lowFirst | 4000 | easy | 99.3 * | 0.2 | 12.5 | 7.94 |
| 8 | easy vs 7 lowFirst | 4000 | lowFirst | 0.1 * | 0.0 | 12.5 | 0.01 |
| 8 | easy vs 1 lazy + 6 random | 4000 | easy | 10.3 * | 0.8 | 12.5 | 0.82 |
| 8 | easy vs 1 lazy + 6 random | 4000 | lazy | 27.0 * | 1.1 | 12.5 | 2.16 |
| 8 | easy vs 1 lazy + 6 random | 4000 | random | 10.5 * | 0.2 | 12.5 | 0.84 |
| 8 | easy vs 7 biased | 4000 | easy | 24.0 * | 1.1 | 12.5 | 1.92 |
| 8 | easy vs 7 biased | 4000 | biased | 10.9 * | 0.2 | 12.5 | 0.87 |
| 8 | normal vs 7 random | 4000 | normal | 28.1 * | 1.2 | 12.5 | 2.25 |
| 8 | normal vs 7 random | 4000 | random | 10.3 * | 0.2 | 12.5 | 0.82 |
| 8 | normal vs 7 lowFirst | 4000 | normal | 100.0 * | 0.0 | 12.5 | 8.00 |
| 8 | normal vs 7 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 12.5 | 0.00 |
| 8 | normal vs 1 lazy + 6 random | 4000 | normal | 24.0 * | 1.1 | 12.5 | 1.92 |
| 8 | normal vs 1 lazy + 6 random | 4000 | lazy | 23.9 * | 1.1 | 12.5 | 1.91 |
| 8 | normal vs 1 lazy + 6 random | 4000 | random | 8.7 * | 0.2 | 12.5 | 0.69 |
| 8 | normal vs 7 biased | 4000 | normal | 41.7 * | 1.3 | 12.5 | 3.34 |
| 8 | normal vs 7 biased | 4000 | biased | 8.3 * | 0.2 | 12.5 | 0.67 |
| 8 | hard vs 7 random | 4000 | hard | 26.6 * | 1.1 | 12.5 | 2.13 |
| 8 | hard vs 7 random | 4000 | random | 10.5 * | 0.2 | 12.5 | 0.84 |
| 8 | hard vs 7 lowFirst | 4000 | hard | 100.0 * | 0.0 | 12.5 | 8.00 |
| 8 | hard vs 7 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 12.5 | 0.00 |
| 8 | hard vs 1 lazy + 6 random | 4000 | hard | 24.9 * | 1.1 | 12.5 | 2.00 |
| 8 | hard vs 1 lazy + 6 random | 4000 | lazy | 19.4 * | 1.0 | 12.5 | 1.55 |
| 8 | hard vs 1 lazy + 6 random | 4000 | random | 9.3 * | 0.2 | 12.5 | 0.74 |
| 8 | hard vs 7 biased | 4000 | hard | 41.8 * | 1.3 | 12.5 | 3.34 |
| 8 | hard vs 7 biased | 4000 | biased | 8.3 * | 0.2 | 12.5 | 0.67 |
| 8 | lethal vs 7 random | 4000 | lethal | 28.0 * | 1.2 | 12.5 | 2.24 |
| 8 | lethal vs 7 random | 4000 | random | 10.3 * | 0.2 | 12.5 | 0.82 |
| 8 | lethal vs 7 lowFirst | 4000 | lethal | 100.0 * | 0.0 | 12.5 | 8.00 |
| 8 | lethal vs 7 lowFirst | 4000 | lowFirst | 0.0 * | 0.0 | 12.5 | 0.00 |
| 8 | lethal vs 1 lazy + 6 random | 4000 | lethal | 25.0 * | 1.1 | 12.5 | 2.00 |
| 8 | lethal vs 1 lazy + 6 random | 4000 | lazy | 19.9 * | 1.0 | 12.5 | 1.59 |
| 8 | lethal vs 1 lazy + 6 random | 4000 | random | 9.2 * | 0.2 | 12.5 | 0.74 |
| 8 | lethal vs 7 biased | 4000 | lethal | 45.6 * | 1.3 | 12.5 | 3.65 |
| 8 | lethal vs 7 biased | 4000 | biased | 7.8 * | 0.2 | 12.5 | 0.62 |
| 8 | normal(rndLayout) vs 7 lowFirst | 4000 | normal(rndLayout) | 27.0 * | 1.1 | 12.5 | 2.16 |
| 8 | normal(rndLayout) vs 7 lowFirst | 4000 | lowFirst | 10.4 * | 0.2 | 12.5 | 0.83 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | 4000 | hard | 17.4 * | 0.6 | 12.5 | 1.39 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | 4000 | normal | 17.5 * | 0.6 | 12.5 | 1.40 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | 4000 | easy | 9.0 * | 0.5 | 12.5 | 0.72 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | 4000 | random | 4.4 * | 0.5 | 12.5 | 0.35 |
| 8 | 2 hard, 2 normal, 2 easy, random, lazy | 4000 | lazy | 7.8 * | 0.7 | 12.5 | 0.63 |
| 8 | lethal, hard, normal, lazy, 4 random | 4000 | lethal | 21.8 * | 1.0 | 12.5 | 1.74 |
| 8 | lethal, hard, normal, lazy, 4 random | 4000 | hard | 22.3 * | 1.0 | 12.5 | 1.79 |
| 8 | lethal, hard, normal, lazy, 4 random | 4000 | normal | 21.1 * | 1.0 | 12.5 | 1.69 |
| 8 | lethal, hard, normal, lazy, 4 random | 4000 | lazy | 11.4 * | 0.8 | 12.5 | 0.91 |
| 8 | lethal, hard, normal, lazy, 4 random | 4000 | random | 5.8 * | 0.3 | 12.5 | 0.47 |
| 8 | hard, normal, lazy, 5 random | 4000 | hard | 22.8 * | 1.0 | 12.5 | 1.82 |
| 8 | hard, normal, lazy, 5 random | 4000 | normal | 23.4 * | 1.1 | 12.5 | 1.87 |
| 8 | hard, normal, lazy, 5 random | 4000 | lazy | 17.0 * | 1.0 | 12.5 | 1.36 |
| 8 | hard, normal, lazy, 5 random | 4000 | random | 7.4 * | 0.2 | 12.5 | 0.59 |


### What it says

(Bullets below are from the phase 1 run; the current table above differs
only within noise for those rows. `lethal` is covered in [Lethal](#lethal).)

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

## Lethal

`lethal` (`bot.lethal.ts`) is the strongest fair caller we could build. It
reads exactly the `BotView` the other levels get. The header comment in the
file explains each part; in short:

- **The race splits in two.** Opponent boards are random arrangements as far
  as anyone can tell, so their finish time does not depend on which number we
  call, while ours does. Lethal estimates when each opponent will finish and
  plays its own board to maximise P(finish first), a co-win counting half.
  `hard` maximises lines right now, which is not the same thing.
- **Endgame, exact.** With 15 or fewer numbers left, a dynamic programme over
  every subset of its unmarked cells (2^15 states) gives the optimal call.
- **Opening, soft-min over the 792 five-line combinations**: each cell scores
  the sum of w^(cells still missing) over the combinations through it
  (w = 0.1).
- **Opponent finish times** come from boards sampled to fit their calls and
  public line counts, then played forward.
- **Label bias**: a per-opponent mixture "low numbers first with weight
  e^(-lambda k)" vs "unbiased", fitted from this game's call log. Lethal leaves
  numbers to opponents who are about to call them anyway.
- **`hard`'s patterned-board danger model** is kept.
- **Board**: `exploit`, except against exactly one other bot, where it plays
  `edge` (`exploit` with two early numbers traded for late ones). See
  `layoutStyleFor`.

Decision time, measured over 150 games per size against `hard` callers:
median 0.3-1.7 ms, p99 under 5 ms, max 11.6 ms (budget 20 ms, plus a sample
cap).

### How strong, and where the ceiling is

An offline oracle (the same dynamic programme over all 2^25 boards, with the
true finish-time curve) wins **54.6% ± 0.6** against `hard` heads-up on random
boards. Fair own-board play cannot do much better: the game is mostly luck.
Lethal reaches about 54% on random boards; with product boards it gets
**57.5% ± 0.6 vs `hard`** (20000 games), the extra coming from the `edge`
board.

| table (from the bench above) | lethal | hard |
|---|---:|---:|
| 2p vs the other (20000 games) | **57.5 ± 0.6** | 42.5 |
| 2p vs 1 biased | 92.4 | 89.8 |
| 2p vs 1 lazy | 66.6 | 64.2 |
| 2p vs 1 random | 97.8 | 97.4 |
| 4p vs 3 biased | 67.9 | 63.6 |
| 8p vs 7 biased | 45.6 | 41.8 |
| 3p lethal, hard, biased | **48.4** | 43.3 |
| 3p lethal, hard, lazy | 44.4 | 41.6 |
| 4p lethal, hard, biased, random | **43.5** | 39.3 |
| 3p lethal vs 2 hard | 31.4 | 34.3 |
| 4p lethal vs 3 hard (8000 games) | 23.2 | 25.6 |
| 4p lethal, hard, normal, lazy | 29.5 | 34.9 (normal 30.2) |
| 8p lethal, hard, normal, lazy, 4 random | 21.8 | 22.3 |

Lethal beats `hard` wherever people sit at the table. **With two or more other
bots it does not**: their `exploit` boards all put 1-16 on their five lines,
so they need the same 16 numbers and co-win together on about call 16. There
is no outcome left for planning to change: a board that shares their numbers
can at best join the co-win, and a board that differs (`edge`, random) needs
calls lethal does not get in time. A test that let lethal sample their boards
from the true layout distribution changed nothing (30.7% vs 31.4% at 3p).
That is a bot-only scenario; in the product a person is always seated. Lethal v2 (below) fixes this by reading the bot badges.

### What did not help

- Full Monte Carlo rollouts per candidate with win/lose outcomes: 44-45% vs
  `hard`. Taking the max of 25 noisy estimates picks noise. Common random
  numbers (swapping labels, since opponents are exchangeable over uncalled
  numbers) helped a little. Decoupled rollouts got 49%, and pruning to the top
  soft-min candidates about 53%, at many times the cost.
- Greedy openings plus the exact endgame: about 3 points worse than soft-min
  openings.
- Soft-min weight w = 0.25-0.4: about 1 point worse than 0.08-0.15.
- `edge` against two or more bots: 19.8% vs 23.2% at 4p. Hence "exactly one".
- A random board for lethal: as good as `edge` against `hard` (58.8%), but
  about 3 points worse against people.

### 6×6 boards

Every level plays a 6×6 room (1 to 36, 14 lines, 6 to win); the geometry
(lines, cell masks, the exploit/edge boards) is built once per size and
cached. Lethal's cell sets are two numbers instead of one 32-bit mask: cells
0-29 in the low word and 30-35 in the high one, which on 5×5 is just the low
word, so 5×5 play is the same move for move (checked against recorded 5×5
picks while refactoring) and as fast (about 0.75 ms an opening call, 3.6 ms
an endgame call, warm). The opening scores the 3003 six-cell combos of 6×6
(792 five-cell ones on 5×5). The endgame works on bit masks over the numbers
still uncalled, so it does not care how big the board is. On 6×6 a call
takes about 1.7 ms in the opening and 8 ms in the endgame. Tests in
`bot.lethal.test.ts` check Lethal takes the immediate win, the fastest
finish and stays legal on both sizes; `bot.strategy.test.ts` plays whole
simulated 6×6 games at each level.

### Teams

In a teams game a bot seat gets what a person in that seat gets: every
player's `team` and `yourTeammates`, its teammates' boards as of the last call
(never an opponent's; a God mode swap since then never shows). Easy and
Normal ignore them. Hard and Lethal play for the team:

- **Hard** scores each number as before, adding its teammates' boards: a
  number that finishes a teammate's board is taken like its own win, and the
  team's lead in lines counts down the weight on opponents
  (`teamScores`, `TEAM_LEAD_DECAY = 0.3`).
- **Lethal** takes a number that finishes any teammate's board, drops its
  teammates from the race (they are no threat), scores the opening over the
  team's boards, and ends its endgame search when any team board finishes.
- **Fair hints** (`server/src/hints`) see the same teammates' boards and play
  for the team the same way. Blind + Teams: the other team's counts are
  `null` to bots and hints alike; teammates' stay visible.

Without teams, or with team labels but no teammates' boards, every level's
picks are unchanged (tested in `server/src/bot/bot.teams.test.ts`).

`npm run bot:teams` (server) plays team-aware bots against the old,
team-blind ones. Turn order alternates teams; the aware team swaps colour
every game. All-bot tables use random boards (with the bots' own tuned
boards every bot needs the same numbers and most games are draws). In the
`1p+…` tables each team has one simulated person (random board, half greedy,
half low-number-first) and its bots on their tuned boards. 800-1500 games a
row; the aware team's share of wins, a draw counting half:

| level | table | size | Blind | aware win % | ±2se | draws |
|---|---|---|---|---:|---:|---:|
| hard | bots 2v2 | 5×5 | no / yes | 74.3 / 73.5 | 2.0 | 20-23% |
| hard | bots 2v2 | 6×6 | no / yes | 80.0 / 81.5 | 1.8 | 14-15% |
| hard | bots 3v3 | 5×5 | no / yes | 80.6 / 79.9 | 1.7 | 19-20% |
| hard | bots 3v3 | 6×6 | no / yes | 85.8 / 86.8 | 1.5 | 14% |
| hard | 1p+1b | 5×5 | no / yes | 57.4 / 56.1 | 2.0 | 40% |
| hard | 1p+1b | 6×6 | no / yes | 57.2 / 56.5 | 2.1 | 32-35% |
| hard | 1p+2b | 5×5 | no / yes | 57.5 / 55.1 | 1.8 | 49-50% |
| hard | 1p+2b | 6×6 | no / yes | 58.1 / 60.9 | 1.9 | 42-46% |
| lethal | bots 2v2 | 5×5 | no / yes | 80.1 / 81.6 | 1.7 | 19% |
| lethal | bots 2v2 | 6×6 | no / yes | 88.7 / 88.6 | 1.4 | 9-10% |
| lethal | bots 3v3 | 5×5 | no / yes | 86.1 / 85.8 | 2.0 | 17% |
| lethal | bots 3v3 | 6×6 | no / yes | 93.1 / 92.7 | 1.6 | 8% |
| lethal | 1p+1b | 5×5 | no / yes | 60.2 / 60.7 | 2.9 | 29-30% |
| lethal | 1p+1b | 6×6 | no / yes | 61.9 / 61.4 | 3.0 | 22-24% |
| lethal | 1p+2b | 5×5 | no / yes | 59.3 / 60.9 | 2.1 | 59-64% |
| lethal | 1p+2b | 6×6 | no / yes | 59.2 / 59.7 | 2.2 | 59-60% |

Blind costs the aware team nothing measurable: what it uses is its
teammates' boards, which Blind leaves visible.

### Lethal v2: reading the bot badges

The table above ends in "with two or more other bots it does not". The
study (`docs/research/bot-and-suggestions-study.md`, sections 2 and 5)
found why: lethal sampled every opponent's board as a random arrangement,
but a bot's board is not random. Every bot puts 1..k (16 of 25, 24 of 36)
on a smallest line set, and every client shows which seats are bots and at
what level. Both are public. Lethal v2 uses them, and still never sees a
board (`bot.lethal.ts`, header point 7):

- **`BotView.players[].bot`** carries the public badge. The agent passes its
  party snapshot through as before, which already holds it. The sims
  (`bot.sim.ts`, `bot.study.ts`) and fair hints (`hintViewOf`) now pass it
  too.
- **Opponent worlds.** Per sample, each rival gets one board: a person's
  board as before (random, or typed-in-order with hard's posterior); a
  bot's board as a random minimal line set holding 1..k, with each number
  it has seen called on a cell of its class. For an 'edge' board, the 2
  traded numbers are drawn as well; lethal faces one other bot only, so
  `layoutStyleFor` says which. A greedy bot's own calls go on its best cell
  of the class. Then every seat plays on by its model in one joint world:
  bots greedy, easy uniform, people by their label fit, and us greedily on
  our own board.
- **Immediate threat.** The worlds count how often each number would finish
  a rival bot's board now, and the endgame avoids those numbers.
- **Per-candidate finish curves (2+ rival bots only).** Lethal's core
  assumption, that rivals finish when they finish whatever we call, fails
  once several bots need the same 1..k. Each candidate number gets its own
  curve: the world is replayed with that number called first. Each also
  gets its own endgame run, over only the states that hold it. Above 11
  candidates, only the 5 most promising (by a curve-mass proxy) get the
  full run. One-on-one this lost 10 points against hard, so it is off
  there.
- **6x6 opening.** On 6x6 the race is mostly settled before the endgame,
  so the opening's soft-min score is multiplied by (finish mass with this
  number called / finish mass)^8 when 2+ rival bots sit at the table. The
  power was tuned on 6x6 over 2, 4, 8, 12, 16 and 30; 8 was best (+18.5 at
  4p vs 3 hard over 4). On 5x5 the same factor was neutral to negative, so
  it is off there.
- **Not done:** L5, reading call choices. On top of a board-style prior it
  was worth about 0 to +5 in the study, and it was not free here.

`LethalOptions.badges: false` turns all of it off (the ablation below).

**Before and after**, `npm run bot:study -- exp=badges` (1000 paired deals
per table; classic = lethal before this change, run from a local copy).
Seat 0 share, ± 95% CI, Δ paired:

| table | before | after | Δ | Δ without badges |
|---|---:|---:|---:|---:|
| 5x5 2p vs hard | 59.0 ± 2.6 | 58.0 ± 2.6 | -1.1 ± 1.4 | -0.5 ± 1.1 |
| 5x5 2p vs lethal | 52.3 ± 2.6 | 52.9 ± 2.7 | +0.5 ± 1.3 | -0.2 ± 1.0 |
| 5x5 4p vs 3 normal | 23.0 ± 1.1 | 37.0 ± 2.1 | **+14.0 ± 2.1** | -0.1 ± 0.2 |
| 5x5 4p vs 3 hard | 24.0 ± 1.2 | 36.5 ± 2.1 | **+12.5 ± 2.2** | -0.1 ± 0.3 |
| 5x5 4p vs 3 lethal | 27.1 ± 2.2 | 24.7 ± 2.1 | -2.4 ± 2.8 | +0.3 ± 1.2 |
| 5x5 8p vs 7 normal | 11.3 ± 0.6 | 18.1 ± 1.6 | **+6.8 ± 1.5** | +0.0 ± 0.0 |
| 5x5 8p vs 7 hard | 10.9 ± 0.7 | 15.0 ± 1.3 | **+4.0 ± 1.2** | -0.0 ± 0.1 |
| 5x5 4p vs lethal, hard, biased | 26.9 ± 1.8 | 32.3 ± 2.1 | **+5.4 ± 2.4** | +0.5 ± 0.7 |
| 5x5 8p mixed (lethal, 2 hard, normal, 3 people) | 17.4 ± 1.7 | 18.3 ± 1.7 | +0.8 ± 1.5 | +0.5 ± 0.7 |
| 6x6 2p vs hard | 53.7 ± 2.7 | 54.0 ± 2.7 | +0.3 ± 1.2 | +0.8 ± 0.9 |
| 6x6 2p vs lethal | 49.4 ± 2.7 | 49.6 ± 2.8 | +0.2 ± 1.1 | -0.4 ± 0.9 |
| 6x6 4p vs 3 normal | 23.5 ± 0.8 | 45.0 ± 2.5 | **+21.5 ± 2.5** | +0.1 ± 0.1 |
| 6x6 4p vs 3 hard | 24.7 ± 1.0 | 45.6 ± 2.5 | **+20.9 ± 2.7** | -0.1 ± 0.3 |
| 6x6 4p vs 3 lethal | 28.9 ± 2.4 | 26.6 ± 2.3 | -2.3 ± 3.3 | +1.6 ± 3.3 |
| 6x6 8p vs 7 normal | 12.2 ± 0.5 | 24.9 ± 2.0 | **+12.7 ± 2.1** | +0.0 ± 0.0 |
| 6x6 8p vs 7 hard | 11.9 ± 0.4 | 26.6 ± 2.1 | **+14.7 ± 2.1** | +0.1 ± 0.2 |
| 6x6 4p vs lethal, hard, biased | 28.0 ± 2.1 | 34.9 ± 2.5 | **+6.9 ± 3.2** | -1.0 ± 2.4 |

The other 28 tables of the run (2p/4p/8p on both sizes vs easy, biased,
random and lazy people, and 2p vs normal) all move by less than their CI
(largest: +2.9 ± 2.9 at 6x6 4p vs 3 easy). The rival lethal bots in these
tables run the new code too. At "4p vs 3 lethal" all four seats are then
alike, so about 25% is the fair share, not a loss. The gain is all badges:
without them the new code plays like the old one.

**Teams** (`npm run bot:teams -- levels=lethal compare=badges`): team-aware
lethal bots on both teams, one team reading the badges. Bots-only tables
use random boards, so the badges are not read there. Badge team's share, a
draw counting half, 1000 games a row (3000 for 1p+1b 6x6):

| table | 5x5 | 6x6 |
|---|---:|---:|
| 1p+1b | 53.9 ± 2.7 | 49.0 ± 1.6 |
| 1p+2b | **59.2 ± 2.4** | **59.0 ± 2.6** |

**Ceiling** (`exp=ceiling variants=0,1`, 600 games): the gap to the fair
reference player `ref` is gone at the multi-bot tables. Before, ref led by
+15.3 at 4p vs 3 hard, +12.0 at 4p mixed, +21.5 at 4p vs 3 lethal and +7.5
at 8p mixed. Now: -0.9 ± 3.8, -1.0 ± 4.0, -4.4 ± 3.8 and +3.4 ± 3.2. At the
2p and people tables nothing moved; ref is 1 to 4 points behind there, as
before. The one gap left is 4p vs 3 lazy (ref +23.7 ± 3.1). ref is told
which seats are lazy, and lethal must infer it from calls with hard's
pattern posterior, which does not catch them. That is a follow-up.

**Layout one-on-one (L2)**, `exp=layout1v1`, 3000 paired games. Lethal's
board against one other bot is 'edge' (auto), compared with the other
layouts:

| table | edge (auto) | Δ exploit | Δ random | Δ anti |
|---|---:|---:|---:|---:|
| 5x5 2p vs hard | 57.3 ± 1.5 | -5.9 ± 1.8 | +0.9 ± 2.2 | +3.5 ± 2.2 |
| 5x5 2p vs lethal | 49.8 ± 1.5 | -5.6 ± 2.0 | +2.9 ± 2.2 | +1.4 ± 2.2 |
| 6x6 2p vs hard | 55.7 ± 1.5 | -7.7 ± 1.7 | +1.1 ± 2.3 | +2.5 ± 2.2 |
| 6x6 2p vs lethal | 50.2 ± 1.6 | -7.9 ± 2.1 | +0.3 ± 2.3 | +0.8 ± 2.3 |

The study's +5 to +7 on 6x6 was measured before the badges, when the rival
bot did not know lethal's board style. With both seats reading badges, the
best alternative ('anti') is +2.5 ± 2.2 on 6x6 vs hard, which is borderline,
and nothing vs lethal. So 'edge' stays. 'anti' at 5x5 vs hard (+3.5 ± 2.2)
was then measured against people (next table) and gains nothing there.

**Rooms with people** (`exp=people`, December 2026). In the app a room always
has a person in it, and that person starts from a random board. So these
tables seat "people" who call the way normal does on a random board, or
biased callers, next to the bots. 5x5 unless it says 6x6, 2000 paired games
(4000 for 2p and 6x6), lethal's share and the change with another board:

| table | fair | lethal (auto) | Δ exploit | Δ edge | Δ random | Δ anti |
|---|---:|---:|---:|---:|---:|---:|
| 2p vs person | 50.0 | 54.4 ± 1.4 | same | -0.3 ± 1.8 | +0.3 ± 2.0 | +0.3 ± 2.0 |
| 2p vs sharp person (calls like hard) | 50.0 | 55.5 ± 1.4 | same | -1.6 ± 1.8 | +0.0 ± 2.0 | -0.8 ± 2.0 |
| 2p vs biased | 50.0 | 92.2 ± 0.7 | same | -1.3 ± 0.9 | -4.8 ± 1.1 | -4.0 ± 1.1 |
| 6x6 2p vs person | 50.0 | 55.0 ± 1.4 | same | +0.3 ± 1.9 | -0.6 ± 2.0 | +1.0 ± 2.0 |
| 6x6 2p vs sharp person | 50.0 | 55.2 ± 1.4 | same | -1.7 ± 1.9 | -1.6 ± 2.0 | -0.1 ± 2.0 |
| 6x6 4p vs 3 people | 25.0 | 26.4 ± 1.2 | same | +0.9 ± 1.6 | -0.3 ± 1.7 | -0.3 ± 1.7 |
| 4p vs 3 people | 25.0 | 26.5 ± 1.6 | same | +1.5 ± 2.1 | +0.4 ± 2.2 | +0.4 ± 2.3 |
| 4p vs 3 biased | 25.0 | 69.0 ± 1.7 | same | -7.9 ± 2.2 | -18.1 ± 2.4 | -22.9 ± 2.4 |
| 3p: person + hard | 33.3 | 38.7 ± 1.8 | +1.0 ± 2.3 | same | +0.0 ± 2.5 | +0.2 ± 2.5 |
| 3p: person + lethal | 33.3 | 35.7 ± 1.7 | +0.6 ± 2.3 | same | +0.9 ± 2.4 | +0.4 ± 2.5 |
| 3p: biased + hard | 33.3 | 51.3 ± 1.8 | -3.9 ± 2.2 | same | -3.0 ± 2.5 | -4.2 ± 2.5 |
| 4p: person + 2 hard | 25.0 | 33.4 ± 1.6 | same | -5.6 ± 2.2 | -6.9 ± 2.3 | -7.7 ± 2.3 |
| 4p: 2 people + hard | 25.0 | 26.5 ± 1.6 | +1.8 ± 2.1 | same | +2.3 ± 2.3 | +1.4 ± 2.3 |

No board beats the one lethal picks now by more than the noise. The same
tables against the fair reference player and an all-seeing one that reads
every board (1200 paired games):

| table | lethal | ref (fair) | all-seeing |
|---|---:|---:|---:|
| 2p vs person | 53.8 ± 2.5 | 51.0 ± 2.6 | 98.5 ± 0.5 |
| 2p vs sharp person (calls like hard) | 55.6 ± 2.5 | 52.1 ± 2.5 | 98.0 ± 0.6 |
| 2p vs biased | 92.0 ± 1.4 | 89.5 ± 1.5 | 99.5 ± 0.3 |
| 4p vs 3 people | 26.5 ± 2.1 | 22.5 ± 1.9 | 93.7 ± 1.1 |
| 4p vs 3 biased | 69.1 ± 2.2 | 66.0 ± 2.3 | 88.0 ± 1.6 |
| 3p: person + hard | 38.6 ± 2.3 | 39.3 ± 2.4 | 96.3 ± 0.8 |
| 3p: biased + hard | 50.6 ± 2.3 | 47.7 ± 2.3 | 89.5 ± 1.3 |
| 4p: person + 2 hard | 32.2 ± 2.1 | 31.6 ± 2.1 | 87.7 ± 1.5 |
| 4p: 2 people + hard | 25.6 ± 2.1 | 26.4 ± 2.1 | 89.6 ± 1.4 |

So lethal is at the fair ceiling: ref is never ahead by more than the noise.
Against people who play well from a random board, the game is close to even
for any player who cannot see the boards. What is left is hidden
information, not search or layout. The "3 lazy" gap above needs people who
type 1 to 25 in order, and the app deals everyone a random board, so it is
not worth chasing either.

**Cost.** Same sample count as before; the per-candidate work only runs
with 2+ rival bots. Single thread on an idle machine, over the 9 bot-heavy
tables (2p/4p/8p vs hard on both sizes plus the 3 mixed tables, 60 games
each), per decision: p50 3.5 / p95 11.9 / p99 17.8 / max 25.0 ms, against
3.3 / 9.1 / 13.1 / 21.7 without badges. A phone at about 4x slower comes to
roughly p95 48 ms, p99 71 ms and max 100 ms, well under the fast pace's
320 ms minimum wait. The 20 ms wall-clock budget still caps the sampling on
a slow device.


### Patterns

A pattern room (Four corners, X, Plus, Frame) is won by marking
every cell of the shape. The bots see it in the public settings, and every
geometry (bot.strategy's `geometry(size, pattern)`, Lethal's line sets, the
fair hint, God mode's search) treats each pattern cell as a one-cell "line"
that needs all of them, so line counts become pattern cells marked.

- **Boards.** 'exploit' puts the lowest numbers on the pattern's cells. In a
  pattern room it also trades one of them for a late number
  (`PATTERN_EXPLOIT_SWAPS = 1`): without it every bot holds the very same
  numbers on the shape and every all-bot game was a co-win (Lethal + 2 Hard:
  exactly 33.3% each over 2000 games in every pattern). 'edge' trades two as
  before. Lethal's model of other bots' boards applies the same swaps.
- **Lethal** opens with sampled worlds in pattern games (a pattern can be won
  within a few calls) and holds rival bots back with `PATTERN_DELAY_POW = 8`.
  4, 8 and 12 measured the same within noise (1000 games, 5x5 corners, X and
  Frame, 1v1 and L+2H: every row within ±1.5 points), so 8 stays.

`npm run bot:patterns -- games=2000` (server; 4 worker threads, Lethal capped
at 120 samples so the numbers don't depend on load). Win share per seat, ±
is the 95% CI; a co-win counts its share. 1v1 is Lethal vs Hard; L+H+2p adds
two label-biased people; L+2H is Lethal vs two Hards.

| table | size | pattern | Lethal % | Hard % | fair % | calls |
|---|---|---|---:|---:|---:|---:|
| 1v1 | 5 | classic | 54.8 ± 1.8 | 45.2 ± 1.8 | 50 | 17.6 |
| 1v1 | 5 | corners | 77.7 ± 1.5 | 22.3 ± 1.5 | 50 | 5.5 |
| 1v1 | 5 | x | 73.0 ± 1.5 | 27.0 ± 1.5 | 50 | 10.7 |
| 1v1 | 5 | plus | 73.2 ± 1.5 | 26.9 ± 1.5 | 50 | 10.7 |
| 1v1 | 5 | frame | 69.4 ± 1.5 | 30.6 ± 1.5 | 50 | 17.9 |
| 1v1 | 6 | classic | 55.3 ± 1.9 | 44.7 ± 1.9 | 50 | 26.2 |
| 1v1 | 6 | corners | 78.2 ± 1.5 | 21.8 ± 1.5 | 50 | 5.5 |
| 1v1 | 6 | x | 70.5 ± 1.5 | 29.5 ± 1.5 | 50 | 13.9 |
| 1v1 | 6 | plus | 68.5 ± 1.5 | 31.5 ± 1.5 | 50 | 22.0 |
| 1v1 | 6 | frame | 68.5 ± 1.5 | 31.5 ± 1.5 | 50 | 22.1 |
| L+H+2p | 5 | classic | 43.6 ± 1.8 | 38.5 ± 1.7 | 25 | 18.8 |
| L+H+2p | 5 | corners | 54.9 ± 1.9 | 35.6 ± 1.8 | 25 | 7.3 |
| L+H+2p | 5 | x | 67.0 ± 1.6 | 30.1 ± 1.5 | 25 | 13.6 |
| L+H+2p | 5 | plus | 69.5 ± 1.6 | 27.8 ± 1.5 | 25 | 13.4 |
| L+H+2p | 5 | frame | 60.0 ± 1.5 | 31.1 ± 1.4 | 25 | 20.4 |
| L+H+2p | 6 | classic | 46.9 ± 1.8 | 41.3 ± 1.8 | 25 | 28.1 |
| L+H+2p | 6 | corners | 61.0 ± 1.9 | 33.4 ± 1.8 | 25 | 7.6 |
| L+H+2p | 6 | x | 71.2 ± 1.5 | 28.4 ± 1.5 | 25 | 17.4 |
| L+H+2p | 6 | plus | 66.3 ± 1.3 | 32.9 ± 1.3 | 25 | 26.1 |
| L+H+2p | 6 | frame | 66.1 ± 1.4 | 33.0 ± 1.4 | 25 | 26.0 |
| L+2H | 5 | classic | 46.8 ± 1.6 | 26.6 ± 0.8 | 33.3 | 17.1 |
| L+2H | 5 | corners | 53.8 ± 1.7 | 23.1 ± 0.9 | 33.3 | 5.3 |
| L+2H | 5 | x | 48.9 ± 1.6 | 25.5 ± 0.8 | 33.3 | 10.6 |
| L+2H | 5 | plus | 50.6 ± 1.6 | 24.7 ± 0.8 | 33.3 | 10.6 |
| L+2H | 5 | frame | 44.4 ± 1.4 | 27.8 ± 0.7 | 33.3 | 17.9 |
| L+2H | 6 | classic | 51.8 ± 1.9 | 24.1 ± 0.9 | 33.3 | 26.9 |
| L+2H | 6 | corners | 53.2 ± 1.8 | 23.4 ± 0.9 | 33.3 | 5.3 |
| L+2H | 6 | x | 49.7 ± 1.6 | 25.2 ± 0.8 | 33.3 | 13.7 |
| L+2H | 6 | plus | 45.7 ± 1.4 | 27.1 ± 0.7 | 33.3 | 21.9 |
| L+2H | 6 | frame | 46.0 ± 1.4 | 27.0 ± 0.7 | 33.3 | 21.9 |

There is no Full house pattern: every board holds the same numbers, so the last
call completes them all and every game would be a co-win for everyone.
Lethal's edge grows in patterns: a short race rewards knowing which numbers
the other bot needs.

**God mode lift per pattern.** `npm run god:bench -- games=300 modes=none,v2,swapmax
tables=0,1,2,5 rollouts=2000 pattern=...` (same deals in every mode). The
holder's win %: `none` is a label-biased person, `v2` the search's next-call
tips (no swaps), `swapmax` the swap planner within the rate limit.

| size | pattern | vs Lethal none / v2 / swapmax | vs Hard none / v2 / swapmax | vs biased person none / v2 / swapmax |
|---|---|---|---|---|
| 5 | classic | 11.7 / 100 / 100 | 12.0 / 100 / 100 | 60.3 / 100 / 100 |
| 5 | corners | 9.3 / 77.0 / 100 | 5.7 / 78.7 / 100 | 51.7 / 98.0 / 100 |
| 5 | x | 3.0 / 100 / 100 | 3.3 / 100 / 100 | 51.0 / 100 / 100 |
| 5 | plus | 2.7 / 99.3 / 100 | 4.3 / 98.7 / 100 | 54.0 / 99.7 / 100 |
| 5 | frame | 4.7 / 100 / 100 | 7.7 / 100 / 100 | 55.7 / 100 / 100 |
| 6 | classic | 5.0 / 100 / 100 | 7.7 / 100 / 100 | 54.7 / 100 / 100 |
| 6 | corners | 5.7 / 69.0 / 100 | 7.0 / 66.3 / 100 | 53.7 / 97.0 / 100 |
| 6 | x | 1.0 / 100 / 100 | 2.0 / 99.7 / 100 | 53.0 / 100 / 100 |
| 6 | plus | 0.7 / 100 / 100 | 2.3 / 100 / 100 | 54.3 / 100 / 100 |
| 6 | frame | 0.0 / 100 / 100 | 0.3 / 100 / 100 | 52.3 / 100 / 100 |

4 players (vs Lethal, Hard and a biased person, fair 25%), 5x5, none / v2 /
swapmax: classic 12.0 / 82.0 / 100, corners 3.0 / 30.7 / 100, X 1.7 / 42.3 /
100, Plus 2.3 / 42.3 / 100, Frame 5.3 / 86.3 / 100. Four corners is the one
shape where calls alone can't carry the holder (four cells, often won in four
or five calls, before the holder's second turn); the swap planner still wins
every game.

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

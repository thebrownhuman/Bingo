# Seasons

A season is one calendar month in IST (Asia/Kolkata, fixed UTC+05:30, no DST). A season key is `YYYY-MM`.
Code: `server/src/seasons/` (time, store, service, badges), routes in `server/src/leaderboard/leaderboard.routes.ts`,
client in `client/src/app/pages/leaderboard/`.

## What counts

- Finished online games recorded in a player's history with **at least 2 human seats** (`seats`, or opponents + 1 on
  older records), played inside the month `[start, end)` by the game's end time (`playedAt`).
- Bot practice games are kept apart from the history and never count; offline games never reach the server; guests have
  no account. This is the same rule the all-time leaderboard uses.
- Source: the per-player records in the players folder. Their format is unchanged. Each player keeps their last 200
  games; for a month older than that, the 31-day `recent` list fills in what it can (seat count assumed to be 2).
  A season older than both windows, on a server that was down for months, can't be rebuilt in full.

## Ranking

- Ranked: players with **3 or more games** (`SEASON_MIN_GAMES`). Order: wins, then win rate (exact fractions), then
  games, then name. Full ties share a rank.
- Fewer than 3 games: listed below the ranked players with no rank.
- Podium (badges): rank 1 to 3 **and** at least one win. Ties share a place.

## Freezing and badges

- A sweep runs at start and again a minute after each month ends (`FREEZE_GRACE_MS`, so a game that ends right at
  midnight is in). It freezes every finished season that is not yet archived, from the month of the first recorded game,
  so a server that was down at midnight catches up on the next start.
- An archive holds the top 100 rows and the podium. It is written once and never rewritten.
- Badges: `season-YYYY-MM-N` (N = place) in the player's existing `badges` map, earned at the season's end. The archive
  is saved first, then the badges; a crash in between is repaired at the next start, and a held badge is never given
  twice.

## Storage

`seasons.json` in the data directory (override: `BINGO_SEASONS_FILE`): written to a temp file then renamed, saves
coalesced, an unreadable file moved aside to `seasons.json.corrupt-<time>` and started afresh (archives are rebuilt
from the records on the next sweep where they still can be).

## API

Signed-in accounts only (guests get 403), like the other leaderboard routes. Responses are `no-store`.

- `GET /api/leaderboard/seasons`: `{ current, minGames, seasons: [{ key, label }] }`: past seasons that had games, newest first.
- `GET /api/leaderboard/seasons/:key`: `{ key, label, current, minGames, generatedAt, rows, me }`. `rank` 0 means not
  ranked yet. 400 for a malformed or future key, 404 for a month before the first recorded game.

## Tests

Server: `server/src/seasons/*.test.ts` (IST month edges, rollover, idempotence, back-fill, badge once, bot-only and
offline excluded, key validation). Client: leaderboard component and `season-label` specs. e2e: `e2e/tests/seasons.spec.ts`
(the e2e server's control port seeds games into a past month and freezes it: `POST /seasons/seed`).

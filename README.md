# Bingo Party

Real-time multiplayer Bingo for a room full of phones — played on the LAN or over the
internet at `https://<your-domain>/bingo/`. Angular 21 client (`client/`),
Node/Express/Socket.IO server (`server/`), one JSON file per user in a Docker volume.
The game core (engine, rooms, snapshots, practice bots) lives in `shared/`, so the
browser can run it too (offline play; see `docs/offline-play.md`). It has no package
of its own: the server and the client compile it, the server's vitest runs its tests,
and `npx tsc -p shared` checks it imports nothing from Node or the DOM. Both Docker
images build from the repo root so they can see it.
See `.planning/specs/` for the design. `stitch_bingo_party_mobile_app/` holds the Stitch
design export the visual language was pulled from.

## How it plays

- **Anyone can host** (Among Us style): any signed-in player creates a room and shares
  its room code; others join with the code. If the host leaves, hosting migrates to
  another player in the room. Admin accounts manage users; hosting needs no admin role.
- **2–8 players** per room. Everyone arranges a 5×5 board of 1–25 and readies up, then
  the host starts. Players take turns calling a number; a turn left idle for 30 s is
  auto-called. First to complete 5 lines (rows, columns, diagonals) wins, and if one call
  completes 5 lines for several players they all win together.
- **6×6 board:** in setup the host can pick a 6×6 board in Room settings instead. Then
  every board holds 1–36, there are 14 lines (6 rows, 6 columns, 2 diagonals) and **6 lines
  win**; the letters read B-I-N-G-O-!. Everyone in the room plays the same size. Changing
  the size clears every board and un-readies everyone (bots arrange again by themselves).
  5×5 stays the default, and a room that never changes it stores and sends exactly what it
  did before. The daily challenge is always 5×5. A 6×6 game counts like any other for
  games, wins, streaks, head-to-head and the leaderboard. Each size keeps its own fastest
  win (the profile shows both) and its own Speedster and Perfect card thresholds, set to
  the same rarity: 17 and 16 calls on 5×5, 26 and 24 (the fewest possible) on 6×6.
- **Speed mode:** in setup the host can switch **Speed** on in Room settings. Every turn is
  then 10 s and bots play at their fast pace; both pickers are locked (with the reason shown)
  while Speed is on, and switching it off brings back the turn limit and bot speed the host
  had picked, since those are never overwritten. A player who lets the 10 s run out has a
  number called for them (after the usual short grace on the server's clock); away players are
  still auto-called after the shorter away delay, and bots always call well inside the turn
  (fast bots think for at most a second, even Lethal on 6×6). The game room and the TV view
  show the countdown with the last 3 seconds standing out (red and pulsing, still only when
  animations are on), and a Speed badge sits in the room header and on the lobby's room card.
  It works with 5×5 and 6×6, teams, series, hints, God mode, offline bots and the hotspot
  game; the daily challenge never has it. A room that never switches it on stores and sends
  exactly what it did before, and rooms saved before it load with Speed off. Games count like
  any other for stats; the game record carries `speed: true` only for Speed games.
- **Blind mode:** in setup the host can turn Blind on in Room settings. While the game runs
  you see your own line count but not anyone else's: other players show **?** instead of a
  count, and nothing that would give a count away is shown or sent (rival "one line away"
  toasts, edge effects, the TV's BINGO letters). The server enforces it: each socket's
  `state` carries only its own seat's `linesCompleted` and every other count is `null`, and
  bots, fair hints and the TV get the same filtered view. Called numbers stay public. In
  Teams, teammates still see each other's boards and counts; only the other team's are
  hidden. When the game ends everything is revealed (results, How it ended, coach). It works
  on 5×5 and 6×6, with Teams, in a series, against offline bots and in the hotspot game, but
  not in the daily challenge. God mode is unchanged. A Blind game counts like any other in
  stats; its record carries `blind: true`, and recent games on the profile mark it.
- **Patterns:** in setup the host picks the winning shape in Room settings: **Classic**
  (5 lines, 6 on 6×6, as before), **Four corners**, **X** (both diagonals), **Plus** (the
  middle row and column; on 6×6 the two middle rows and columns) or **Frame** (the outer
  ring). A new pattern keeps every board but asks everyone to ready up again. Each choice shows a small preview grid. A pattern game is
  won by the first player to mark every cell of the shape (same call, co-winners; in Teams,
  any teammate completing it wins for the team). The shape is outlined faintly on every
  board, the progress reads "3 of 4 cells" (BINGO letters and pips light in step), and the
  room notice ("Ava set the pattern to Four corners."), the result screen, the TV view,
  How it ended and recent games on the profile name it. Blind hides the cell counts the same
  way it hides lines. Bots (every level, Lethal included) lay their early numbers on the
  shape and play for it; fair hints and God mode (search and swap planner) aim at it too.
  It works on 5×5 and 6×6, with Speed, Blind, Teams, series, offline bots and the hotspot
  game, but not in the daily challenge. Only a non-Classic choice is stored
  (`settings.pattern`); rooms saved before it load as Classic. The record carries
  `pattern`, and pattern games don't count toward fastest win, Speedster, Perfect card or
  comebacks (they're a different race). `npm run bot:patterns` (server) measures Lethal
  against Hard in every pattern; `npm run god:bench -- pattern=corners` the God mode lift.
- **Host controls:** the host can kick a player (mid-game that counts as the player
  quitting) and can **End game** at any time: everyone goes back to setup with no winner
  and nothing written to anyone's game history, and the room stays open.
  - **Make host** hands the host role to another account player who is still in the
    game and connected (never a guest, a bot, someone who quit or was kicked, or an away
    player). It works in setup, mid-game and on the results screen; the new host gets
    every host power at once, the old host stays as a player, and the room is told
    ("Ben made Maya the host.").
  - **Close party** ends any game in progress with no winner (nothing saved to stats,
    history or the leaderboard) and removes the room for everyone: account players land
    in the lobby told who closed it, guests see a closed screen and their passes end, and
    the code answers "This party was closed." (and is not reused) for 2 hours, or until
    the server restarts; after that it is just an unknown room code. A player who was
    offline when it closed gets the same notice when they reconnect.
  - Both live in the room menu's Host section (Make host is also a crown button on each
    eligible player in the players list). Host actions share a per-account rate limit.
- **Dropped connections:** a player who loses connection has a 30 s grace to come back.
  In setup a lapsed grace removes them from the room. Mid-game they're marked **away**
  instead: they keep their board and their turn, their turns are auto-called after about
  1.5 s, they can still win, and coming back clears it. An away host hands the host role
  to someone still connected. Only quitting or being kicked can leave one player to win
  by default. If nobody is connected for 5 minutes the game is closed with no history.
- **Accounts** are created by an admin in the admin panel (there is no public sign-up).
- **Guests** can play without an account, in one room whose code they have: through
  its invite link or QR, or **Play as guest** on the login page (see
  [Guest join](#guest-join)). They can't host or create rooms, and nothing they play is
  saved.
- **Remember me** on the login page asks the server for a **30-day session token**
  instead of the default 12-hour one. No password is ever stored on the device; older
  builds that saved the password in `localStorage` have it wiped on startup.

## Scan to join

In setup, the room's invite (header, invite card, room menu **Show QR code**) opens a
dialog with a large QR of the join link (`/bingo/join/<CODE>`) and the room code under it.
The QR is dark on white in both themes, error correction M, with a 4-module quiet zone.

Because the QR is just the join link, any phone camera can scan it. Inside the app,
**Scan to join** (in the lobby next to the room-code box, and on the login page) opens the
back camera. It decodes frames with the browser's `BarcodeDetector` where it reads QR
codes, and otherwise with `jsqr`. Both the dialog and `jsqr` are lazy chunks, so neither
is in the initial bundle. Only this app's own join links (same origin, `<base>join/<CODE>`)
or a bare 4-character code are accepted. Anything else shows "That's not a Bingo room code"
and scanning carries on. A good scan stops the camera and goes to `/join/<CODE>`, where the
usual join, guest and sign-in flow takes over.

The camera needs a secure context. On plain http over a LAN address, browsers hide
`navigator.mediaDevices`, so the dialog says so and offers typing the code instead. It does
the same for a blocked permission, no camera, a camera busy in another app, or a decoder
that fails to load. No `Permissions-Policy` header is sent. If one is ever added, it must
allow `camera=(self)`.

## Guest join

Someone without an account opens the invite link (`/bingo/join/<CODE>`) or scans its QR.
Signed out, that page offers **Sign in with an account** or **Join as a guest** with just a
display name.

A stranger who only has the room code (a friend read it out) can also start from the
login page: **Play as guest**, under the sign-in form, opens a small room-code step.
It takes the 4 characters in the room-code alphabet (no O, 0, I or 1), upper-cases them
as typed, turns a pasted invite link into its code and flags bad characters at once,
then hands over to the same `/join/<CODE>` screen for the name. The code is checked by
the server only there, with the name, so a wrong code shows "Room not found or not
joinable." on that screen, with **Use a different room code** to go back to the code
step. Guest names follow the account display-name rules (2–20 characters: letters,
numbers, spaces, `_ - . '`), and can't repeat a name already in the room (any case) or
look like a bot's ("Bot 3"). An account that joins under a seated guest's name keeps it:
the guest shows as "Name (guest)" from then on and gets a note saying why. A second
account with a taken name shows as "Name (2)", and a bot is renamed to the next free
"Bot N".

A guest takes a normal seat: it counts toward the 2–8 cap and follows every rule
(ready, turns, away and auto-calls, kick, co-winners). The player list tags it
**Guest**. Guests never get history or stats: their games are not written anywhere, and
accounts' history still records the game. A guest has no lobby and no account menu:
leaving, quitting, being removed or the room closing ends the guest pass and shows the
room's join screen again, with the reason.

**Hosting.** The host is always an account. Host migration (leave, quit, away) skips
guests. If the last account leaves or quits **in setup**, the room closes and its guests
see "Room X closed". If it happens **mid-game** (or on the results screen while a guest
is still there), the room carries on with no host: turns and auto-calls need none, so the
guests play to the end. Nobody can end the game, remove players or start a next round;
everyone is told so, and the results screen says to leave when done. The room closes when
the last guest leaves (or by the usual timers), and at once if only bots are left
playing. A host who is away mid-game while only guests are connected keeps the host role
(End game and kicks wait until an account is back).

**The guest pass** (`POST /api/guest/join` `{ roomCode, displayName, deviceId }`):

- Minted only for a room that exists, is in setup and has a free seat. The answer is the
  same "Room not found or not joinable." in every one of those cases.
- A JWT with its own signing key (derived from `JWT_SECRET`, so an account token can't
  pass as a guest pass or the other way round), audience `bingo-guest`, role guest,
  bound to that one room (its code and creation time, so a new room that reuses the code
  doesn't accept it). It **expires after 4 hours** and can't be refreshed.
- **Every REST route refuses it** (403, code `guest_forbidden`): admin, players/history,
  change-password, everything. Guests only play, over the socket.
- On the socket a guest pass can join and rejoin only its own room. `party:create`,
  joining any other room and every host action (start, restart, end, kick) are
  refused. A pass whose room is gone is refused at connect (code `guest_pass_ended`).
- Works with [live rooms across restarts](#5-live-rooms-across-restarts): snapshots keep
  guest seats, and a guest page reconnects after a restart while its pass is valid.
- **Room-code guess limit:** codes are short (32^4), so the server counts **failed**
  codes (unknown, closed, started, full or malformed: all the same 404) per client IP
  and, separately, per device id. 10 failures on either inside 15 minutes and every try
  from it gets **429 "Too many tries. Wait a few minutes."** (with `Retry-After`) until
  that window runs out. Successful joins never count and never clear the count, so a
  whole party behind one home Wi-Fi gets in while a guesser behind it stays stopped.
  Name problems on a good code (taken, bot-style or badly formed names) don't count.
  The IP is the real client IP as described in [Behind Cloudflare](#6-behind-cloudflare);
  the device id is the client's own, so the IP key is the real guard. In memory, so a
  restart forgets the counts. nginx adds 10/minute per IP (burst 10) on
  `/bingo/api/guest/join` in front of that.
- **Kicked guests stay out of that room** for as long as it lives. The room remembers
  the guest's id and a hash of the browser's device id (a random id the app keeps in
  localStorage, also sent on the socket handshake). Both a new pass (403) and a
  `party:join` from that browser are refused, also after a reload or under another name.
  Limits: a private window, another browser or cleared site data is a new device, so a
  determined guest can come back in setup. IP isn't used: party guests often share one.
  A room remembers at most 200 kicked guests. Kicked accounts can rejoin in setup and
  stay out mid-game, as before.

## Practice bots

Signed-in players can play against bots. **Practice vs bot** in the lobby opens a room
with one bot; in room setup the host can **Add bot** to any free seat (and remove one
with the usual remove-player button). Each bot has a level:

- **Easy** calls numbers at random.
- **Normal** calls the numbers that help its own board most.
- **Hard** is Normal, plus an edge against predictable boards.

Bots play like anyone else: they see only what any player sees (their own board, the
calls and everyone's line counts, or in Blind mode only their own and their teammates';
in Teams also their teammates' boards, as a person in that seat sees them), take 0.8–2.5 s
to call, never go away and never host. In Teams, Hard and Lethal bots (and fair hints) play
for the team: a number that finishes a teammate's board wins, and a teammate is no threat.
A room left with only bots closes. **Any game with a bot is practice:** nobody's history
or stats record it. Bots stop playing when the game ends but keep their seats: **Play
again** and **End game** bring them back to setup at the same level (one that can't get a
slot back when every bot is busy is removed). Bots in a setup room where no human has
joined, arranged, readied or added a bot for 20 minutes (just being connected doesn't
count) are sent home to free their slots, with a note to the room. Guests can't add bots
or start practice games. The server
runs at most 50 bots at once and says so when they're all busy. Details:
[docs/bot-poc.md](docs/bot-poc.md).

## Admin

**God mode** is a hidden power: admin and super-admin accounts always have it, and an
admin can grant or revoke it for any player account with the **God mode** switch on that
player's row in the lobby's **Manage players** card. In a running game a holder gets a
game-options (⋯) menu where they can switch God mode on for that game; it starts off in
every game. While it is on, tapping two numbers on their own board swaps them for the
rest of the game, and a board a swap completes wins on the next call (with that call's
co-winners), a normal win that counts in stats and on the leaderboard. Nobody else is told: other players' screens, events and
the game's results and history stay exactly as they would without it.
God mode Suggestions run the same deep search on 5×5 and 6×6 boards (win chance and swap
plan included), and in Teams they play for the holder's team: a teammate finishing is a win.
Above the board they lead with one action: the swap to make, with a one-tap **Swap** button
and the swaps left in the plan (`Swap 14 ⇄ 22 · 3 swaps left`), or the number to call with
its win chance and its lead over the next best call (`Call 14 · 63% · +12`). With God mode
on, the planner keeps the holder's marked numbers on one smallest winning set of lines (16
cells on 5×5, 24 on 6×6), one swap per call, then completes the board with the fewest
swaps; it never suggests calling a number that completes anyone else's board. Swaps are
suggested off the holder's turn too, only as many as the swap rate limit lets through at
once (4 in a row, then 4 a second); on their turn, as many as fit in the turn timer. Bots
are modelled by their real habits, and a player whose board is typed in order (1, 2, 3…)
is expected to call greedily. Like the rest of God mode, the suggestions go to the holder
alone.

## Seasons

The **Leaderboard** opens on **This season**: a season is one calendar month in India time
(IST, Asia/Kolkata), ranked by wins, then win rate, then games. A player needs **3 games** that
month to be ranked; with fewer they are listed below, unranked. Only finished online games with
at least 2 human players count (bot-only, practice and offline games never do, and guests have no
account to rank). **All time**, **This month** and **This week** are unchanged beside it.

The picker under the tabs opens any past season, read-only. At the month's end (a minute after
midnight IST) the final standings are frozen into `seasons.json` in the data directory (override:
`BINGO_SEASONS_FILE`), written atomically, never rewritten, and filled in on the next start if
the server was down at midnight. The top 3 earn a **Season champion / runner-up / third place**
badge for that month, once, shown on their profile (ties share a place; a player with no win
gets none). Month names follow the chosen language (Hindi included). API (signed-in accounts,
like the rest of the leaderboard): `GET /api/leaderboard/seasons` and
`GET /api/leaderboard/seasons/:key` (`YYYY-MM`; malformed or future keys answer 400, a month
before the first recorded game 404). Details: [docs/seasons.md](docs/seasons.md).

## Game nights

Plan a game for later from the lobby's **Game nights** card: pick a time (in your own time
zone), room settings and friends to invite. They answer Yes / Maybe / No, everyone gets a
push when it's scheduled, changed or cancelled, Yes and Maybe get a reminder 15 minutes
before and a note at the start, and the host taps **Open the room** to create the room and
invite them. A night nobody opens within 15 minutes is marked missed and everyone is told.
**Add to calendar** downloads an `.ics`. Only the host and the people invited can see a
night; guests can't use it. Details, limits and restart behaviour:
[docs/game-night.md](docs/game-night.md).

## On a phone

Bingo Party installs to a phone's home screen and opens full screen like an app, with no
app store: **Install app** in the lobby (or the browser menu) on Android, **Share → Add to
Home Screen** on iPhone. It plays sounds, can say each called number aloud, buzzes on your turn
and on a win (Android), keeps the screen on during a game, opens offline, and offers new
versions with a toast instead of reloading mid-game. Sounds, Voice and Vibration are toggles
in the room menu; Voice starts off. Installing needs
HTTPS (or `localhost`). Details, limits and how it is built: [docs/PHONE-APP.md](docs/PHONE-APP.md).

## Share result

The result screen has a **Share result** button (online games, bot games played offline and
the hotspot game alike). It draws a PNG on a canvas in your browser: "Bingo Party" and the
date, the winner(s), your own place, the number of calls, how it was played (5x5 or 6x6,
Teams, Speed, Blind) and **your own final board** with its completed lines highlighted. The
text follows your language (Hindi included; it uses the system fonts for Devanagari). Where the
browser can share files (Web Share API, most phones) it opens the share sheet with the picture;
otherwise it downloads `bingo-party-result.png`. Nothing is uploaded and there is no public link.

The card never shows another player's board, and never anything about God mode: a God mode
holder's card is their final board like anyone's, with no swaps and no suggestions. This is
by construction: the drawer only receives `ShareCardInput` (`client/src/app/core/share-card.ts`),
which has no field for another board or for God mode data, and a unit test checks that stray
fields never reach it.

## Languages

The app is in **English** and **हिन्दी**. Switch on the login page, in the lobby or in the room
menu; the choice is kept on the device and sets `<html lang>`. With Hindi on, called numbers are
spoken with a `hi-IN` voice and Hindi number words when the device has one (otherwise English,
with a note in the room menu). Texts the server sends stay English and the app translates the
ones it knows. How it works and how to add a string: [docs/i18n.md](docs/i18n.md).

## Local development

**Backend** (Node 22+):

```bash
cd server
npm install
npm run seed   # DEV ONLY — creates demo accounts, prints their passwords once
npm run dev    # http://localhost:3000
```

**Frontend** (with the backend running):

```bash
cd client
npm install
npm start      # http://localhost:4200/bingo/
```

`ng serve` serves the app under `/bingo/`, as in production, and proxies
`/bingo/api` and the `/bingo/socket.io` socket to the backend on port 3000
(`client/proxy.conf.json`), so the browser only ever talks to `localhost:4200`.
`http://localhost:4200/` redirects to `/bingo/`.

> **`npm run seed` is for local development only.** It creates an `admin`
> super-admin and `player1`–`player4`. Passwords come from `SEED_ADMIN_PASSWORD`
> and `SEED_PLAYER_PASSWORD` (10+ characters) when set; otherwise each account gets
> a random password that is **printed once** — save it. There are no built-in
> defaults. The seed refuses to run with `NODE_ENV=production` unless you pass
> `npm run seed -- --force`.
>
> If the server is running while you seed, restart it afterwards: it loads the
> accounts once at start, so until then seeded accounts may be missing from the
> admin list.

Tests: `cd server && npm test` (Vitest) and
`cd client && npx ng test --watch=false --browsers=ChromeHeadless` (Karma). CI
(`.github/workflows/ci.yml`) runs the server typecheck + tests, the client unit tests
and the client production build on every push and PR, plus the end-to-end suite
below and a Docker smoke test (`docker compose build`/`up`, both healthchecks,
then `/healthz`, `/bingo/` and `/bingo/api/health` on port 4011). A separate
Lighthouse workflow (below) guards phone speed and accessibility on the same stack.

### End-to-end tests

`e2e/` holds a Playwright suite that plays real games in the browser, one
browser context per player: tap-to-swap and ready, a win (played under the production
CSP, failing on any violation), co-winners on the same
call, the 8-seat cap, kicks, "End game", "Make host" and "Close party", a dropped player going away and being
auto-called (and still winning on return), host hand-over, the pause with
nobody online, invite links, reload, leaving, the admin panel, the forced
password change after an admin reset, the dark theme, the app manifest, and the
Sounds, Voice and Vibration switches. Every test runs on a desktop (1280×800) and a phone (390×844) viewport.

```bash
cd server && npm install && cd ../client && npm install && cd ../e2e
npm install
npm test               # both viewports; or npm run test:desktop / test:phone
npm run report         # open the last HTML report (traces for failed tests)
```

The suite starts its own servers and never touches your dev setup: the API on
port 3100 (from source, seeded into a throwaway `e2e/.data/` folder) and
`ng serve` on port 4300 with its own proxy config (`e2e/proxy.conf.mjs`).
Locally it drives your installed Google Chrome (`E2E_CHANNEL` picks another
channel); CI uses Playwright's Chromium. Test accounts are made through the
admin API, which also takes them through the forced password change; the
harness clears that flag on the seeded accounts so they sign straight in. The
admin-panel test needs its project's admin account to itself (one live
session per account), so don't run it with `--repeat-each`. The presence tests wait out the server's real 30-second disconnect
grace, so the run takes about two minutes. The 5-minute abandoned-game timeout
is not covered (it has no test hook).

### Lighthouse

`.github/workflows/lighthouse.yml` runs Lighthouse CI (`@lhci/cli`, pinned with
its lockfile in `.github/lighthouse/`) on every PR and every push to `main`. It
audits the production Docker stack exactly as nginx serves it on port 4011, never
the live site: `/bingo/login`, and `/bingo/lobby` signed in as `player1`.
`.github/lighthouse/run.mjs` seeds the accounts with random passwords, takes
`player1` through the forced password change via the API, then runs LHCI;
`.github/lighthouse/sign-in.cjs` signs in through the real login form before the
lobby runs. Each page is audited 3 times with phone emulation, and
`lighthouserc.json` asserts on the median:

- performance ≥ 0.8, accessibility and best practices = 1, LCP ≤ 2.5 s, CLS ≤ 0.1;
- transfer budgets: login script ≤ 900 kB and total ≤ 1030 kB, lobby script ≤
  950 kB and total ≤ 1100 kB. nginx serves the files uncompressed, so these are raw
  sizes, about 5% above today's. The Hindi catalogue (English and Hindi side by
  side, about 1,500 messages) added roughly 300 kB raw to the initial bundle; Cloudflare
  compresses it to about a fifth of that. Loading Hindi lazily would win most of it back.
  If a change really needs more, raise the budget in the same PR so the growth shows up in review.

The HTML and JSON reports are uploaded as the run's `lighthouse-reports`
artifact; nothing is sent to a public report server. To run it locally (needs
Docker and Google Chrome; the script refuses a stack that already has accounts,
so start from an empty volume each time):

```bash
npm ci --prefix .github/lighthouse --ignore-scripts
export COMPOSE_PROJECT_NAME=bingo-lhci JWT_SECRET="$(openssl rand -base64 48)"
docker compose up -d --build --wait
node .github/lighthouse/run.mjs    # reports in .lighthouseci/reports/
docker compose down -v
```

## Docker deploy

The stack is `docker-compose.yml`: the `client` image (nginx) listens on host port
**4011** and proxies `/bingo/api` and `/bingo/socket.io` to the `server` container,
which has no published port. Player data lives in the `bingo-data` named volume.

### 1. Secrets

```bash
cp .env.example .env
# generate a JWT secret (32+ random bytes) and paste it into .env:
openssl rand -base64 48
# or: node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
```

`JWT_SECRET` is required — compose refuses to start without it, and in production the
server refuses the built-in dev secret and any secret **shorter than 32 bytes** (in dev
a short secret only logs a warning). Changing it logs everyone out.

`ALLOWED_ORIGINS` (optional) is a comma-separated list of extra browser origins that
may call the API and open sockets, e.g. `https://bingo.example.com`. Unset means
same-origin only: requests whose `Origin` hostname matches the `Host` they were sent
to, plus requests with no `Origin` at all (curl, health checks). The bundled nginx
serves the app and the API from one origin, so LAN and Cloudflare deploys need nothing
here; set it only if the client is served from a different host than the API.

#### Sessions and passwords

- New passwords (change password, admin create/reset) must be **10–72 bytes**
  (bcrypt ignores anything past 72). Older, shorter passwords still log in.
- Changing your password signs out your other devices; the device you changed it on
  stays signed in. An admin password reset or account delete signs that player out
  everywhere, including open sockets.
- A password someone else set (the seed, an admin creating the account or resetting
  its password) has to be changed at the next sign-in. Until then the server answers
  every API call except change-password with 403 `Password change required.` (code
  `password_change_required`) and refuses the socket, and the app shows only the
  change-password screen. Accounts stored before this existed are not affected.
- Nobody can sign in as an admin any more? See [Forgotten password](#10-forgotten-password).
- Failed logins are limited to 10 per IP + username per 15 minutes and 20 per
  username per hour (from any IP). Wrong current-password attempts on change-password
  count toward the same limits.
- Password hashing and checking (bcrypt, cost 10) run in a pool of 2 worker threads,
  so a burst of logins never blocks live games. Up to 256 more wait in a queue; past
  that, login answers 503 `The server is busy.` for a moment. Tune with
  `BCRYPT_WORKERS` and `BCRYPT_QUEUE` in `.env` if ever needed (empty = default).
- One IP may have at most 16 password checks in flight at once (twice a full party,
  so a household or office behind one router can sign in together). Past that,
  login and change-password answer 429 `Too many requests. Slow down.` Tune with
  `PASSWORD_JOBS_PER_IP` in `.env` (empty = default).

### 2. Build and run

```bash
docker compose build
docker compose up -d
docker compose ps        # both services should become "healthy"
```

Open `http://<host-lan-ip>:4011/bingo/` on the LAN. Both containers have healthchecks
(server: `/api/health`, client: nginx `/healthz`), logs rotate (`json-file`, 3 × 10 MB),
and the server runs as the unprivileged `node` user under `tini`.

#### First admin account

There is no sign-up, so the first admin has to be created out of band. Run the seed
**locally** (dev checkout, with `SEED_ADMIN_PASSWORD` set or note the printed one),
sign in as the seeded super-admin (the app makes you **change its password** first),
**delete the demo player accounts**, then copy the resulting
`server/data/players/*.json` into the volume:

```bash
docker compose cp server/data/players/. server:/app/data/players/
docker compose exec -u root server chown -R node:node /app/data
```

### 3. Upgrading an existing volume (one-time chown)

Images before this change ran the server as **root**, so files already in `bingo-data`
are owned by root and the server (now `node`, uid 1000) cannot write them — logins work
but password changes / new users fail with `EACCES`. Fix once after upgrading:

```bash
docker compose run --rm --no-deps -u root server chown -R node:node /app/data
docker compose up -d
```

A fresh volume needs nothing: it is initialised from the image with `node` ownership.

### 4. Backups

`scripts/backup-data.sh` snapshots the `bingo-data` volume to
`$HOME/backups/bingo/bingo-data-YYYYmmdd-HHMMSS.tgz` using a read-only mount in a
throwaway container, so it works with the server running or stopped and needs no sudo
(just docker access). `*.tmp` files are skipped, the archive is verified before it is
kept, and the newest 14 are retained. Install the cron line on the host:

```cron
30 3 * * * $HOME/apps/bingo/scripts/backup-data.sh >> $HOME/backups/bingo/cron.log 2>&1
```

Settings (env): `VOLUME`, `COMPOSE_PROJECT` (default `bingo`), `BACKUP_DIR`, `KEEP`,
`BACKUP_IMAGE` (or pass `[backup_dir] [keep]` as arguments). Each run appends one line (time, OK/FAIL, file, size, player count) to
`$HOME/backups/bingo/backup.log` (failure reasons: `cron.log` next to it). Copy backups off the host too.
Windows: `scripts/backup-data.ps1` is the older script (writes `.tar.gz` to `./backups`, has no restore).

Restore (replaces all current player data):

```bash
scripts/restore-data.sh ~/backups/bingo/bingo-data-YYYYmmdd-HHMMSS.tgz --yes
```

It validates the archive, takes a safety backup of the current data, runs
`docker compose stop`, replaces the volume contents (owner 1000:1000), starts the stack
and waits for the server to be healthy. If a step fails it prints the safety backup path
and the command to roll back.

### 5. Live rooms across restarts

Parties survive a redeploy, a container restart or a crash. The server keeps one
snapshot per live room in `data/rooms/<CODE>.json` in the `bingo-data` volume
(`BINGO_ROOMS_DIR` overrides the folder). Snapshots hold boards, calls, turn order, host
and flags, never tokens. They are written about once a second while a room changes,
and once more on a graceful stop (`docker compose stop`/`up -d`, SIGTERM). A room's file
is deleted when the room ends or empties.

On boot, snapshots under 2 hours old are restored before the server accepts connections;
older ones are deleted. Every player gets 60 seconds to reconnect. A game stays paused
until someone is back, then the turn countdown starts fresh. Anyone still offline after
that is marked away and their turns are auto-called, as usual. Open pages find their
room again on their own; if it is not there any more, the player sees "You're no longer
in room X" and lands in the lobby.

A file that is unreadable or fails validation is renamed `*.bad` and kept for a look;
it is safe to delete. If the folder itself cannot be read (for example a root-owned
volume, see step 3), the server logs it and starts with no rooms. Backups (step 4)
include `data/rooms` like everything else in the volume; after a restore, only rooms
under 2 hours old come back.

### 6. Behind Cloudflare

The public site sits behind Cloudflare. nginx (`client/nginx/`) is configured for that:

- **Real client IP.** `set_real_ip_from` lists Cloudflare's published edge ranges
  (`client/nginx/cloudflare-realip.conf`, refresh with `scripts/update-cloudflare-ips.sh`)
  and `real_ip_header CF-Connecting-IP`. nginx then **overwrites** `X-Forwarded-For`
  with that single address before proxying, and the server trusts exactly one proxy hop
  (`trust proxy 1`). A client can no longer pick its own rate-limit bucket by sending a
  fake `X-Forwarded-For`.
- **LAN clients** that connect straight to `:4011` are not in the Cloudflare ranges, so
  they are keyed by their real TCP peer address (and their `CF-Connecting-IP` is ignored).
  If Docker's port publishing NATs every LAN client to one gateway address (Docker
  Desktop does), they share one rate-limit bucket — fine for a party.
- If you reach the origin through **cloudflared** (Tunnel) instead of a proxied DNS
  record, requests come from the tunnel's address, not Cloudflare's ranges: add that
  address (e.g. the cloudflared container's network) as another `set_real_ip_from`.
- **Lock down the origin.** The IP logic is only sound if the internet cannot hit port
  4011 directly (bypassing Cloudflare). Keep 4011 closed on the router/firewall to
  everything except the LAN (or use a Tunnel), and check from outside that
  `http://<public-ip>:4011/` does not answer.
- **Rate limit.** `/bingo/api/auth/` is limited to 10 requests/minute per IP (burst 5)
  in nginx, on top of the server's own login limiter.
- **Headers.** `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`,
  a Content-Security-Policy (with `frame-ancestors 'none'`), and `server_tokens off`.
  **HSTS is left to Cloudflare** (SSL/TLS → Edge Certificates), since the origin also
  serves plain HTTP on the LAN.

#### Content-Security-Policy and the inline theme script

`src/index.html` has an inline script that applies the saved theme before Angular boots,
and Angular's build adds `onload="this.media='all'"` handlers to stylesheet links. Both
are allowed by **sha256 hash**, not `'unsafe-inline'`. The hashes are computed from the
**built** `index.html` by `client/scripts/csp-hashes.mjs` during the Docker build, which
writes the nginx `csp.conf` snippet — so editing the inline script needs no manual step.
To see or recompute them by hand:

```bash
cd client
npx ng build
node scripts/csp-hashes.mjs dist/client/browser/index.html
```

If the browser console reports a CSP violation, rebuild the client image; if a new
external origin is needed (fonts, images), add it to the policy in that script.
The e2e win test serves its pages with this same policy (`e2e/support/csp.ts` runs the
script on the served `index.html`) and fails on any violation in the console.

### 7. One-command deploy to a remote host

`scripts/deploy.sh [git-ref]` ships a commit to a docker host over ssh and rolls back by
itself if the new version does not come up healthy. Run it from your dev machine
(Git Bash on Windows, or Linux/macOS). It needs key-based ssh and a user in the
`docker` group; nothing needs root.

```bash
scripts/deploy.sh --dry-run     # show every step, change nothing
scripts/deploy.sh               # deploy origin/main
scripts/deploy.sh <ref> --force # a specific ref; deploy even if players look active
scripts/deploy.sh --rollback    # put the previous version back
```

Settings (environment): `DEPLOY_HOST` (default `homelab`), `APP_DIR` (default `~/apps/bingo`),
`COMPOSE_PROJECT` (`bingo`), `PORT` (`4011`), `PUBLIC_URL`
(`https://bingo.shivanshmishra.in/bingo/`; empty skips that check), `BACKUP_DIR`
(`~/backups/bingo`), `LIVE_WINDOW` (`10m`). `DEPLOY_HOST=local` runs the host half on
this machine, which is how it is tested.

What it does, in order: refuses a ref that is not on origin and prints the SHA; streams
`git archive` into `APP_DIR-incoming`; checks docker, `.env` and disk; **refuses while
players look active** (socket.io lines in the client nginx log within `LIVE_WINDOW`, or
open non-loopback connections: a deploy drops everyone's connection for a moment, and
parties come back afterwards (step 5);
`--force` overrides and prints what it saw); backs up the data volume with
`scripts/backup-data.sh` (run with bash; the archive path is its last output line, and a
failed or unreadable backup aborts); carries over `.env`,
`docker-compose.override.yml` and `nginx-local/` (if the repo's
`cloudflare-realip.conf` changed, it refreshes the copy and re-appends the
`set_real_ip_from 172.22.0.1;` gateway line); tags the current images `:prev`; builds
while the old version keeps serving (a failed build puts the `:prev` images back as
`:latest`, so a later `compose up` cannot start a half-new stack); moves the old dir to `APP_DIR-prev`; runs
`compose up -d --wait`; then checks container health, `/bingo/api/health` on
`localhost:PORT` and the public URL. Any failure after the swap restores `APP_DIR-prev`
and the `:prev` images automatically and exits non-zero (the failed tree is kept as
`APP_DIR-failed`). On success it writes `DEPLOYED_COMMIT` and prunes dangling images. It never runs `compose down`
(that recreates the network and breaks the realip gateway) and never touches the volume.

The host half ignores hangup, so a dropped ssh session (laptop sleep, wifi) does not stop a
deploy halfway: it carries on to the health checks or the rollback. Everything it prints is
also appended to `APP_DIR.deploy.log` (next to the app dir, not inside it); after a
disconnect, `ssh homelab 'tail -n 40 ~/apps/bingo.deploy.log'` shows the result. A lock
directory `APP_DIR.deploy.lock` stops two deploys at once; remove it only if a deploy died
hard and left it behind.

Host-side files that must survive deploys and are never in the repo: `.env`,
`docker-compose.override.yml`, `nginx-local/`.

Manual fallback (what the script automates):

```bash
git archive origin/main | ssh homelab 'rm -rf ~/apps/bingo-incoming && mkdir ~/apps/bingo-incoming && tar -x -C ~/apps/bingo-incoming'
ssh homelab
# then: back up (scripts/backup-data.sh ~/backups/bingo), copy .env, docker-compose.override.yml
# and nginx-local/ into bingo-incoming, tag bingo-server/bingo-client :prev, swap the dirs,
# `docker compose -p bingo build && docker compose -p bingo up -d --wait`, check the site.
# Rollback: swap the dirs back, `docker tag bingo-server:prev bingo-server:latest` (same for client),
# `docker compose -p bingo up -d --wait --no-build`.
```

### 8. Push alerts (optional)

Players can turn on **Turn alerts** in the room menu (next to Dark mode). Off by
default, and only for signed-in accounts (never guests or bots). Alerts:

- **Your turn**: when it is your turn and the app is in the background, closed, or
  you are offline. At most one per turn; away players are skipped (they are auto-called).
- **Game started**: when the host starts a game you are seated in and you are not looking.
- **Guest joined** (host only): when someone takes a seat with an invite link.

One alert per room replaces the last; tapping it opens `/bingo/room/<CODE>`. The
feature is off until the server has VAPID keys: with them unset, `/bingo/api/push/key` says
disabled and the app hides the switch. Generate the keys **on the server host only**:
the private key never goes into the repo, a chat or a ticket.

```bash
ssh homelab
cd ~/apps/bingo
docker compose -p bingo exec server npx web-push generate-vapid-keys
# copy the two printed keys into .env (do not paste them anywhere else):
#   VAPID_PUBLIC_KEY=<Public Key>
#   VAPID_PRIVATE_KEY=<Private Key>
#   VAPID_SUBJECT=mailto:you@example.com   (or an https:// URL you own)
docker compose -p bingo up -d --wait   # recreates the server with the keys
curl -s https://bingo.shivanshmishra.in/bingo/api/push/key   # {"enabled":true,...}
```

`.env` is copied across deploys (step 7), so this is a one-time step. Changing the keys
later invalidates every saved device; players flip the switch again. Subscriptions are
stored per account in `data/push/<userId>.json` (`BINGO_PUSH_DIR` overrides), so
backups (step 4) cover them. At most 5 devices per account; a device the push service
reports gone (404/410) is dropped, and all of an account's devices are dropped when
its sessions are revoked (password change, admin reset, account delete).

On iPhone, alerts need iOS 16.4 or later and the app added to the Home Screen; Safari
tabs cannot receive them, and the switch says so. If notifications are blocked in the
browser, the switch explains how to allow them.

### 8b. Passkeys and Google sign-in (optional)

Players can add passkeys and link a Google account from their profile, then sign in
with either. Both are off until `PUBLIC_URL` (and, for Google, `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET`) are set in `.env`. Setup, the Google console steps and the
exact redirect URI: [docs/sign-in.md](docs/sign-in.md).

### 9. Outage alerts

Three checks, because each one misses something the others see:

| What broke | Who notices | How fast |
|---|---|---|
| The game server, its web server or the tunnel | Uptime Kuma on the NUC, on the public address | about 3 minutes |
| The NUC itself, its power or the internet line | Cloudflare, when the tunnel drops | minutes |
| Any of these, if the two above are not set up | GitHub Actions | hours |

**Uptime Kuma** (add once): a monitor of type *HTTP(s) - Keyword* with
- URL `https://bingo.shivanshmishra.in/bingo/api/health`
- keyword `"ok":true`
- interval 60 s, retries 2, and the notification you already use.

Use the public address, not the NUC's own: a check on `http://<NUC>:4011` only opens a
page from the web server, so it stays green when the game server or the tunnel is down.

**Cloudflare** (add once): in the dashboard, **Notifications → Add → Tunnel Health
Alert**, pick the tunnel and an email address. Kuma runs on the NUC, so it cannot report
that the NUC is off; this can.

**GitHub Actions** (`.github/workflows/uptime.yml`) needs no setup. It checks that
`/bingo/api/health` returns 200 with `{"ok":true}` and that `/bingo/` returns 200 HTML,
retrying 3 times about 30 s apart. On a scheduled failure the run goes red and an issue
labelled `outage` is opened (or commented on if one is already open); the next passing
run closes it. The issue notifies everyone watching the repo, so keep **Watching → All
activity** on. Treat it as a backup only: the cron line asks for three runs an hour, but
GitHub delays and drops scheduled runs, and in practice they came 3 to 18 hours apart. It
also disables schedules after 60 days without repo activity. To pause it, run
`gh workflow disable Uptime`; to check now, `gh workflow run Uptime`.

### 10. Forgotten password

There is no sign-up email, so a forgotten password cannot be recovered. For a player,
any admin can reset it from the **Admin** page: that sets a temporary password, which
the player must change at the next sign-in. When no admin can sign in (or for any
account), the owner resets it on the host from the dev machine, in Git Bash:

```bash
scripts/reset-password.sh --list            # usernames, roles, display names
scripts/reset-password.sh admin --dry-run   # check everything, change nothing
scripts/reset-password.sh admin             # reset it
```

It asks twice, hidden, for the new password (10–72 bytes; pick a long one and save it
in a password manager). The password travels only on stdin (ssh's, then a one-off
container's), never on a command line, in an env var or in a log. On the host it checks
the account and the password with the app's own code, backs up the data volume, stops
the server (it keeps accounts in memory and would write a stale copy back), writes the
new hash with `mustChangePassword` cleared and `tokenVersion` bumped, which signs out
every old session, then starts the server and waits until it is healthy. Live parties
come back after the restart; if players look active it asks first. It holds the deploy
lock while the server is down, and takes the same settings as `deploy.sh`
(`DEPLOY_HOST`, `APP_DIR`, ...).

`scripts/test-reset-password.sh` runs it end to end against a throwaway local Docker
stack (`DEPLOY_HOST=local`), never the live host.

## Implementation notes

The UI has no component library. It is plain Angular (standalone components,
signals) plus **`@angular/cdk`** for the accessible pieces: Dialog (all modals,
focus trap and restore), Menu (the room menu), Overlay, and DragDrop (board setup).
The shared kit lives in `client/src/app/ui/`: Button (with a busy state), Field,
DialogShell and confirm dialogs, Toast, Avatar, Chip, Icon (one SVG sprite),
Spinner and Progress.

Styling follows `docs/design/DESIGN.md` ("Tabletop"): design tokens in
`client/src/styles/tokens.css`, component rules in `app.css` and `shell.css`. Fonts
(Fraunces and Figtree) are self-hosted from `@fontsource`, copied to `fonts/` at build
time, so the CSP keeps `font-src 'self'`.

### Dark mode

Toggle on every screen (`client/src/app/core/theme.service.ts`), persisted to
`localStorage` (`bingo-party-theme`). An inline script in `client/src/index.html` sets
`data-theme` on `<html>` before first paint, so there is no light-mode flash on
reload. Dark mode is a token flip: `tokens.css` redefines the colour variables under
`:root[data-theme="dark"]`, and every component reads those variables.

## Deviations from the original architecture doc (worth knowing)

- **User storage is a JSON file** (`server/src/db/userStore.ts`), not SQLite — avoids
  native module build tooling on Windows. Fine at this scale (a handful of
  accounts); swap in SQLite later if that ever matters.
- **Board arrangement starts from a shuffled full board and works by swapping.** Tap
  one cell, then another, to swap them; or drag a cell onto another (CDK drag-drop
  with swap semantics); or use the arrow keys and Space/Enter. Tap-to-swap and the
  keyboard are the primary paths; drag is a shortcut.


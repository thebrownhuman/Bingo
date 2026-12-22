# Offline play: design and spike results

Goal: friends with **no internet** play Bingo together on one Wi-Fi network or a
phone hotspot, with the host's phone running the game. This document is the
result of a feasibility spike (branch `feature/offline-spike`). It covers what was
proven, the design for the real feature, and a phased plan.

Short answer: **it works in the browser, with no server and no internet.** A
hidden lab page (`/lab/lan`) pairs a host with up to 3 guests by scanning QR codes
and runs a shared counter and chat over WebRTC data channels. An e2e test proves
it with every HTTP request blocked. The service worker already caches everything
needed to open the app offline. What is left unproven is real phones on a real
hotspot; the lab page is built for the owner to test exactly that.

## 1. Architecture

```
            Wi-Fi / phone hotspot (no internet)
 ┌──────────────┐  data channel   ┌──────────────┐
 │  Host phone  │◄───────────────►│   Guest 1    │
 │  (authority) │◄──────┐         └──────────────┘
 │  engine +    │       │         ┌──────────────┐
 │  bots        │       └────────►│   Guest 2..7 │
 └──────────────┘                 └──────────────┘
```

- **Star topology, host is the authority.** The host's browser runs the same
  engine the server runs today. Guests send intents (`call 17`, `ready`, `chat`)
  and render the public state the host broadcasts. That mirrors the existing
  socket protocol, so guests never see other players' boards, as now.
- **Transport:** one `RTCDataChannel` per guest, negotiated (`id: 0`, ordered,
  reliable), created on both sides so no extra round trip is needed.
- **No STUN, no TURN** (`iceServers: []`). Only host candidates are gathered:
  phones on the same network reach each other directly.
- **Signalling by QR, no server**, two scans per guest:
  1. The host shows an *offer* code for one guest seat.
  2. The guest scans it with the in-app scanner and shows a *reply* code.
  3. The host scans the reply. The channel opens in about a second.

  Every guest needs its own offer, because each peer connection has its own ICE
  credentials. The host screen shows one card per seat, and "Add another player".
- **The app shell comes from the service worker**, so the host and guests open
  the installed app (or a tab visited before) with no network.

### The pairing code

A full data-channel SDP is about 716 characters from Chrome. Encoded as a QR code,
that is version 15–17, too dense to scan reliably off a phone screen. The codec
(`client/src/app/lab/lan/signal-codec.ts`) keeps only what a data channel needs
and rebuilds a standard SDP from a template on the other side:

| Field | Bytes |
| --- | --- |
| header: offer/answer + DTLS setup role | 1 |
| ICE ufrag, ICE pwd (length-prefixed) | ~30 |
| DTLS fingerprint, sha-256 | 32 |
| mid | ~2 |
| each candidate: IPv4 / IPv6 / mDNS UUID / name, plus port | 7 / 19 / 19 / n+4 |
| Fletcher-16 checksum | 2 |

The bytes are optionally deflated (`CompressionStream('deflate-raw')`; a flag
byte keeps whichever is shorter, and for these small payloads that is usually the
raw form). They are then encoded as **base45** (RFC 9285), whose alphabet is
exactly the QR *alphanumeric* mode, so the QR stores 5.5 bits per character
instead of 8. Prefixes `BL1O` / `BL1A` (Bingo LAN v1 Offer / Answer) let the
scanner reject foreign QR codes and the wrong kind of code ("That's a reply code.
Scan the code on the host's phone."). The checksum catches a code that was
mistyped or cut short.

**Measured sizes** (EC level M):

| Case | Code | QR | Whole SDP as a code |
| --- | --- | --- | --- |
| One IPv4 (camera allowed, hotspot) | 118 chars | v5, 37×37 | 460 chars, v13 |
| One mDNS name (no camera permission) | 136 | v6, 41×41 | 498, v14 |
| IPv4 + IPv6 (phone on a carrier hotspot) | 147 | v6, 41×41 | 513, v14 |
| Two mDNS (laptop, Wi-Fi + Ethernet), measured in Chrome by the e2e test | 165 | v7, 45×45 | 716 → 717, v17 |
| Worst case: 6 candidates (cap) | 238 | v9, 53×53 | 631, v16 |

Deflating the whole SDP gains nothing (716 → 717 characters): it is mostly random
credentials and hex. Stripping is what pays. Version 5–9 codes scan easily from
a phone screen at arm's length.

### mDNS candidates

Since 2019, browsers hide local IPs behind random `uuid.local` names in ICE
candidates, *unless* the page has camera or microphone permission. Two
consequences:

- Pairing by scanning needs the camera on the guest anyway, and the lab asks the
  host for camera permission up front ("Allow the camera" step). So both sides
  usually publish real IPs, which give smaller codes and need no mDNS.
- If one side only has mDNS names and the network blocks multicast (some
  hotspots and guest Wi-Fi do), the link still forms as long as **one** side has
  a reachable real address. The other side is learned as a peer-reflexive
  candidate. If *both* sides only have mDNS names and multicast is blocked, the
  link fails with the "Couldn't connect…" message.

## 2. One engine for the server and the browser (phase 2 plan)

Nothing in `server/` changed on this branch. The series, daily, replay-coach and
fair-hints branches are all changing `game.engine.ts`, so the move waits until
they merge. The plan below is for **one quick PR of pure moves**: files move,
import paths change, and logic changes only where a Node-only call must go.
Survey taken on `main` at 6a983a8.

### 2.1 What touches Node or the DOM today

| Where | Node / DOM use | In the move PR |
| --- | --- | --- |
| `game/game.engine.ts` | imports `partyStore` (in-memory `Map`, fine) and **`userStore` (uses `fs`)**: 2 calls to `userStore.recordGame` inside `safeRecordGame` | Add a port `setGameRecorder(fn)`, the same pattern as the existing `setGodSuggestProvider` / `setGodModeCheck`. The server sets it to `userStore.recordGame` at startup |
| `game/game.engine.ts` | `setTimeout` ×4, `clearTimeout` ×6, `Date.now` ×15, `new Date` ×2, `console.warn/error` | Nothing: all of these are globals in browsers and Node. The timers are already configurable through the existing `configureTiming` |
| `bot/bot.identity.ts` | `import { randomUUID } from 'crypto'` | Use `globalThis.crypto.randomUUID()` (in Node 19+ and in browsers on HTTPS) |
| `party/party.store.ts` | `import { randomInt } from 'crypto'` (room codes) | Use `globalThis.crypto.getRandomValues`, rejection-sampled into the 32-character alphabet |
| `guest/guest.identity.ts` | `createHash` (device key), `randomUUID` (guest id) | **Split:** the pure part (constants, error texts, `isGuestId`, `cleanGuestName`, `sameDisplayName`, `isBotStyleName`) moves as `guest.rules.ts`. `newGuestId` and `deviceKey` stay in `server/src/guest/guest.identity.ts`, which re-exports the rules so its 7 other importers don't change |
| `bot/bot.lethal.ts` | `performance.now()` (already injectable through `opts.now`) | Nothing: a global in both |
| `bot/bot.agent.ts`, `bot.pool.ts` | `setTimeout`, `Math.random` | Nothing |
| `bot/bot.service.ts`, `bot.inprocess.ts` | `console.log/error` only | Nothing |

So the move is **3 one-line changes plus 1 port plus 1 file split**. No timer,
clock or RNG injection is needed for it to run in the browser. Injecting a clock
for deterministic tests is a separate, later change.

### 2.2 Files that move

To `shared/src/` (same file names, same folders):

```
types.ts                                   (server/src/types.ts, used by everything below)
game/game.engine.ts   game/board.util.ts
party/party.store.ts  party/room.settings.ts  party/host.controls.ts  party/room.snapshot.ts
guest/guest.rules.ts                       (the pure half of guest.identity.ts)
bot/bot.identity.ts   bot/bot.rng.ts       bot/bot.strategy.ts   bot/bot.lethal.ts
bot/bot.adapter.ts    bot/bot.agent.ts     bot/bot.pool.ts       bot/bot.inprocess.ts
bot/bot.service.ts    bot/bot.sim.ts
shared/src/index.ts                        (barrel)
```

These stay in `server/`: `db/userStore.ts`, `party/room.persistence.ts` (fs),
`godmode/*` (it plugs into the engine through its existing ports and runs in a
worker), `socket/*`, `guest/guest.identity.ts` (Node half + re-export),
`bot/bot.bench.ts` and `bot/bot.demo.ts` (CLI scripts).

Server files keep their import sites. Each moved file is left behind as a
one-line re-export (`export * from '../../../shared/src/game/game.engine';`), so
`socket.ts`, `godMode.ts` and the rest don't change in the move PR. The
re-exports can be cleaned up in a later PR.

### 2.3 How both builds see `shared/`

- **Layout:** `shared/` at the repo root, with its own `tsconfig.json`
  (`strict`, `lib: ["ES2022"]`, `types: []`, plus a 10-line `env.d.ts` declaring
  `setTimeout`, `clearTimeout`, `console`, `performance.now` and
  `crypto.randomUUID/getRandomValues`). With no DOM and no `@types/node`, any new
  Node or DOM call fails `tsc -p shared`. CI gets one step: `npx tsc -p shared`.
  `shared/` has no `package.json` and no dependencies.
- **Server:**
  - `tsconfig.json`: `rootDir: ".."`, `include: ["src", "../shared/src"]`.
    Output moves to `dist/server/src/…`, so `package.json` `start`/`main` and the
    Dockerfile `CMD` change to `dist/server/src/index.js`.
  - `vitest.config`: `include` also takes `../shared/src/**/*.test.ts`.
- **Docker:** the build contexts are `./server` and `./client` today, which can't
  see `../shared`. Change `docker-compose.yml` to
  `build: { context: ., dockerfile: server/Dockerfile }` (the same for the
  client). The Dockerfiles then copy `server/package*.json` before `npm ci`,
  followed by `server/` and `shared/`. Add a root `.dockerignore`: `**/node_modules`,
  `**/dist`, `.env`, `**/telerik-license.txt`, `e2e/`, `.planning/`, `.claude/`.
  Deploy on the NUC is unchanged apart from the compose file.
- **Client:** in `client/tsconfig.json`, set
  `"paths": { "@bingo/shared": ["../shared/src/index.ts"], "@bingo/shared/*": ["../shared/src/*"] }`.
  The esbuild builder follows tsconfig paths, and imported files join the program
  automatically. In the client, import only through `@bingo/shared` and only from
  lazy chunks (the offline game route), so the engine stays out of the initial
  bundle, which is close to its 500 kB warning budget (498 kB today).

### 2.4 Tests that move

To `shared/src/`, run by the server's vitest (pure, no stores or sockets):
`game/board.util.test.ts`, `bot/bot.strategy.test.ts`, `bot/bot.lethal.test.ts`,
`bot/bot.pool.test.ts`, `party/room.snapshot.test.ts`.

These stay in `server/` with unchanged imports (thanks to the re-exports). They
exercise the engine together with the stores, sockets or history:
- all 11 `game/game.engine*.test.ts`;
- `bot.agent`, `bot.boundary`, `bot.pool.rematch` and `bot.product` tests;
- `room.persistence`;
- `godmode/*`;
- `socket/*`.

They can move to `shared/` later, file by file.

**Done when:**
- server `tsc` and vitest pass with the same test count;
- `tsc -p shared` is clean;
- the client builds with a throwaway import of `@bingo/shared` in a lazy route;
- the Docker images build from the root context.

### 2.4a What the move PR did beyond the plan

The survey above was taken before series, daily, replay-coach and fair hints
merged. Those added engine dependencies, so the move (branch
`feature/shared-engine`) also:

- moved `party/series.ts`, `daily/daily.calendar.ts` and `daily/daily.seed.ts`
  (pure; the engine, snapshots and bots import them), with their tests;
- added two more ports beside `setGameRecorder`: `setSeatAvatarSource` (the
  engine read avatars from `profile/game.result`, which reads the user store) and
  `setDailySecretSource` in `bot.service.ts` (the daily secret comes from
  `process.env` through `node:crypto`). The server installs all three in
  `server/src/game/engine.ports.ts`, imported by the `game.engine`, `bot.service`
  and `bot.inprocess` re-exports, so no server path runs the engine without them;
- replaced the data folder `path.join(__dirname, '..', '..', 'data')` in five
  stores with `server/src/dataDir.ts`, which finds the folder holding
  `package.json`. The build now lands in `dist/server/src/…`, so counting up from
  `__dirname` would have pointed production at `dist/server/data` instead of the
  `/app/data` volume. `scripts/reset-password.js`, the load-test scripts and
  the Lighthouse CI seed step (`dist/server/src/db/seed.js`) follow the new
  `dist/` layout (the reset tool still reads older images, which a rollback
  brings back). `scripts/test-reset-password.sh` builds the server image from
  the repo root like compose does;
- read index-signature fields with brackets (`value['role']`) in the snapshot
  and settings parsers, because the client compiles shared code with
  `noPropertyAccessFromIndexSignature`. `shared/tsconfig.json` uses the client's
  strict flags, so `tsc -p shared` catches that.

### 2.5 Offline bots in the browser, on top of the move

The browser runs the **same singletons** the server runs: `gameEngine`,
`partyStore`, `BotService` and `InProcessHub`. Each browser tab holds exactly one
local party.

- **`LocalGameTransport`** (client, lazy chunk) implements the `GameTransport`
  interface that the game-room page would talk to. It is the same seam the socket
  service fills today.
  - Commands call `gameEngine.*` directly, with the local player's id.
  - State comes from `gameEngine.subscribe(…)` → `gameEngine.toPublicState(party, me)`,
    so the page renders the same public state it gets from the socket. Other
    seats' boards stay hidden, as now.
  - Bots join through `gameEngine.addBot` and play through `BotService` /
    `InProcessHub`, exactly as practice bots do on the server.
- **Identity:** the local player is `local-<uuid>` (kept in localStorage) with the
  cached display name or a typed name. Bot seats get the usual bot ids.
- **Persistence:** on every state change, debounced to about 300 ms, write
  `snapshotBody(party)` to `localStorage['bingo.offline.room.v1']`. On load,
  `parseRoomSnapshot(raw)` → `gameEngine.restoreParty(party)`, which is the same
  path the server uses after a restart. This survives a reload or the OS killing
  the tab mid-game. The key is removed when the game ends or is closed.
- **Results stay off the server:**
  - A bot game is *practice* (`isPracticeGame`), and `safeRecordGame` already
    returns early for practice games. So the engine never calls the recorder for
    offline bot games.
  - `LocalGameTransport` writes its own entry when it sees the party reach
    `finished`, to `localStorage['bingo.offline.history.v1']` (the last 50 games,
    marked `offline: true`: date, players, winner(s), calls).
  - In the browser, `setGameRecorder` is set to the same local writer. That only
    matters for phase 3 LAN games, which have no bots.
  - Nothing in `LocalGameTransport` calls `/api` or the socket. There is no
    upload path, so the server leaderboard and history can't be touched.
    An e2e test asserts that no `/api` or `/socket.io` request is made, as
    `lan-lab.spec.ts` does now.
- **God mode / suggestions** stay off offline (that needs the server worker and
  admin check). `setGodSuggestProvider(null)` is the default.
- **Entry point:** "Play with bots" on the home page, which works offline, plus
  a `navigator.onLine` hint. Phase 3 reuses the same transport seam:
  `LanHostTransport` = `LocalGameTransport` plus forwarding to the `LanLink`
  channels, and `LanGuestTransport` = intents over the channel, public state back.

### 2.5a What the offline-bots PR built

Branch `feature/offline-bots`:

- **The seam.** `client/src/app/core/game-transport.ts` is an abstract class
  whose default (`providedIn: 'root'`, `useExisting: SocketService`) is the
  socket, so every screen that is not offline is unchanged. The game room, the
  auto-start card and the room settings card inject `GameTransport`. It has
  three optional fields that only the offline transport sets: `offline`,
  `homeUrl` (where leaving the room goes) and `localPlayerId` (your seat).
- **Routes.** `/offline` is lazy (`loadChildren`) and provides
  `LocalGameTransport` as `GameTransport` for its two children: the offline
  page (`''`) and the same `GameRoomComponent` (`room/:code`). The engine,
  `partyStore` and `BotService` come in with that chunk only; the initial
  bundle does not grow.
- **Offline in the room.** With `offline` set, the room hides what needs the
  server: invites and the QR code, reactions, the connection banner, hints
  (the room is created with `hintsLocked`), TV, handing over host, the
  leaderboard and profile links, and turn alerts (the room menu never asks
  the server for push keys). Leaving goes back to `/offline`, and the
  game-over screen says the game stays on this device.
- **Storage** (`client/src/app/offline/offline-store.ts`). There are three
  localStorage keys:
  - `bingo.offline.player.v1` holds the `local-<uuid>` seat and the last name.
  - `bingo.offline.room.v1` holds the room. It is saved 300 ms after a change
    and on `pagehide`, restored through `parseRoomSnapshot` and
    `gameEngine.restoreParty`, and removed when the game ends or is closed.
  - `bingo.offline.history.v1` holds the last 50 finished games.

  A write the browser refuses is skipped and the game goes on.
- **Screen and buzz.** `GameEffectsService` reads the transport's state on
  `/offline/room/:code`, so the screen stays on and your turn buzzes as in a
  server game.
- **Entry points.** "Play with bots" is on the sign-in page and "Play with
  bots offline" is in the lobby. The offline page asks for a name (an
  account's own name is taken as it is; a typed one follows the guest name
  rules). It shows a hint when `navigator.onLine` is false, offers to resume
  a game in progress, and lists "Offline games".
- **Tests.**
  - Unit specs cover the store, the transport (commands, save and restore,
    history, leaving) and the room's offline gating.
  - `e2e/tests/offline-bots.spec.ts` plays a whole game signed out with every
    `/api`, `/socket.io` and other-site request refused, reloads mid-game,
    checks the history, and asserts that no request reached the server.

## 3. Offline identity

- **Signed-in users** keep their cached account in `localStorage`. The auth guard
  only checks that a token exists, so it works offline. Offline play uses the
  cached display name and the user id as a *claimed* identity. Nothing can verify
  it without the server, so it is a label, not a credential.
- **No account or token:** ask for a name (as the lab does), stored locally as a
  guest name.
- In a LAN game, the host gives each seat a random seat id at pairing. Names only
  need to be unique within the game; the host adds a suffix on clashes.

## 4. Results and history

Proposal: **offline games are unranked and do not sync to the server** by default.

- Without the server, the host could forge any result, and guests could claim any
  account. Syncing would let anyone farm wins.
- Each phone keeps an "Offline games" list locally (localStorage, §2.5): date, players and
  the winner. It is shown in history, marked as offline.
- Possible later option: when the host is back online, it may upload the game as
  "unverified" so it shows in everyone's history without counting toward stats.
  This is not needed for phases 2 and 3.

## 5. Host leaving, locked phones, reconnects, 2–8 players

- **Host leaves or locks the phone:** the host is the game. Guests see "The host's
  phone went to sleep or left. The game is paused." The host keeps the game state
  in memory and saves a snapshot after every call (localStorage; the server already
  has a snapshot format in `party/room.snapshot.ts` to reuse), so a reload
  doesn't lose the game. The app holds a screen wake lock while hosting (the lab
  does this already).
- **A guest drops** (lock screen, left the Wi-Fi): the host sees the seat as
  "Disconnected" within about 6 s (pings every 2 s), as the lab shows. The game
  rules already in place apply: the seat stays in and is auto-called for.
- **Reconnecting needs a new pairing.** A data channel can't be revived without
  exchanging new ICE credentials, and there is no signalling server. The host
  card for that seat offers "Re-pair" (the same two scans). The seat id is kept, so
  the guest gets their own board back. In tests, a 45-second pause between the
  two scans still connected, so scanning doesn't need to be rushed.
- **2–8 players** means up to 7 guests, which is 14 scans for a full table. That
  works, but it is slow. The lab caps at 3 guests to keep the spike small. The
  real feature allows 7, shows a live "3 of 7 joined" count, and lets the host
  start once at least 2 players are in. Phase 3 should measure the host phone's
  CPU and battery with 7 open channels; the expected load is small (a few
  messages per call).

### 5a What the hotspot PR built

Branch `feature/lan-play`:

- **The link.** `client/src/app/lan/` holds what the lab proved: `LanLink`
  (one negotiated data channel, a ping every 2 s, stale after 6 s without a
  pong, frames over 64 KiB dropped), the BL1O/BL1A signal codec and the QR
  helper. The lab now imports them from there.
- **The protocol** (`lan-protocol.ts`). A guest sends `hello {name, rejoin}`
  and `do {id, op, arg}`, where `op` is one of a fixed list of room actions
  (board, ready, start, call, restart, end, quit, leave, kick, settings) and
  each argument is checked. The host sends `welcome {seat, token, room}`,
  `state`, `notice`, `ack` and `bye {reason}`. Anything else is dropped.
- **The host** (`LanHostTransport`) is the bots transport
  (`LocalGameTransport`) plus phones. One instance serves all of `/offline`,
  because the engine has one set of listeners.
  - It runs each action as the seat of the link it came on, so a phone can't
    act for another seat. Host-only actions are refused by the engine as for
    any player who isn't host.
  - After each change it sends each phone `toPublicState(party, seat)`: the
    public players plus that phone's own board, never anyone else's.
  - It saves the room as for bots, plus `bingo.lan.host.v1` with each seat's
    token, so a reload of the host's page keeps every seat (each phone then
    pairs again).
  - Up to 7 phones. New seats only in setup; a phone that comes back with its
    seat's token gets that seat at any time. Name clashes get a suffix from
    the engine (`lan-` seats are account-style seats).
- **Drops.** A closed or stale link marks the seat disconnected through the
  engine's `handleDisconnect`, so the usual rules apply: in setup the seat
  goes after 30 s; in a game it shows as Away and is auto-called. The host
  touches each live seat every 2 s, so a restart doesn't drop a seat as idle.
  A kicked or dropped phone gets a `bye` and goes back to pairing with the
  reason.
- **The guest** (`LanGuestTransport`, `/offline/join`) runs no engine. It
  sends intents (8 s timeout), renders the state it is sent with the clock
  offset from `serverNow`, and keeps `bingo.lan.guest.v1` (seat and token) to
  rejoin. A guest whose page reloads lands back on pairing; once paired it
  is in its own seat with its own board.
- **Screens.** The offline page has "Play with friends nearby": *Host on
  this phone* (`/offline/host`) and *Join a phone* (`/offline/join`). Both
  list the steps (turn on the hotspot, join its Wi-Fi, pair).
  - The host adds phones one at a time. Each slot shows a QR code and a code
    to copy, then scans the reply.
  - The first "Add a phone" asks for the camera, for scanning and so Chrome
    puts real addresses in the codes (see "mDNS candidates").
  - The game room is the same page. The host gets a Phones button where
    others invite, and both sides get a strip when a link is lost, with a
    button back to pairing. Leaving as host closes the room on every phone.
- **God mode** stays off: nothing is uploaded or revealed.
- **Tests.**
  - Unit specs drive real `LanLink`s inside one browser:
    - the protocol;
    - the host: own view only, actions as own seat, a full game, drop and
      rejoin, host reload, late phone refused, kick and leave;
    - the guest: join, actions, lost link, rejoin, kicked, leaving.
  - `e2e/tests/lan-play.spec.ts` plays a whole game between two contexts with
    `/api` and `/socket.io` refused, and reloads the guest mid-game and
    pairs it back into its seat.

Not done yet:

- Only the host's phone keeps the game in its offline history.
- After a drop, the phone pairs again with the same two scans; nothing
  reconnects by itself.
- Not tested on real phones yet.

### 5b A 6×6 board offline and on a hotspot

Offline bot games and hotspot games run the shared engine, so the room
settings' **Board** choice (5×5 or 6×6) works there as online: the host picks
it in setup, every board is dealt again with 1 to 36, and six lines win. The
offline transport and a guest's `settings` message pass `boardSize` along for
the engine to check (the protocol only adds the key when it is sent); a 6×6
board's 36 cells are well inside the message cap of 64. Bots in the browser
arrange and play 6×6 boards like the server's bots do.

### 5c Speed mode offline and on a hotspot

Speed (10 s turns, fast bots) is a room setting like the board size, so it works
in offline bot games and on a hotspot too. The offline transport and a guest's
`settings` message pass `speed` along for the engine to check (the protocol only
adds the key when it is sent; a guest still cannot change settings, the host's
engine refuses it). The turn timer runs in the host's engine, so the 10 s
auto-call and the fast bots behave as online.

### 5d Blind mode offline and on a hotspot

**Blind mode** works the same way: the host turns it on in setup, the offline
transport and a guest's `settings` message pass `blind` along (the protocol's
allowlist adds the key only when it is sent), and the engine checks it. Each
phone already gets `toPublicState(party, itsSeat)`, so in a Blind game no phone
receives another seat's line count (teammates' aside) until the game ends.

### 5e Patterns offline and on a hotspot

**Patterns** travel the same road: the offline transport and a guest's
`settings` message pass `pattern` along (the allowlist adds it only when it is
sent), and the engine refuses anything but the known shapes. Offline bots read
the pattern from the public settings, lay their boards for it and play it.

## 6. Platform limits

| Topic | Android Chrome | iOS Safari |
| --- | --- | --- |
| Data channels | yes | yes (iOS 11+) |
| Backgrounding / lock screen | Background tab keeps the channel briefly; a locked screen can stop it within minutes | Page suspended within seconds of switching app or locking: the **channel closes** |
| Mitigation | Screen wake lock while in a game | Screen wake lock (Safari 16.4+; in a home-screen app since iOS 18.4). Tell players to keep the app open. Re-pair if it drops |
| mDNS hostnames | Resolves when multicast is allowed | Same. Real IPs once the camera is allowed |
| Hotspot | Hotspot clients can usually reach each other. The host phone can be the hotspot | iPhone Personal Hotspot gives `172.20.10.x` to clients, which can reach each other |
| Networks that block peers | Public, guest and hotel Wi-Fi often isolate clients: **no link**. Use a phone hotspot | Same |
| Camera offline | Works: permission needs no network, and an offline page from the SW is still a secure context | Works; a home-screen app may ask for camera permission again on each launch |
| Offline app shell | SW cache persists | Safari evicts site data after 7 days without a visit, **unless installed to the home screen**. The game should tell iOS users to install the app |

Not yet tested on real devices; the rows above come from the platforms'
documented behaviour. The owner's two-phone test with `/lab/lan` is the next step.

## 7. App shell offline (service worker)

`client/ngsw-config.json` prefetches `index.html`, the manifest, the favicon, every
`*.css` and `*.js` at the root (including every lazy chunk: the QR code drawing,
the scanner and jsQR) and the fonts. Navigations fall back to `index.html`
(except `/api` and `/socket.io`). **No gaps found:**
`e2e/tests/offline-shell.spec.ts` serves the production build, lets the worker
install and cache the shell, then cuts the network. It shows that the home page,
the sign-in page and `/lab/lan` all open, and that the lab draws its QR code
offline. UI icons are an inline SVG sprite in `index.html`, so they are always
there. Only the PWA app icons (`/icons/*.png`, used for install and splash) are
cached lazily, which is harmless offline.

A second test covers a phone that has internet while our server is down: every
request gets an error page, and the saved app must still open, reload and open
again (`client/public/sw.js`).

## 8. The lab (`/lab/lan`)

The page is not linked from anywhere. It is built for two or more real phones:

1. Each phone opens the app once online (or installs it), then can go offline.
2. Type a name, then either **Host a game** or **Join a game**.
3. Host: allow the camera, show the code for player 1, and scan the reply.
   Guest: scan the host's code, and the phone shows a reply code for the host.
4. Once connected, everyone sees the players, a shared counter, a chat and the
   round-trip time (`Connected · 12 ms`).

For desktop testing, every code can also be copied and pasted ("Pair by copy and
paste"). Each step says what to do next, and errors explain what went wrong, for
example a wrong code, a damaged code, no shared network, or a dropped link.
"Technical details" shows the code size and QR version.

## 9. Tests

- `client/src/app/lab/lan/signal-codec.spec.ts`:
  - base45 against the RFC 9285 vectors;
  - Chrome, mDNS and Firefox-style SDPs: the essentials and a byte-exact pack round trip;
  - IPv6 parsing;
  - paste damage (line breaks and spaces) and checksum failures;
  - every error type;
  - a rebuilt SDP that Chrome accepts.
- `client/src/app/lab/lan/lan-session.spec.ts`:
  - message validation and caps;
  - real host and guests over real data channels in Karma: pairing, counter, chat, RTT;
  - the 3-guest cap, drop detection, and refusing a second reply for the same seat.
- `qr-scanner-dialog.component.spec.ts`: the scanner's new "scan for other codes"
  mode, used by the lab (custom wording, closes with the value, never navigates).
- `e2e/tests/lan-lab.spec.ts`, desktop project:
  - a host and 3 guests in four browser contexts, with all HTTP blocked after load;
  - pairing by pasted codes, counter, chat, RTT;
  - a guest closing → "Disconnected", then a seat frees up;
  - error messages, and a reply scanned 45 s later still connecting.
- `e2e/tests/offline-shell.spec.ts`, desktop project: the production build opens
  offline from the service worker. It is skipped if `client/dist` hasn't been
  built.

**Headless WebRTC note.** No Chromium flags are needed: loopback data channels
work over mDNS candidates in headless Chromium. But Playwright's
`context.setOffline(true)` (DevTools network emulation) **also blocks WebRTC
UDP**, even on loopback and even with real IPs. So "offline" in the LAN test means
every HTTP request is aborted with `context.route('**/*', …)`. The test then
asserts that nothing tried to reach the API, the socket or another origin. The
offline-shell test does use `setOffline`, since it only needs HTTP blocked.

## 10. Phased plan and go / no-go

- **Phase 2: shared engine + offline bots on one device. GO.** Two PRs, after the
  engine-touching branches (series, daily, replay-coach, fair hints) merge:
  1. **The move PR** (§2.2–2.4): pure moves, 3 one-line crypto changes, a
     `setGameRecorder` port, the guest.identity split, plus the build and Docker
     wiring. About half a day. It is low-risk because the server tests run
     unchanged against the moved code.
  2. **The offline-bots PR** (§2.5): a `GameTransport` seam in the game-room page,
     `LocalGameTransport`, localStorage persistence and history, and a "Play with
     bots" entry that works offline. About 2 days.
- **Phase 3: LAN multiplayer. GO, on one condition:** a two-phone check with
  `/lab/lan` on an Android hotspot and an iPhone Personal Hotspot (pairing,
  latency, lock-screen behaviour). If that passes, build `LanHostTransport` /
  `LanGuestTransport` on the lab's `LanLink` and codec. Also needed: seat
  re-pairing, the host snapshot, and up to 7 guests. Estimate: 3–4 days after
  phase 2.

  Built on `feature/lan-play` (§5a). The owner skipped the two-phone check
  and tests the finished flow on real phones instead.

  The main risks are networks that isolate clients (mitigation: a hotspot) and iOS
  suspending the page (mitigation: wake lock, re-pair). Neither blocks the
  feature, but both need clear wording in the UI.

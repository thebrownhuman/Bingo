# Bingo Party

Real-time multiplayer Bingo for a room full of phones — played on the LAN or over the
internet at `https://<your-domain>/bingo/`. Angular 18 + Kendo UI client (`client/`),
Node/Express/Socket.IO server (`server/`), one JSON file per user in a Docker volume.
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
- **Host controls:** the host can kick a player (mid-game that counts as the player
  quitting) and can **End game** at any time: everyone goes back to setup with no winner
  and nothing written to anyone's game history.
- **Dropped connections:** a player who loses connection has a 30 s grace to come back.
  In setup a lapsed grace removes them from the room. Mid-game they're marked **away**
  instead: they keep their board and their turn, their turns are auto-called after about
  1.5 s, they can still win, and coming back clears it. An away host hands the host role
  to someone still connected. Only quitting or being kicked can leave one player to win
  by default. If nobody is connected for 5 minutes the game is closed with no history.
- **Accounts** are created by an admin in the admin panel (there is no public sign-up).
- **Remember me** on the login page asks the server for a **30-day session token**
  instead of the default 12-hour one. No password is ever stored on the device; older
  builds that saved the password in `localStorage` have it wiped on startup.

## Local development

**Backend** (Node 22+):

```bash
cd server
npm install
npm run seed   # DEV ONLY — creates demo accounts, prints their passwords once
npm run dev    # http://localhost:3000
```

**Frontend**:

```bash
cd client
npm install
npm start      # http://localhost:4200
```

> **`npm run seed` is for local development only.** It creates an `admin`
> super-admin and `player1`–`player4`. Passwords come from `SEED_ADMIN_PASSWORD`
> and `SEED_PLAYER_PASSWORD` (10+ characters) when set; otherwise each account gets
> a random password that is **printed once** — save it. There are no built-in
> defaults. The seed refuses to run with `NODE_ENV=production` unless you pass
> `npm run seed -- --force`.

Tests: `cd server && npm test` (Vitest). CI (`.github/workflows/ci.yml`) runs the
server typecheck + tests and the client production build on every push and PR.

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
- Failed logins are limited to 10 per IP + username per 15 minutes and 20 per
  username per hour (from any IP). Wrong current-password attempts on change-password
  count toward the same limits.

#### Kendo UI license

Put the Telerik license key in `telerik-license.txt` at the repo root (gitignored, never
commit it). Compose passes it to the client build as a **BuildKit secret**
(`build.secrets: telerik_license`), so it is mounted only during `kendo-ui-license
activate` and never stored in an image layer. Without the file the build fails at the
compose level; with an empty file it builds but every visitor sees Kendo's license banner.

For CI, add the key as the GitHub Actions secret **`TELERIK_LICENSE`**
(Settings → Secrets and variables → Actions). Without it the client job still builds,
unlicensed, with a warning.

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
sign in as the seeded super-admin, **change its password and delete the demo player
accounts**, then copy the resulting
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

`scripts/backup-data.sh [dir] [keep]` tars the `bingo-data` volume to
`bingo-data-YYYYmmdd-HHMMSS.tar.gz` (default `./backups`, keeps the newest 14) using a
read-only mount, so the game can keep running. Windows: `scripts/backup-data.ps1`.

```cron
# daily at 03:30, keep two weeks
30 3 * * * cd /opt/bingo && ./scripts/backup-data.sh /var/backups/bingo 14 >> /var/log/bingo-backup.log 2>&1
```

The restore steps are in the script header. Copy backups off the host too.

### 5. Behind Cloudflare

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

## Implementation notes

The UI is built entirely on **Kendo UI for Angular** (a commercial Telerik license is
activated at build time from the gitignored `telerik-license.txt` at the repo root — see
[Kendo license](#kendo-ui-license)): Card, Avatar, Chip/ChipList, Button, TextBox + FloatingLabel, ProgressBar,
Loader, Dialog (game-over modal), and NotificationService (toasts on turn-change,
number-called, and errors). Brand colors/radius/font are applied via a Sass variable
override in `client/src/theme.scss` (Kendo's own `!default` variables — `$primary`,
`$success`, `$error`, `$border-radius`, `$font-family` — overridden before importing
the theme), not CSS custom properties, since this Kendo theme generation compiles
color into static class rules rather than exposing runtime CSS variables.

**Kendo version note:** the newest component packages (v21) only pair correctly with
the theme's `next`-tagged prerelease line (`@progress/kendo-theme-default@5.0.0-beta.x`)
— the "latest" stable theme tag (14.5.0) is generation-locked to older component
majors and silently fails to apply colors (right CSS loads, wrong class names) if
mixed with v21 components. If Kendo pushes a stable v5 theme release, bump
`client/package.json`'s pin off `next` and re-verify buttons/chips pick up brand colors.

### Dark mode

Toggle button top-right on every screen (`client/src/app/core/theme.service.ts`),
persisted to `localStorage` (`bingo-party-theme`) and applied before Angular even
bootstraps (inline script in `client/src/index.html`) so there's no light-mode flash
on reload. Because Kendo's theme generation compiles colors into static classes
rather than runtime CSS variables (see above), dark mode isn't a variable flip — it's
a **second, fully separate compiled theme** (`client/src/theme-dark.scss`, near-black
surfaces inspired by Apple Music's dark sign-in modal, same brand indigo/emerald
accents as light mode) built as its own non-injected CSS bundle and swapped in via two
mutually-exclusive `<link>` tags (`#light-theme-link` / `#dark-theme-link`) — enabling
one always disables the other, since both target identical Kendo class names and would
otherwise conflict. Non-Kendo chrome (our own `--surface`/`--on-surface`/etc. tokens in
`styles.css`) flips via a `:root[data-theme='dark']` block, toggled on `<html>` at the
same time.

## Deviations from the original architecture doc (worth knowing)

- **User storage is a JSON file** (`server/src/db/userStore.ts`), not SQLite — avoids
  native module build tooling on Windows. Fine at this scale (a handful of
  accounts); swap in SQLite later if that ever matters.
- **Board arrangement uses tap-to-select-then-place**, not native drag-and-drop (tap a
  number, tap a cell to place it; tap two filled cells to swap; double-tap to return to
  tray). Kendo's Sortable component doesn't cleanly model a fixed 25-slot grid with
  holes, so this was kept as a reliable custom interaction instead of forcing it.


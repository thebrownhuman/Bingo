# Bingo Party on a phone

Bingo Party is a web app that can be added to a phone's home screen. It then
opens full screen from its own icon, like an installed app, with no app store
and nothing to download.

## Adding it to the home screen

**Android (Chrome, Edge, Samsung Internet)**

1. Open the Bingo Party link and sign in.
2. Tap **Install app** on the lobby card "Play it like an app".
   If the card is not there, use the browser menu (⋮) → **Install app** or
   **Add to Home screen**.

**iPhone and iPad**

No iOS browser offers a one-tap install, so the lobby shows the steps for the
browser in use until the hint is dismissed (×):

- Safari: **Share** (on iOS 26 it sits behind the ••• button), then **Add to Home Screen**.
- Chrome: the **Share** icon in the address bar, then **Add to Home Screen**.
- Firefox: the **Share** icon in the address bar (or the menu, then Share), then **Add to Home Screen**.
- Edge: the ••• menu at the bottom, then **Share**, then **Add to Home Screen**.
- In-app browsers (Instagram, Facebook, the Google app, …): open the page in Safari first.

Both the card and the hint are hidden once the app runs from the home screen.

The browser only offers installing when the site is served over HTTPS (or
from `localhost`); a plain `http://` address on the local network can still be
used in the browser, but it will not install.

## What it does on the phone

| Feature | Where | Notes |
| --- | --- | --- |
| Sounds | All browsers | Number called, your turn, line, win/lose, someone joins your room. Synthesized in the browser from ZzFX presets, no audio files. On by default; the room menu's **Sounds** toggle turns them off (remembered on the device). Phones only allow sound after the first tap on the page. |
| Vibration | Android | A buzz when your turn comes up and a short rhythm when you win. On by default; the room menu's **Vibration** toggle, next to Sounds, turns it off (remembered on the device, apart from the sound setting). iPhone Safari has no vibration API, so it never vibrates and the toggle is hidden. |
| Voice | Browsers with speech (Chrome, Edge, Safari) | Says each called number aloud ("17"); a new call cuts off the last one. Uses the phone's own text-to-speech, preferring an English voice at a natural rate. Off by default; the room menu's **Voice** toggle turns it on (remembered on the device, apart from Sounds and Vibration). iPhone Safari only speaks after a tap; the first tap on the page unlocks it even while Voice is off, so turning it on mid-game speaks at once. Hidden where the browser cannot speak. |
| Win confetti | All browsers | A big burst for the winner (each co-winner too), a light puff for everyone else. Drawn on the page's own canvas. With reduced motion turned on in the phone's settings it is skipped, and still paper pieces show instead. |
| Screen stays on | Chrome/Edge on Android, Safari 16.4+ on iPhone | While a game is in progress on screen. Released when the game ends or you leave the room. If the browser refuses (battery saver), the screen sleeps as usual. |
| Offline | All browsers with service workers | The app shell, fonts and icons are cached, so the app opens without a network and says "You're offline". Playing needs the server, so the board comes back once the connection does; turns missed meanwhile are called for you. |
| Updates | All browsers with service workers | A new version is downloaded in the background and a **New version available — Reload** toast appears. It never reloads by itself, and it waits until a game in progress and its results are off the screen. |

## How it is built

- `client/public/manifest.webmanifest`: name, `/bingo/` start URL and scope,
  standalone display, Tabletop colours, icons (any + maskable).
- Icons come from `client/scripts/make-icons.mjs` (`node scripts/make-icons.mjs`
  in `client/`): one red ball mark, rasterized to the PNG sizes, the favicon
  and an SVG. Nothing is downloaded.
- Service worker: `@angular/service-worker`, production builds only
  (`client/ngsw-config.json`). It never caches `/bingo/api/` or
  `/bingo/socket.io/`. Its `navigationUrls` are matched against the path
  inside the worker's scope (`/login`, not `/bingo/login`), so they are
  written without `/bingo`. The registered file is `client/public/sw.js`:
  Angular's `ngsw-worker.js` plus one rule. When the server is down but
  Cloudflare still answers with an error page, it counts as "offline", so the
  saved app keeps opening.
- nginx serves `sw.js`, `ngsw-worker.js`, `ngsw.json` and the manifest with
  `Cache-Control: no-cache` (the manifest as `application/manifest+json`), so
  updates are seen at once. The CSP adds only `worker-src 'self'` and
  `manifest-src 'self'`.
- Sounds: `sound.service.ts` plays ZzFX presets (`zzfx.ts`, the ZzFX Micro
  sample builder by Frank Force, MIT) through its own `AudioContext`, made on
  first use and unlocked by the first tap. Each sound is rendered once and kept.
- Voice: `voice.service.ts`, the browser's `speechSynthesis`, no library. Off
  until the player turns it on; the game room then says each new call.
- Confetti: `confetti.service.ts` loads canvas-confetti (ISC) only at game over,
  in its own chunk, and draws on the game-over screen's canvas with
  `useWorker: false`: its worker would come from a `blob:` URL, which
  `worker-src 'self'` blocks. The e2e win test plays under the production CSP
  (`e2e/support/csp.ts`) and fails on any violation.
- Phone features live in `client/src/app/core/`: `install-prompt.service.ts`,
  `haptics.service.ts`, `wake-lock.service.ts`, `network.service.ts`,
  `app-update.service.ts`, `voice.service.ts`, and `game-effects.service.ts`,
  which watches the room state and drives the wake lock, vibration and join
  chime.

## Trying it locally

```powershell
docker compose up -d --build
```

Then open `http://localhost:4011/bingo/`. `localhost` counts as a secure
origin, so the service worker and the install prompt work there on a desktop
browser. To install on a real phone, serve the app over HTTPS.

## Limits

- iPhone: no install button (Apple offers none), no vibration.
- Sound, voice and vibration need one tap on the page first; this is a browser rule.
- Voice uses the phone's installed text-to-speech voices; with none installed
  it stays silent.
- The service worker is off under `ng serve`; use a production build to try it.

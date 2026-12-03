# Spec: Android app for Google Play

Status: draft for owner review. Scope: analysis and plan only, no code changed.

## 1. Approach decision

| Option | Code reuse | Effort | Play policy risk | LAN / offline | Verdict |
|---|---|---|---|---|---|
| (a) Capacitor wrapping Angular build | ~95% (whole `client/`) | 1-2 weeks to first AAB | Low-medium (must be more than a website: native shell, back button, safe areas, optional push) | Works: configurable server URL, cleartext config, native plugins | **Recommended** |
| (b) TWA / Bubblewrap of deployed PWA | 100% | 2-3 days | Medium (Play dislikes thin web wrappers; needs Digital Asset Links on the domain) | Poor: HTTPS only, no cleartext, so no LAN hosting; app is dead if Cloudflare site is down; no secure storage; no custom server URL | Rejected |
| (c) Native rewrite (Kotlin/Flutter/RN) | 0% (Kendo UI is Angular only; all UI + socket logic rewritten) | 6-10 weeks | Lowest | Full control | Rejected: cost far exceeds benefit for a board game UI |

Reasoning: the app is a LAN-first game, so "server address" must be user-configurable, which TWA cannot do. Capacitor keeps the Angular 18 + Kendo UI code, gives secure storage, App Links, push and lifecycle events as plugins, and ships a real native shell. Caveat: Kendo is licensed per developer for web; bundling it inside a WebView app is still the same web distribution, but confirm in the Telerik license terms (owner action, see section 5).

Note: README/architecture describe "Local-LAN" play. Store users will not have a LAN server, so default server must be the public Cloudflare deploy; LAN host is the advanced option.

## 2. Blockers and required changes (Capacitor)

| # | Area | Finding | Fix | Files |
|---|---|---|---|---|
| B1 | Server URL | `serverUrl()` returns `document.baseURI` minus trailing slash; `socket.service.ts` line 41 uses `io(window.location.origin, ...)`. Inside Capacitor the origin is `https://localhost` (Android) so REST and socket both hit the wrong host. `<base href="/bingo/">` in `index.html` also affects asset paths. | Add `ServerConfigService` (signal): resolution order = user-saved address (Capacitor Preferences) > build-time `environment.serverOrigin` > `window.location.origin` (web keeps current same-origin behaviour). Expose `apiBase()` and `socketOrigin()`. Replace all `serverUrl()` call sites and `io(...)` origin. Add "Server" field on login screen (default public URL, "Use LAN host" option, validates via `GET /bingo/api/health` or similar). Keep `SOCKET_IO_PATH` as is, it is path only. | `core/server.config.ts`, `core/socket.service.ts`, `auth.service.ts`, `admin.service.ts`, `player-profile.service.ts`, login page, new `src/environments/*` |
| B2 | Base href / build | Native build must serve assets from `/`, web build from `/bingo/`. | Separate Angular configuration `android` with `--base-href /` (or `./`); web build unchanged. `capacitor.config.ts` `webDir: dist/client/browser`. | `angular.json`, `package.json` scripts, `capacitor.config.ts` |
| B3 | Socket.IO | `transports: ['websocket']` and path `/bingo/socket.io` are fine in a WebView (WebSocket supported; nginx already sends Upgrade headers). Keep both. | None, but test through Cloudflare (WebSockets are supported on free plan). Add `reconnection` tuning (see B6). | `socket.service.ts` |
| B4 | CORS | Server uses `cors()` (allow all) and socket.io `origin: '*'`, so `https://localhost` origin is accepted already. REST auth is bearer token, not cookies, so no credentialed CORS issue. | No change required for function. Hardening (optional): allow-list `https://localhost`, `capacitor://localhost`, the public origin. Set Capacitor `server.androidScheme: 'https'` (default) to avoid mixed content when talking to https server. | `server/src/index.ts` (optional) |
| B5 | Cleartext LAN | Android 9+ blocks `http://` by default; LAN hosts (`http://192.168.x.x:4011/bingo/`) will fail. Also an https page (`https://localhost`) calling `http://` LAN is blocked as mixed content. | Set `androidScheme: 'http'` ONLY if LAN is a supported feature, plus `android:usesCleartextTraffic="true"` (or a `network_security_config.xml` with cleartext permitted for private ranges only; domain-config cannot do CIDR, so either permit cleartext globally with in-app warning, or accept the global flag). Alternative that keeps Play security reviewers happy: ship two flavors (`play` = https only, `lan` = sideload APK). **Decision D2.** Use Capacitor's native HTTP plugin (`CapacitorHttp`) to bypass mixed-content for REST; the WebSocket still needs cleartext allowed. | `android/app/src/main/AndroidManifest.xml`, `res/xml/network_security_config.xml`, `capacitor.config.ts` |
| B6 | Heartbeat when backgrounded | Server marks a player disconnected after 6 s without ping (`HEARTBEAT_TIMEOUT_MS`), then auto-quits after 30 s (`DISCONNECT_GRACE_MS`). Client pings every 2 s via `setInterval` in `game-room.component.ts`. Android throttles or suspends WebView JS in the background within seconds, so a brief app switch shows "away" and a lengthy one (>30 s) removes the player. | (1) Use `@capacitor/app` `appStateChange`: on resume immediately send heartbeat and reconnect socket if dropped (existing `visibilitychange` handler partly covers this; verify it fires in WebView). (2) Server: raise grace for mobile clients (e.g. client sends `platform: 'android'` in socket auth, grace 120 s, heartbeat timeout 20 s), since backgrounding is normal on phones. (3) Do not run a foreground service for a board game. (4) Optional FCM push "your turn" for backgrounded players (B10). Session resume (`party:resume`) already exists, so rejoin after eviction is possible. | `game-room.component.ts`, `socket.service.ts`, `server/src/game/game.engine.ts`, `server/src/socket/socket.ts` |
| B7 | Credentials | "Remember me" stores `{username, password}` plaintext in `localStorage` (`auth.service.ts`, `REMEMBER_KEY`). Google may flag insecure credential storage in review and it is poor practice. Token is also in localStorage. | Replace remembered password with long-lived token: server issues a refresh token (or longer-lived JWT); store in Android Keystore via `@capacitor-community/secure-storage` (or `capacitor-secure-storage-plugin`); fallback to localStorage on web. Auto-login uses token, not password. Migrate: delete `bingo-party-remember` on first run. Needs a small server endpoint (`/api/auth/refresh`). | `auth.service.ts`, login page, `server/src/` auth routes |
| B8 | Back button | Hardware/gesture back would exit the app or pop wrong routes mid-game. | `@capacitor/app` `backButton` listener: in game room show "Leave party?" Kendo dialog; on root screens double-back to exit. | `app.component.ts`, `game-room.component.ts` |
| B9 | Status bar / safe area | Target API 35+ forces edge-to-edge; content draws under status/nav bars. | `@capacitor/status-bar` (style matches theme service), CSS `env(safe-area-inset-*)` padding, `viewport-fit=cover` in `index.html`. Test dark/light via `ThemeService`. Splash screen via `@capacitor/splash-screen`. Lock portrait if layout requires. | `index.html`, global styles, `theme.service.ts` |
| B10 | Deep links / push (optional) | Room codes are shared manually today. | App Links `https://<domain>/bingo/join/ABCD` with `assetlinks.json` on the domain (nginx must serve `/.well-known/assetlinks.json`, Cloudflare must not rewrite it) plus custom scheme `bingo://join/ABCD` fallback. `@capacitor/app` `appUrlOpen` routes to join page. Push: `@capacitor/push-notifications` + FCM, needs Firebase project, server token registry and `firebase-admin`; Android 13+ POST_NOTIFICATIONS runtime permission. Share button via `@capacitor/share`. | `app.routes.ts`, `app.component.ts`, nginx, server |
| B11 | Kendo license | `client/Dockerfile` runs `npx kendo-ui-license activate` using `telerik-license.txt`. Android build is a separate pipeline and would show the "License key missing" banner. | Run the same activation before `ng build --configuration android` locally or in CI using env var `TELERIK_LICENSE` (secret), never commit the key. Do not put the license file in the Android project. | build script / CI workflow |
| B12 | Offline | Game is online-only. | Show offline/"cannot reach server" screen using `@capacitor/network`; no service worker needed. | new component |
| B13 | Accounts | Accounts appear admin-seeded (`seed.ts`, `userStore.ts`); no public sign-up route found in the quick check. | If no self-service sign-up, Play account-deletion policy likely not triggered, but verify. If sign-up is added, an in-app and web account deletion path is mandatory. Reviewers need a working test login: put a demo account in the Play Console App access section. | Play Console |

## 3. Play Store requirements checklist

| Item | Detail | Source |
|---|---|---|
| Developer account | $25 one-time fee, identity verification; choose Personal vs Organization (see D1) | https://support.google.com/googleplay/android-developer/answer/6112435 |
| Closed test gate | Personal accounts created after 13 Nov 2023: closed test with at least 12 testers opted in continuously for 14 days before applying for production. Organization accounts exempt. Third-party sources claim the count was reduced from 20 to 12; Google's page is the authority. | https://support.google.com/googleplay/android-developer/answer/14151465 |
| Target API | New apps and updates must target Android 16 (API 36) or higher from 31 Aug 2026 (already in force today, 2026-12-03). Capacitor version used must support compileSdk/targetSdk 36 (Capacitor 7+/8 with AGP 8.9.1+, JDK 21; verify at install time). | https://support.google.com/googleplay/android-developer/answer/11926878 |
| Signed AAB | Upload Android App Bundle (not APK). Enroll in Play App Signing; keep the upload key (keystore + passwords) backed up offline. | https://developer.android.com/studio/publish/app-signing |
| Privacy policy | Public URL required (app collects username, password, gameplay data, possibly push token and IP). Host e.g. `https://<domain>/bingo/privacy`. | Play Console policy |
| Data safety form | Declare: personal info (username), app activity (game data), device or other IDs (FCM token if used); data encrypted in transit (only if https; LAN http means answer carefully); account deletion answer. | https://support.google.com/googleplay/android-developer/answer/10787469 |
| Content rating | IARC questionnaire (expect Everyone; check whether chat or user-generated content exists, player names are user-generated). | Play Console |
| App access | Provide demo credentials (admin-created test user). | Play Console |
| Ads / target audience | Declare no ads; target audience 13+ or 18+ to avoid Families policy obligations. | Play Console |
| Store listing | App name, short description (80 chars), full description (4000), icon 512x512 PNG, feature graphic 1024x500, 2-8 phone screenshots (min 320 px, 16:9 or 9:16), optional tablet screenshots. Reuse `stitch_bingo_party_mobile_app/` designs for assets. | https://support.google.com/googleplay/android-developer/answer/9866151 |
| Other | Contact email, category (Games > Board or Casual), Cloudflare/domain TLS valid, not-a-gambling declaration (no real-money play). | Play Console |

## 4. Phased plan

| Phase | Tasks | Files touched | Effort |
|---|---|---|---|
| P0 Decisions and prerequisites | Owner answers D1-D5; confirm Telerik license terms; install Android Studio, JDK 21. | none | 0.5 day (owner) |
| P1 Server URL abstraction | `ServerConfigService`, environments, replace `serverUrl()` and `io()` origin, login "Server" field, health check. Web behaviour unchanged. Unit tests first (TDD). | `core/server.config.ts`, `socket.service.ts`, auth/admin/profile services, login page, `environments/` | 1 day |
| P2 Capacitor shell | Add Capacitor deps (owner approves install), `capacitor.config.ts`, `android` Angular configuration with base-href `/`, `cap add android`, icons/splash, status bar, safe areas, back button, app-state handling. Run on emulator and real phone against public deploy. | `package.json`, `angular.json`, `index.html`, global styles, `app.component.ts`, new `android/` | 2-3 days |
| P3 Reliability and security | Heartbeat/backgrounding fix incl. server grace tuning, reconnect on resume, secure token storage and refresh endpoint, remove plaintext password, offline screen. Server tests for grace logic. | `game-room.component.ts`, `socket.service.ts`, `auth.service.ts`, `server/src/game/game.engine.ts`, `server/src/socket/socket.ts`, server auth routes | 2-3 days |
| P4 LAN support (if D2 = yes) | Cleartext config, LAN address entry UX, mixed-content handling, optional separate sideload flavor. | manifest, `network_security_config.xml`, `capacitor.config.ts` | 1 day |
| P5 Deep links and share | App Links, `assetlinks.json` via nginx, `bingo://` scheme, join route, share button. | `app.routes.ts`, `client/nginx.conf`, manifest | 1 day |
| P6 Push (optional, defer to v1.1) | Firebase project, FCM plugin, token registry, "your turn" push, permission prompt. | server + client + manifest | 2-3 days |
| P7 Release engineering | Privacy page, release signing config, build script with Kendo license env var, versionCode scheme, AAB build, internal testing track. | `android/app/build.gradle`, CI, privacy route, nginx | 1-2 days |
| P8 Play Console and closed test | Store listing, Data safety, content rating, app access, upload AAB to closed test, recruit 12 testers, 14 continuous days, apply for production, respond to review. | none (Play Console) | 2 days work + 14+ days wait + review days |

Total engineering: roughly 8-12 working days without push; calendar time about 4-5 weeks because of the closed-test wait (personal account).

## 5. Owner-only actions (Claude must not do these)

- Create the Google Play developer account, pay the $25 fee, complete identity verification.
- Create and safeguard the upload keystore and passwords (back up offline, never commit; losing it needs a Play reset request).
- Create Firebase project and `google-services.json` (if push).
- Enter store listing, Data safety, content rating, privacy policy URL, accept Play policies and terms, press publish/submit.
- Recruit the 12 closed-test testers (friends, with Gmail accounts) and keep them opted in 14 days.
- Provide the Telerik license key as a CI/local secret and confirm license terms permit app-store distribution.
- Approve installing packages (Capacitor, plugins) and Android Studio/SDK on the machine.

## 6. Decisions needed from the owner

| ID | Decision | Options / default |
|---|---|---|
| D1 | Account type | Personal (cheaper, 12-tester/14-day gate) vs Organization (needs D-U-N-S, exempt from gate). Default: personal. |
| D2 | LAN play inside the Play build | (i) Public server only in Play build, LAN via sideloaded APK flavor (recommended, simplest policy story); (ii) one build allowing cleartext. |
| D3 | Public server | Confirm `https://shivanshmishra.in/bingo/` as the default server and that it stays up and is acceptable as a long-term production backend (rate limiting, abuse, account provisioning since accounts are admin-seeded). |
| D4 | Account model | Keep admin-provisioned accounts (reviewers use a demo account) or add self sign-up (then account deletion and email/recovery are needed). |
| D5 | Push notifications | v1 or later (default: later). |
| D6 | App identity | Package name (permanent, e.g. `in.shivanshmishra.bingoparty`), app name, icon/feature graphic. |
| D7 | Free, no ads, no IAP | Confirm. |

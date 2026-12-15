# Passkeys and "Sign in with Google"

Two more ways to sign in to an **existing** account. Passwords keep working as
before, and accounts are still made only by an admin. Neither way creates an
account.

- **Passkeys** (WebAuthn): sign in with the device's fingerprint, face or screen
  lock, with no username to type.
- **Google**: sign in with a Google account that the player linked from their
  profile first.

Both end in the same session a password gives: the same token, "remember me",
"sign out everywhere", and the forced password change after an admin reset.

## For players

**Add a passkey:** sign in with your password, open **Profile** (your own), and
under **Sign-in methods** name the passkey (for example "Phone") and press **Add
passkey**. The browser asks for your fingerprint, face or PIN. You can add up to 10
passkeys, one per device or password manager, and remove any of them there.

**Sign in with a passkey:** on the sign-in screen, press **Passkey**, or tap the
username field and pick your passkey from the suggestions (Chrome, Edge and Safari
offer it there).

**Link Google:** under **Sign-in methods** press **Link Google**, then choose your
Google account. From then on **Google** on the sign-in screen signs you in. Its
email address must be verified at Google. One Google account per player, and a
Google account can be linked to only one player. **Unlink** removes it.

A Google account no one has linked gets: "No account is linked to this Google
account. Sign in with your password, then link Google from your profile."

You can't remove your last way to sign in (for example unlinking Google from an
account that has no password and no passkeys).

## How passkeys behave across devices

- A passkey belongs to this site's name (its **RP ID**: `bingo.shivanshmishra.in`
  in production). It works only on that site, so it can't be phished by a
  look-alike site.
- **Synced passkeys** are saved in a password manager that syncs: iCloud Keychain
  (iPhone, iPad, Mac), Google Password Manager (Android, Chrome), Windows Hello on
  recent Windows 11 with a Microsoft account, 1Password, Bitwarden and so on. One
  passkey then works on every device signed in to that manager. The profile shows
  "synced" in that case.
- **Device-bound passkeys** (older Windows Hello, a security key) stay on that one
  device. Add one per device.
- **A device without the passkey** (a friend's laptop, the TV): press **Passkey**
  and choose "use a phone or tablet". The browser shows a QR code; scan it with the
  phone that has the passkey (Bluetooth must be on, on both).
- Removing a passkey from the profile stops it signing in here at once. The device
  may still list it; delete it there too (for example Settings → Passwords).
- An admin password reset removes all of that player's passkeys and their Google
  link, so a stolen device or Google account doesn't keep a way in. The player adds
  them again after choosing a new password.
- Changing the site's address (or `WEBAUTHN_RP_ID`) makes every existing passkey
  stop working. Players then sign in with a password and add passkeys again.

## Server settings (NUC `.env`)

The settings go in the `.env` file **next to `docker-compose.yml`** on the host
(`~/apps/bingo/.env` on the NUC), never in the repo. `docker-compose.yml` passes them
to the server. `.env` is copied across deploys, so this is a one-time step.

```bash
ssh homelab
cd ~/apps/bingo
nano .env      # add the lines below
docker compose -p bingo up -d --wait          # recreates the server with them
docker compose -p bingo logs server | grep sign-in   # shows on/off for each
curl -s https://bingo.shivanshmishra.in/bingo/api/sign-in/methods   # {"passkeys":true,"google":true}
```

| Name | Value | Needed for |
| --- | --- | --- |
| `PUBLIC_URL` | `https://bingo.shivanshmishra.in/bingo` (exactly as players open the app, no trailing slash) | passkeys and Google |
| `GOOGLE_CLIENT_ID` | the OAuth client's ID (`….apps.googleusercontent.com`) | Google |
| `GOOGLE_CLIENT_SECRET` | the OAuth client's secret | Google |
| `WEBAUTHN_RP_ID` | leave empty (only for using a parent domain such as `shivanshmishra.in`) | optional |

- With `PUBLIC_URL` empty in production, passkeys and Google are both **off**, and
  the buttons are hidden. It must be `https://` (or `http://localhost` in dev).
  Passkeys only accept sign-ins from that origin, and Google returns to it.
- Google stays off (and hidden) unless **both** `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET` are set.
- The client secret is a secret: keep it in `.env` only, never in the repo, a chat
  or a ticket. To change it, make a new secret in the console, put it in `.env`,
  restart, then delete the old one.

## Creating the Google OAuth client (owner)

1. Open <https://console.cloud.google.com/>, and create a project (for example
   "Bingo Party") or pick one.
2. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding):
   - User type **External**. App name "Bingo Party", a support email, and the
     developer contact email.
   - Authorized domain: `shivanshmishra.in`.
   - Scopes: only `openid` and `.../auth/userinfo.email` (the app asks for
     `openid email`, nothing else). These are not sensitive scopes, so no Google
     review is needed.
   - **Audience**: while the app is in "Testing", only the test users listed there
     can sign in (up to 100). Add the players' Google addresses, or press **Publish
     app** to let any Google account through (they still need a linked Bingo
     account to sign in).
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**. Name: "Bingo Party web".
   - **Authorized JavaScript origins**: none needed (the browser never calls Google
     directly).
   - **Authorized redirect URIs**, exactly (scheme, host, path, no trailing slash):
     - Production: `https://bingo.shivanshmishra.in/bingo/api/sign-in/google/callback`
     - Local dev (optional, a separate client is tidier):
       `http://localhost:4200/bingo/api/sign-in/google/callback`
   - Create, then copy the **Client ID** and **Client secret** into the NUC `.env`
     as above. Don't paste them anywhere else.
4. Restart the server (`docker compose -p bingo up -d --wait`) and check
   `/bingo/api/sign-in/methods` says `"google":true`.

The redirect URI the server uses is always `PUBLIC_URL` +
`/api/sign-in/google/callback`. Google refuses with `redirect_uri_mismatch` when it
isn't listed exactly in the console.

### Local dev

The dev server (`cd server && npm run dev`) defaults `PUBLIC_URL` to `http://localhost:4200/bingo` (the
`ng serve` address), so passkeys work on `http://localhost:4200/bingo/` without
setup (browsers treat `localhost` as secure). For Google in dev, export
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the shell that starts the server,
with the dev redirect URI added to the client. A LAN address such as
`http://192.168.1.20:4011` is not secure, so passkeys are off there.

## How it works (for reviewers)

All routes are under `/api/sign-in` (nginx: `/bingo/api/sign-in/`, its own rate
limit zone; the server adds per-IP limits on challenges handed out and on failed
attempts per method).

**Passkeys** use `@simplewebauthn/server` and `@simplewebauthn/browser` (14.2.0,
pinned). Registration asks for a discoverable credential with user verification,
attestation `none`. Each challenge is single-use, kept server-side for 5 minutes per
attempt, and bound to the account and session generation that asked for it. The
server checks the origin and RP ID from config (never from request headers), user
verification, the challenge, the user handle, and that the signature counter goes up
(authenticators that always report 0 are allowed). Only the credential ID, public
key, counter, transports, name and dates are stored, in the player's JSON file.

**Google** is a server-side OpenID Connect authorization-code flow with PKCE (S256),
`state` and `nonce`, against Google's fixed endpoints. No Google script loads in the
page, so the Content-Security-Policy is unchanged. The ID token is verified with
Google's published keys (RS256 only): issuer, audience (our client ID), `azp`, expiry,
the nonce, and `email_verified`. Accounts are keyed on Google's `sub`, never on the
email. The callback hands the browser a one-time ticket in the URL fragment; the page
completes it with a key kept in that tab's `sessionStorage` when the flow started, so
a sign-in or link started in another browser can't be completed in this one.

The server log records each sign-in with its method (`[auth] sign-in method="passkey"
user="…" ip="…"`), and refusals with a reason. Tokens, codes, keys and secrets are
never logged.

import { Request, Response, Router } from 'express';
import { asyncRoute } from '../auth/asyncRoute';
import { AuthedRequest, requireAuth } from '../auth/auth.middleware';
import { authService } from '../auth/auth.service';
import { userStore } from '../db/userStore';
import { User } from '../types';
import { browserKeyMatches, finishCallback, GoogleRefusal, googleTickets, startFlow } from './google';
import { cleanPasskeyName, PasskeyError, PasskeyRefusal, passkeyService, signInMethodCount, summarize } from './passkeys';
import { SignInConfig, signInConfig } from './signin.config';
import { allowAttempt, allowBegin, recordSignInFailure, SignInMethod } from './signinLimiter';

/**
 * Passkey and Google sign-in (mounted at /api/sign-in). Extra ways into an
 * account the admin already made: nothing here creates an account, and
 * password sign-in (/api/auth) is unchanged. Every sign-in hands out the
 * same token as a password sign-in, at the account's current tokenVersion,
 * so session revocation and a forced password change apply as usual.
 */
export const signInRouter = Router();

type Ready = SignInConfig & { origin: string; rpId: string };

const ipOf = (req: Request) => req.ip ?? 'unknown';

/** One line per sign-in event, never with a secret in it: who, how, from where. */
export function logSignIn(event: string, fields: Record<string, string | undefined>): void {
  const parts = Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`);
  console.log(`[auth] ${event} ${parts.join(' ')}`);
}

function sendError(res: Response, status: number, message: string, code?: string): void {
  res.status(status).json({ error: code ? { message, code } : { message } });
}

/** The config when passkeys are on; otherwise answers 404 and returns null. */
function passkeysReady(res: Response): Ready | null {
  const cfg = signInConfig();
  if (!cfg.passkeys || !cfg.origin || !cfg.rpId) {
    sendError(res, 404, "Passkeys aren't set up on this server.", 'passkeys_off');
    return null;
  }
  return cfg as Ready;
}

function googleReady(res: Response): NonNullable<SignInConfig['google']> | null {
  const google = signInConfig().google;
  if (!google) sendError(res, 404, "Google sign-in isn't set up on this server.", 'google_off');
  return google;
}

const PASSKEY_ERRORS: Record<PasskeyRefusal, [status: number, message: string, code: string]> = {
  busy: [503, 'The server is busy. Try again in a moment.', 'busy'],
  expired: [400, 'That took too long. Try again.', 'challenge_expired'],
  invalid: [401, "That passkey didn't work. Try again, or sign in with your password.", 'passkey_invalid'],
  unknown_credential: [
    401,
    "This passkey isn't set up for Bingo Party. Sign in with your password, then add a passkey from your profile.",
    'unknown_passkey',
  ],
  already_registered: [409, 'That passkey is already added.', 'passkey_exists'],
  too_many: [409, 'You have the most passkeys allowed. Remove one first.', 'too_many_passkeys'],
  account_gone: [404, 'Account not found.', 'account_gone'],
};

function sendPasskeyError(res: Response, err: unknown): void {
  if (!(err instanceof PasskeyError)) throw err;
  const [status, message, code] = PASSKEY_ERRORS[err.reason];
  sendError(res, status, message, code);
}

/** The same reply as a password sign-in: a token and the account. */
function signedIn(res: Response, user: User, remember: boolean, method: SignInMethod, ip: string): void {
  logSignIn('sign-in', { method, user: user.username, ip });
  res.json({ token: authService.issueToken(user, remember), user: authService.publicUser(user) });
}

/** Which extra ways in this server offers. Public: the login page asks before showing its buttons. */
signInRouter.get('/methods', (_req, res) => {
  const cfg = signInConfig();
  res.json({ passkeys: cfg.passkeys, google: cfg.google !== null });
});

// ---- Passkey sign-in (signed out) -------------------------------------------------

signInRouter.post(
  '/passkey/options',
  asyncRoute(async (req, res) => {
    const cfg = passkeysReady(res);
    if (!cfg || !allowBegin(res, ipOf(req))) return;
    try {
      res.json(await passkeyService.signInOptions(cfg));
    } catch (err) {
      sendPasskeyError(res, err);
    }
  })
);

signInRouter.post(
  '/passkey/verify',
  asyncRoute(async (req, res) => {
    const cfg = passkeysReady(res);
    const ip = ipOf(req);
    if (!cfg || !allowAttempt(res, ip, 'passkey')) return;
    const { attemptId, response, remember } = req.body ?? {};
    try {
      const user = await passkeyService.signIn(cfg, attemptId, response);
      signedIn(res, user, remember === true, 'passkey', ip);
    } catch (err) {
      if (err instanceof PasskeyError) {
        recordSignInFailure(ip, 'passkey');
        logSignIn('sign-in refused', { method: 'passkey', reason: err.reason, ip });
      }
      sendPasskeyError(res, err);
    }
  })
);

// ---- Your sign-in methods (signed in) -----------------------------------------------

/** Your passkeys and Google link, plus what this server offers. */
signInRouter.get('/me', requireAuth, (req: AuthedRequest, res) => {
  const user = userStore.byId(req.user!.userId);
  if (!user) {
    sendError(res, 404, 'Account not found.');
    return;
  }
  const cfg = signInConfig();
  res.json({
    passkeysAvailable: cfg.passkeys,
    googleAvailable: cfg.google !== null,
    passkeys: (user.passkeys ?? []).map(summarize),
    google: user.google ? { email: user.google.email ?? null, linkedAt: user.google.linkedAt } : null,
  });
});

signInRouter.post(
  '/passkeys/options',
  requireAuth,
  asyncRoute<AuthedRequest>(async (req, res) => {
    const cfg = passkeysReady(res);
    if (!cfg || !allowBegin(res, ipOf(req))) return;
    const user = userStore.byId(req.user!.userId);
    if (!user || (user.tokenVersion ?? 0) !== req.tokenVersion) {
      sendError(res, 404, 'Account not found.');
      return;
    }
    try {
      res.json(await passkeyService.registrationOptions(cfg, user));
    } catch (err) {
      sendPasskeyError(res, err);
    }
  })
);

signInRouter.post(
  '/passkeys',
  requireAuth,
  asyncRoute<AuthedRequest>(async (req, res) => {
    const cfg = passkeysReady(res);
    if (!cfg) return;
    const { attemptId, response, name } = req.body ?? {};
    const cleanName = cleanPasskeyName(name);
    if (!cleanName) {
      sendError(res, 400, 'Give the passkey a name, like "My phone".');
      return;
    }
    const user = userStore.byId(req.user!.userId);
    if (!user) {
      sendError(res, 404, 'Account not found.');
      return;
    }
    try {
      const passkey = await passkeyService.register(cfg, user, attemptId, response, cleanName);
      logSignIn('passkey added', { user: user.username, ip: ipOf(req) });
      res.status(201).json({ passkey });
    } catch (err) {
      if (err instanceof PasskeyError) logSignIn('passkey add refused', { user: user.username, reason: err.reason, ip: ipOf(req) });
      sendPasskeyError(res, err);
    }
  })
);

signInRouter.delete(
  '/passkeys/:id',
  requireAuth,
  asyncRoute<AuthedRequest>(async (req, res) => {
    const id = String(req.params.id ?? '');
    const outcome = await passkeyService.remove(req.user!.userId, id);
    if (outcome === 'not_found') {
      sendError(res, 404, 'That passkey is already gone.');
      return;
    }
    if (outcome === 'last_method') {
      sendError(res, 409, "That's your only way to sign in, so it can't be removed.", 'last_method');
      return;
    }
    logSignIn('passkey removed', { user: req.user!.username, ip: ipOf(req) });
    res.json({ ok: true });
  })
);

// ---- Google ------------------------------------------------------------------------------

/** Step 1, signed out: "Sign in with Google". */
signInRouter.post('/google/start', (req, res) => {
  const google = googleReady(res);
  if (!google || !allowBegin(res, ipOf(req))) return;
  const flow = startFlow(google, { mode: 'signin', remember: req.body?.remember === true });
  if (!flow) {
    sendError(res, 503, 'The server is busy. Try again in a moment.');
    return;
  }
  res.json(flow);
});

/** Step 1, signed in: "Link Google" from your profile. */
signInRouter.post('/google/link/start', requireAuth, (req: AuthedRequest, res) => {
  const google = googleReady(res);
  if (!google || !allowBegin(res, ipOf(req))) return;
  const flow = startFlow(google, { mode: 'link', remember: false, userId: req.user!.userId, tokenVersion: req.tokenVersion ?? 0 });
  if (!flow) {
    sendError(res, 503, 'The server is busy. Try again in a moment.');
    return;
  }
  res.json(flow);
});

/**
 * Step 3: Google sends the browser here. Whatever happens, the browser goes
 * on to the app (sign-in page, or your profile for a link) with either a
 * one-time ticket or a short error code in the URL fragment, which never
 * reaches a server or a Referer header.
 */
signInRouter.get(
  '/google/callback',
  asyncRoute(async (req, res) => {
    const cfg = signInConfig();
    if (!cfg.google || !cfg.publicUrl) {
      sendError(res, 404, "Google sign-in isn't set up on this server.");
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const outcome = await finishCallback(cfg.google, req.query as Record<string, unknown>);
    const page = outcome.mode === 'link' ? '/profile/me' : '/login';
    if (outcome.ok) {
      res.redirect(302, `${cfg.publicUrl}${page}#google=${encodeURIComponent(outcome.ticket)}`);
      return;
    }
    if (outcome.reason !== 'cancelled') {
      recordSignInFailure(ipOf(req), 'google');
      logSignIn('google callback refused', { reason: outcome.reason, detail: outcome.detail, ip: ipOf(req) });
    }
    res.redirect(302, `${cfg.publicUrl}${page}#google-error=${outcome.reason}`);
  })
);

const GOOGLE_NOT_LINKED =
  'No account is linked to this Google account. Sign in with your password, then link Google from your profile.';
const GOOGLE_EXPIRED = 'That Google sign-in expired or was already used. Try again.';

/** Step 4, signed out: the ticket and browser key for a token. Only an account that linked this Google `sub` gets in. */
signInRouter.post('/google/complete', (req, res) => {
  if (!googleReady(res)) return;
  const ip = ipOf(req);
  if (!allowAttempt(res, ip, 'google')) return;
  const { ticket, browserKey } = req.body ?? {};
  const done = googleTickets.take(ticket);
  if (!done || done.mode !== 'signin' || !browserKeyMatches(browserKey, done.browserKeyHash)) {
    recordSignInFailure(ip, 'google');
    logSignIn('sign-in refused', { method: 'google', reason: 'ticket', ip });
    sendError(res, 400, GOOGLE_EXPIRED, 'google_expired');
    return;
  }
  const user = userStore.byGoogleSub(done.identity.sub);
  if (!user) {
    recordSignInFailure(ip, 'google');
    logSignIn('sign-in refused', { method: 'google', reason: 'not_linked', ip });
    sendError(res, 401, GOOGLE_NOT_LINKED, 'google_not_linked');
    return;
  }
  signedIn(res, user, done.remember, 'google', ip);
});

/** Step 4, signed in: links the Google account to the account that started the flow, in the same session. */
signInRouter.post(
  '/google/link/complete',
  requireAuth,
  asyncRoute<AuthedRequest>(async (req, res) => {
    if (!googleReady(res)) return;
    const { ticket, browserKey } = req.body ?? {};
    const done = googleTickets.take(ticket);
    const me = req.user!;
    if (
      !done ||
      done.mode !== 'link' ||
      !browserKeyMatches(browserKey, done.browserKeyHash) ||
      done.userId !== me.userId ||
      done.tokenVersion !== (req.tokenVersion ?? 0)
    ) {
      logSignIn('google link refused', { user: me.username, reason: 'ticket', ip: ipOf(req) });
      sendError(res, 400, 'That Google link expired or was already used. Try again.', 'google_expired');
      return;
    }
    const { sub, email } = done.identity;
    type LinkOutcome = 'linked' | 'taken' | 'other_linked';
    const outcome = await userStore.updateSignIn(me.userId, (methods): LinkOutcome => {
      const owner = userStore.byGoogleSub(sub);
      if (owner && owner.id !== me.userId) return 'taken';
      if (methods.google && methods.google.sub !== sub) return 'other_linked';
      methods.google = email ? { sub, email, linkedAt: Date.now() } : { sub, linkedAt: Date.now() };
      return 'linked';
    });
    if (!outcome) {
      sendError(res, 404, 'Account not found.');
      return;
    }
    if (outcome === 'taken') {
      sendError(res, 409, 'That Google account is already linked to another player.', 'google_taken');
      return;
    }
    if (outcome === 'other_linked') {
      sendError(res, 409, 'Another Google account is linked. Unlink it first.', 'google_other');
      return;
    }
    logSignIn('google linked', { user: me.username, ip: ipOf(req) });
    res.json({ google: { email: email ?? null, linkedAt: Date.now() } });
  })
);

signInRouter.delete(
  '/google',
  requireAuth,
  asyncRoute<AuthedRequest>(async (req, res) => {
    const me = req.user!;
    const outcome = await userStore.updateSignIn(me.userId, (methods): 'unlinked' | 'not_linked' | 'last_method' => {
      if (!methods.google) return 'not_linked';
      const account = userStore.byId(me.userId);
      if (account && signInMethodCount({ ...account, passkeys: methods.passkeys, google: methods.google }) <= 1) return 'last_method';
      methods.google = undefined;
      return 'unlinked';
    });
    if (!outcome || outcome === 'not_linked') {
      sendError(res, 404, 'No Google account is linked.');
      return;
    }
    if (outcome === 'last_method') {
      sendError(res, 409, "That's your only way to sign in, so it can't be removed.", 'last_method');
      return;
    }
    logSignIn('google unlinked', { user: me.username, ip: ipOf(req) });
    res.json({ ok: true });
  })
);

/** For log lines and tests: the refusal codes the callback can put in the fragment. */
export type { GoogleRefusal };

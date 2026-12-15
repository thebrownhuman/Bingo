import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { MAX_PASSKEYS, userStore } from '../db/userStore';
import { StoredPasskey, User } from '../types';
import { OneTimeStore } from './oneTimeStore';
import { RP_NAME, SignInConfig } from './signin.config';

/** How long a challenge stays usable: the browser's own prompt times out at the same point. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 5000;

interface RegisterAttempt {
  challenge: string;
  userId: string;
  tokenVersion: number;
}
interface SignInAttempt {
  challenge: string;
}

/** Challenges handed out and not yet used, one per attempt. Single use: verifying takes it out first. */
export const registerAttempts = new OneTimeStore<RegisterAttempt>(CHALLENGE_TTL_MS, MAX_PENDING);
export const signInAttempts = new OneTimeStore<SignInAttempt>(CHALLENGE_TTL_MS, MAX_PENDING);

/** Why a passkey step was refused. The route turns each into a status and a message. */
export type PasskeyRefusal =
  | 'busy'
  | 'expired'
  | 'invalid'
  | 'unknown_credential'
  | 'already_registered'
  | 'too_many'
  | 'account_gone';

export class PasskeyError extends Error {
  constructor(readonly reason: PasskeyRefusal, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'PasskeyError';
  }
}

/** What the player sees of a passkey: never the key itself. */
export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  backedUp: boolean;
}

export function summarize(p: StoredPasskey): PasskeySummary {
  return { id: p.id, name: p.name, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt ?? null, backedUp: p.backedUp === true };
}

/** The user handle a passkey of this account carries: the account id, which is a random UUID and nothing personal. */
const userHandle = (user: Pick<User, 'id'>) => Buffer.from(user.id, 'utf8');

export const PASSKEY_NAME_MAX = 40;

/** A tidy passkey name: control characters out, spaces collapsed, at most PASSKEY_NAME_MAX characters. Null when nothing is left. */
export function cleanPasskeyName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\t\n\r\v\f]/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  return [...name].slice(0, PASSKEY_NAME_MAX).join('');
}

/** Rough shape check before the library sees it: an object with the string fields every response has. */
function looksLikeResponse(raw: unknown): raw is { id: string; rawId: string; type: string; response: Record<string, unknown> } {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    r.id.length <= 1400 &&
    typeof r.rawId === 'string' &&
    r.type === 'public-key' &&
    !!r.response &&
    typeof r.response === 'object'
  );
}

type Ready = SignInConfig & { origin: string; rpId: string };

export const passkeyService = {
  /** Options for adding a passkey to `user`, plus the attempt id to send back with the result. */
  async registrationOptions(cfg: Ready, user: User): Promise<{ attemptId: string; options: PublicKeyCredentialCreationOptionsJSON }> {
    const existing = user.passkeys ?? [];
    if (existing.length >= MAX_PASSKEYS) throw new PasskeyError('too_many');
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: cfg.rpId,
      userName: user.username,
      userDisplayName: user.displayName,
      userID: userHandle(user),
      attestationType: 'none',
      // A second passkey on the same authenticator would only replace the first on the device; ask for another one.
      excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
      // Discoverable, so signing in needs no username; user verification (PIN, fingerprint, face) always.
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      timeout: CHALLENGE_TTL_MS,
    });
    const attemptId = registerAttempts.put({ challenge: options.challenge, userId: user.id, tokenVersion: user.tokenVersion ?? 0 });
    if (!attemptId) throw new PasskeyError('busy');
    return { attemptId, options };
  },

  /**
   * Checks a new passkey against its attempt (same account, same session
   * generation, the origin and RP ID from config, user verified) and stores
   * it. The attempt is used up whatever the outcome.
   */
  async register(cfg: Ready, user: User, attemptId: unknown, response: unknown, name: string): Promise<PasskeySummary> {
    const attempt = registerAttempts.take(attemptId);
    if (!attempt || attempt.userId !== user.id || attempt.tokenVersion !== (user.tokenVersion ?? 0)) throw new PasskeyError('expired');
    if (!looksLikeResponse(response)) throw new PasskeyError('invalid', 'malformed response');
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: response as unknown as RegistrationResponseJSON,
        expectedChallenge: attempt.challenge,
        expectedOrigin: cfg.origin,
        expectedRPID: cfg.rpId,
        requireUserVerification: true,
      });
    } catch (err) {
      throw new PasskeyError('invalid', (err as Error)?.message);
    }
    if (!verification.verified) throw new PasskeyError('invalid', 'not verified');
    const info = verification.registrationInfo;
    const credential = info.credential;
    const stored: StoredPasskey = {
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: credential.transports?.slice(0, 8),
      name,
      createdAt: Date.now(),
      backedUp: info.credentialBackedUp,
    };
    if (!stored.transports?.length) delete stored.transports;
    const result = await userStore.updateSignIn(user.id, (methods) => {
      // Checked here, where no other save can slip in between check and write.
      const owner = userStore.byPasskeyId(stored.id);
      if (owner) throw new PasskeyError('already_registered');
      if (methods.passkeys.length >= MAX_PASSKEYS) throw new PasskeyError('too_many');
      methods.passkeys.push(stored);
      return summarize(stored);
    });
    if (!result) throw new PasskeyError('account_gone');
    return result;
  },

  /** Options for signing in with any passkey of this site (discoverable credentials: no username, no allow list). */
  async signInOptions(cfg: Ready): Promise<{ attemptId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
    const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'required', timeout: CHALLENGE_TTL_MS });
    const attemptId = signInAttempts.put({ challenge: options.challenge });
    if (!attemptId) throw new PasskeyError('busy');
    return { attemptId, options };
  },

  /**
   * Checks a passkey sign-in: the attempt's challenge (single use), origin,
   * RP ID, user verification, the signature against the stored public key,
   * the user handle against the account, and that the counter went up. On
   * success saves the new counter and resolves with the account.
   */
  async signIn(cfg: Ready, attemptId: unknown, response: unknown): Promise<User> {
    const attempt = signInAttempts.take(attemptId);
    if (!attempt) throw new PasskeyError('expired');
    if (!looksLikeResponse(response)) throw new PasskeyError('invalid', 'malformed response');
    const user = userStore.byPasskeyId(response.id);
    const passkey = user?.passkeys?.find((p) => p.id === response.id);
    if (!user || !passkey) throw new PasskeyError('unknown_credential');
    const handle = (response.response as { userHandle?: unknown }).userHandle;
    if (handle !== undefined && handle !== null) {
      if (typeof handle !== 'string' || handle !== userHandle(user).toString('base64url')) {
        throw new PasskeyError('invalid', 'user handle does not match');
      }
    }
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: response as unknown as AuthenticationResponseJSON,
        expectedChallenge: attempt.challenge,
        expectedOrigin: cfg.origin,
        expectedRPID: cfg.rpId,
        credential: {
          id: passkey.id,
          publicKey: Buffer.from(passkey.publicKey, 'base64url'),
          counter: passkey.counter,
          transports: passkey.transports,
        },
        requireUserVerification: true,
      });
    } catch (err) {
      // Includes a counter that did not go up: a sign of a cloned authenticator.
      throw new PasskeyError('invalid', (err as Error)?.message);
    }
    if (!verification.verified || !verification.authenticationInfo.userVerified) throw new PasskeyError('invalid', 'not verified');
    const { newCounter, credentialBackedUp } = verification.authenticationInfo;
    const saved = await userStore.updateSignIn(user.id, (methods) => {
      const current = methods.passkeys.find((p) => p.id === passkey.id);
      // Removed while this was verifying.
      if (!current) throw new PasskeyError('unknown_credential');
      // Again against the stored value: two sign-ins verified at once must not both pass with the same counter.
      if ((newCounter > 0 || current.counter > 0) && newCounter <= current.counter) throw new PasskeyError('invalid', 'counter did not increase');
      current.counter = newCounter;
      current.lastUsedAt = Date.now();
      current.backedUp = credentialBackedUp;
      return true;
    });
    if (!saved) throw new PasskeyError('unknown_credential');
    const fresh = userStore.byId(user.id);
    if (!fresh) throw new PasskeyError('account_gone');
    return fresh;
  },

  /** Removes one of the account's passkeys. Refused when it would leave no way to sign in. */
  async remove(userId: string, credentialId: string): Promise<'removed' | 'not_found' | 'last_method'> {
    const outcome = await userStore.updateSignIn(userId, (methods): 'removed' | 'not_found' | 'last_method' => {
      const index = methods.passkeys.findIndex((p) => p.id === credentialId);
      if (index < 0) return 'not_found';
      const account = userStore.byId(userId);
      if (account && signInMethodCount({ ...account, passkeys: methods.passkeys, google: methods.google }) <= 1) return 'last_method';
      methods.passkeys.splice(index, 1);
      return 'removed';
    });
    return outcome ?? 'not_found';
  },
};

/** Ways into the account: its password, each passkey, a linked Google account. */
export function signInMethodCount(user: Pick<User, 'passwordHash' | 'passkeys' | 'google'>): number {
  const password = typeof user.passwordHash === 'string' && user.passwordHash.length > 0 ? 1 : 0;
  return password + (user.passkeys?.length ?? 0) + (user.google ? 1 : 0);
}

import type { CDPSession, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { toast } from '../support/game';

/**
 * Passkeys end to end, through Chrome's own WebAuthn stack with a CDP virtual
 * authenticator standing in for the phone's fingerprint reader: a platform
 * authenticator that keeps discoverable credentials and always verifies the
 * user. Desktop only (one Chrome target per page).
 *
 * Google sign-in is not run here: it needs Google's servers. The server suite
 * (server/src/signin/signin.http.test.ts) covers the whole flow against a fake
 * Google, including every refusal.
 */
test.skip(({ isMobile }) => isMobile, 'Desktop only: the virtual authenticator is the same on both.');

async function addVirtualAuthenticator(page: Page): Promise<{ cdp: CDPSession; authenticatorId: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, authenticatorId };
}

async function signOut(page: Page, { waitForLogin = true } = {}): Promise<void> {
  await page.goto('profile/me');
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  if (waitForLogin) await expect(page).toHaveURL(/\/login$/);
}

test('add a passkey from the profile, sign out, and sign back in with it, no username needed', async ({ players }) => {
  const [ava] = await players(1, ['Ava']);
  const { page } = ava;
  const { cdp, authenticatorId } = await addVirtualAuthenticator(page);

  // Add it from your own profile.
  await page.goto('profile/me');
  const methods = page.locator('app-sign-in-methods');
  await expect(methods.getByRole('heading', { name: 'Sign-in methods' })).toBeVisible();
  await expect(methods.getByText('No passkeys yet.')).toBeVisible();
  await methods.getByLabel('Name for a new passkey').fill('E2E laptop');
  await methods.getByRole('button', { name: 'Add passkey' }).click();
  await expect(toast(page, 'Passkey added')).toBeVisible();
  await expect(methods.locator('.js-passkey-name')).toHaveText(['E2E laptop']);

  // The authenticator holds one discoverable credential for this site, made with user verification.
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  expect(credentials).toHaveLength(1);
  expect(credentials[0]).toMatchObject({ isResidentCredential: true, rpId: 'localhost' });

  // Sign out. The login page asks for a passkey in the username field's
  // suggestions (conditional mediation); the virtual authenticator answers it
  // as if the player picked theirs, so it signs in with nothing typed.
  const signedIn = page.waitForResponse((r) => r.url().endsWith('/api/sign-in/passkey/verify') && r.status() === 200);
  await signOut(page, { waitForLogin: false });
  await signedIn;
  await expect(page).toHaveURL(/\/lobby$/);
  await expect(page.getByRole('button', { name: 'Create party' })).toBeVisible();

  // Now without autofill (as in a browser that has none): the "Passkey" button.
  await page.addInitScript(() => {
    PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
  });
  await signOut(page);
  await expect(page.getByLabel('Username', { exact: true })).toHaveAttribute('autocomplete', 'username webauthn');
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL(/\/lobby$/);
  await expect(page.getByRole('button', { name: 'Create party' })).toBeVisible();

  // It is a normal session for that account: the profile is Ava's, and the passkey shows as used.
  await page.goto('profile/me');
  await expect(page.getByRole('heading', { name: 'Ava' })).toBeVisible();
  await expect(methods.locator('.js-passkey-row')).toContainText('last used');

  // Removed from the profile, it no longer signs in, though the device still has it.
  await methods.getByRole('button', { name: 'Remove passkey E2E laptop' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(methods.getByText('No passkeys yet.')).toBeVisible();
  await signOut(page);
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.locator('.notice--error')).toContainText("isn't set up for Bingo Party");
  await expect(page).toHaveURL(/\/login$/);

  // The password still works.
  await page.getByLabel('Username', { exact: true }).fill(ava.user.username);
  await page.getByLabel('Password', { exact: true }).fill(ava.user.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/lobby$/);
});

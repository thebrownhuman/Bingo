import { adminState, login, loginReady } from '../support/api';
import { ADMIN_FOR_PROJECT, PLAYER_PASSWORD, PLAYER_TEMP_PASSWORD } from '../support/env';
import { expect, signIn, test } from '../support/fixtures';
import { toast } from '../support/game';

test('admin panel: add a player, then reset their password', async ({ newGuest }, testInfo) => {
  const admin = adminState(ADMIN_FOR_PROJECT[testInfo.project.name]);
  const { page } = await newGuest();
  await page.goto('login');
  await signIn(page, admin);
  await expect(page).toHaveURL(/\/lobby$/);

  const panel = page.locator('.lobby__admin');
  await expect(panel.getByRole('heading', { name: 'Manage players' })).toBeVisible();

  const tag = `${testInfo.project.name}${Date.now().toString(36)}`;
  const displayName = `Zed ${tag}`;
  const username = `zed-${tag}`;
  await panel.getByRole('button', { name: 'Add player' }).click();
  await panel.getByLabel('Display name').fill(displayName);
  await panel.getByLabel('Username', { exact: true }).fill(username);
  await panel.getByLabel('Password', { exact: true }).fill(PLAYER_TEMP_PASSWORD);
  await panel.getByRole('button', { name: 'Create account' }).click();
  await expect(toast(page, `Added ${displayName}`)).toBeVisible();
  // On a phone that toast can sit over the new row. It closes itself after
  // 6 s, but hovering it pauses the timer, so move the pointer off it first.
  await page.mouse.move(0, 0);
  await expect(toast(page, `Added ${displayName}`)).toBeHidden();
  // The admin picked that password, so the player must choose their own first.
  expect((await login(username, PLAYER_TEMP_PASSWORD)).user.mustChangePassword).toBe(true);
  const { password: before } = await loginReady(username, PLAYER_TEMP_PASSWORD, PLAYER_PASSWORD);

  const resetTo = 'e2e-reset-pass-0042';
  const row = panel.locator('li.prow').filter({ hasText: displayName });
  await row.getByRole('button', { name: 'Reset password' }).click();
  await panel.getByLabel(`New password for ${displayName}`, { exact: true }).fill(resetTo);
  await panel.getByRole('button', { name: 'Save password' }).click();
  await expect(toast(page, 'Password changed')).toBeVisible();

  // The new password signs in, again with a forced change; the old one no longer does.
  expect((await login(username, resetTo)).user.mustChangePassword).toBe(true);
  await expect((await loginReady(username, resetTo, `${PLAYER_PASSWORD}-2`)).token).toBeTruthy();
  await expect(login(username, before)).rejects.toMatchObject({ status: 401 });
});

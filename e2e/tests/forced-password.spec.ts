import type { Page } from '@playwright/test';
import { createPlayer, login, resetPassword } from '../support/api';
import { PLAYER_PASSWORD } from '../support/env';
import { expect, signIn, test } from '../support/fixtures';
import { createParty, seatsPill, toast } from '../support/game';

/** Fills in the forced change-password form and submits it. */
async function choosePassword(page: Page, current: string, next: string): Promise<void> {
  await page.getByLabel('Current password', { exact: true }).fill(current);
  await page.getByLabel('New password', { exact: true }).fill(next);
  await page.getByLabel('Confirm new password', { exact: true }).fill(next);
  await page.getByRole('button', { name: 'Save and continue' }).click();
}

test('after an admin reset, the player must choose a new password before reaching the lobby', async ({ newGuest }) => {
  const rae = await createPlayer('Rae');
  const setByAdmin = 'e2e-admin-set-pass-1';
  await resetPassword(rae.id, setByAdmin);

  const { page } = await newGuest();
  await page.goto('login');
  await signIn(page, { ...rae, password: setByAdmin });
  await expect(page).toHaveURL(/\/change-password$/);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();

  // Nothing else opens until the password is changed.
  await page.goto('lobby');
  await expect(page).toHaveURL(/\/change-password$/);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();

  const chosen = `${PLAYER_PASSWORD}-rae`;
  await choosePassword(page, setByAdmin, chosen);
  await expect(page).toHaveURL(/\/lobby$/);
  await expect(toast(page, 'Password changed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create party' })).toBeVisible();

  // The chosen password now signs in with nothing pending; the admin's one is gone.
  expect((await login(rae.username, chosen)).user.mustChangePassword).toBe(false);
  await expect(login(rae.username, setByAdmin)).rejects.toMatchObject({ status: 401 });
});

test('an invite link opened during a forced password change still joins the room afterwards', async ({ players, newGuest }) => {
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const gus = await createPlayer('Gus');
  const setByAdmin = 'e2e-admin-set-pass-2';
  await resetPassword(gus.id, setByAdmin);

  const { page } = await newGuest();
  await page.goto('login');
  await signIn(page, { ...gus, password: setByAdmin });
  await expect(page).toHaveURL(/\/change-password$/);

  await page.goto(`join/${code}`);
  await expect(page).toHaveURL(/\/change-password\?redirect=/);
  expect(new URL(page.url()).searchParams.get('redirect')).toBe(`/join/${code}`);

  await choosePassword(page, setByAdmin, `${PLAYER_PASSWORD}-gus`);
  await expect(page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
});

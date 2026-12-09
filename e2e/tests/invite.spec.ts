import { createPlayer } from '../support/api';
import { expect, signIn, test } from '../support/fixtures';
import { createParty, seatsPill } from '../support/game';

test('an invite link takes a signed-out player through sign-in into the room', async ({ players, newGuest }) => {
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const guest = await createPlayer('Gus');

  const { page } = await newGuest();
  await page.goto(`join/${code}`);
  await expect(page).toHaveURL(/\/login\?redirect=/);
  await expect(page.getByRole('status').filter({ hasText: `Sign in to join room ${code}` })).toBeVisible();

  await signIn(page, guest);
  await expect(page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
});

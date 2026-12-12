import { expect, test } from '../support/fixtures';
import { createParty, seatsPill } from '../support/game';

// Runs in its own project, after every other test: an invite reaches every signed-in
// player online, so it would pop up over other tests' lobbies.
test('the host invites everyone online; a player in the lobby joins from the pop-up', async ({ players }) => {
  const [ava, ben] = await players(2);
  const code = await createParty(ava.page);

  const invite = ava.page.getByRole('button', { name: 'Invite everyone online' });
  await invite.click();
  await expect(ava.page.getByRole('status').filter({ hasText: 'Invited 1 player' })).toBeVisible();

  const popup = ben.page.getByRole('alertdialog', { name: 'Join a game?' });
  // The CDK container has no box of its own: check what it shows.
  await expect(popup.getByRole('heading', { name: 'Join a game?' })).toBeVisible();
  await expect(popup).toContainText(`${ava.name} invites you to join room ${code}.`);
  await expect(popup.getByRole('button', { name: 'Not now' })).toBeFocused();
  await popup.getByRole('button', { name: 'Join' }).click();

  await expect(ben.page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');

  // One invite per room every two minutes: pressing again shows the wait.
  await invite.click();
  await expect(invite).toBeDisabled();
  await expect(ava.page.getByRole('status').filter({ hasText: /Try again in [01]:\d\d/ })).toBeVisible();
});

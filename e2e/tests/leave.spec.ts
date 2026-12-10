import { expect, test } from '../support/fixtures';
import { confirmButton, confirmDialog, gatherParty, markReady, openRoomMenu, seatsPill } from '../support/game';

test('players leave a party, from the ready screen and from the room menu', async ({ players }) => {
  const [ava, ben, cleo] = await players(3);
  const code = await gatherParty(ava, [ben, cleo]);

  // From the ready screen.
  await markReady(ben.page);
  await ben.page.locator('.js-leave').click();
  await expect(confirmDialog(ben.page, `Leave room ${code}?`)).toBeVisible();
  await confirmButton(ben.page).click();
  await expect(ben.page).toHaveURL(/\/lobby$/);
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
  await expect(ben.page.getByRole('button', { name: 'Create party' })).toBeEnabled();

  // From the room menu, while still arranging.
  await openRoomMenu(cleo.page);
  await cleo.page.getByRole('menuitem', { name: 'Leave party' }).click();
  await confirmButton(cleo.page).click();
  await expect(cleo.page).toHaveURL(/\/lobby$/);
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 1 of 6 seats filled');
});

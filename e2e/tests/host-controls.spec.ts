import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import {
  confirmButton,
  confirmDialog,
  createParty,
  gameBoard,
  gatherParty,
  markReady,
  openRoomMenu,
  roomCodeField,
  seatsPill,
  startGame,
  toast,
} from '../support/game';

/*
 * Host controls: the host hands the role to another account player ("Make
 * host"), or closes the party for everyone ("Close party"). Unlike End game,
 * closing removes the room: its code can't be joined again.
 */

/** The text of a toast, title or detail. */
function toastText(page: Page, text: string): ReturnType<Page['getByText']> {
  return page.getByRole('region', { name: 'Notifications' }).getByText(text, { exact: true });
}

async function closeParty(page: Page): Promise<void> {
  await openRoomMenu(page);
  await page.getByRole('menuitem', { name: 'Close party' }).click();
  await expect(confirmDialog(page, 'Close the party for everyone?')).toBeVisible();
  await expect(page.getByRole('alertdialog').getByText('This ends the game and the room.', { exact: true })).toBeVisible();
  await confirmButton(page).click();
}

test('the host makes another player host; the new host can change settings, remove players and start', async ({ players }) => {
  const [ava, ben, cleo] = await players(3);
  await gatherParty(ava, [ben, cleo]);

  // Room menu → pick who → confirm. Ava stays in the room as a player.
  await openRoomMenu(ava.page);
  await ava.page.getByRole('menuitem', { name: 'Make someone else host…' }).click();
  const picker = ava.page.getByRole('dialog');
  await picker.getByRole('listitem').filter({ hasText: 'Ben' }).getByRole('button', { name: 'Make host' }).click();
  await expect(ava.page.getByRole('dialog').getByText('Make Ben the host?', { exact: true })).toBeVisible();
  await expect(ava.page.getByRole('dialog').getByText("You'll stay in the room as a player.", { exact: true })).toBeVisible();
  await confirmButton(ava.page).click();

  await expect(toast(ben.page, "You're the host now")).toBeVisible();
  await expect(toastText(ben.page, 'Ava made you the host. You start the game when everyone is ready.')).toBeVisible();
  for (const p of [ava, cleo]) await expect(toastText(p.page, 'Ava made Ben the host.')).toBeVisible();

  // Ava lost the host tools: settings are read-only and the menu has no Host section.
  await expect(ava.page.getByRole('group', { name: 'Turn time' })).toHaveCount(0);
  await openRoomMenu(ava.page);
  await expect(ava.page.getByRole('menuitem', { name: 'Close party' })).toHaveCount(0);
  await ava.page.keyboard.press('Escape');

  // Ben changes a setting…
  const turnTime = ben.page.getByRole('group', { name: 'Turn time' }).filter({ visible: true });
  await turnTime.getByRole('button', { name: '15 seconds' }).click();
  await expect(turnTime.getByRole('button', { name: '15 seconds' })).toHaveAttribute('aria-pressed', 'true');
  await expect(toast(ava.page, 'Ben set the turn limit to 15 seconds.')).toBeVisible();

  // …removes a player…
  await seatsPill(ben.page).click();
  await ben.page.getByRole('dialog').getByRole('button', { name: 'Remove Cleo from the party' }).click();
  await expect(confirmDialog(ben.page, 'Remove Cleo?')).toBeVisible();
  await confirmButton(ben.page).click();
  await expect(cleo.page.getByRole('dialog').getByText('Ben removed you from')).toBeVisible();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');

  // …and starts the game.
  await markReady(ava.page);
  await markReady(ben.page);
  await startGame(ben, [ava, ben]);
});

test('the host closes the party mid-game: everyone lands in the lobby told why, and the code is gone', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  const code = await gatherParty(ava, [ben]);
  for (const p of all) await markReady(p.page);
  await startGame(ava, all);

  await closeParty(ava.page);

  await expect(ava.page).toHaveURL(/\/lobby$/);
  await expect(toast(ava.page, 'You closed the party')).toBeVisible();
  await expect(ben.page).toHaveURL(/\/lobby$/);
  await expect(toast(ben.page, 'Ava closed the party.')).toBeVisible();
  // A toast, not a dialog: there is nothing to rejoin.
  await expect(ben.page.getByRole('dialog')).toHaveCount(0);
  for (const p of all) await expect(gameBoard(p.page)).toHaveCount(0);

  // The closed code can't be joined, by either of them.
  for (const p of all) {
    await roomCodeField(p.page).fill(code);
    await p.page.getByRole('button', { name: 'Join', exact: true }).click();
    await expect(p.page.getByRole('form', { name: 'Join a party' }).getByText('This party was closed.')).toBeVisible();
    await expect(p.page).toHaveURL(/\/lobby$/);
  }
});

test('a guest whose host closed the party sees a closed screen, not the join form', async ({ players, newGuest }, testInfo) => {
  // Guest passes count against the server's per-IP mint limit: desktop only.
  test.skip(testInfo.project.name !== 'desktop', 'guest mints are rationed to the desktop project');
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const guest = await newGuest();
  await guest.page.goto(`join/${code}`);
  await guest.page.getByLabel('Your name').fill('Sam');
  await guest.page.getByRole('button', { name: 'Join as guest' }).click();
  await expect(guest.page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');

  await closeParty(ava.page);

  await expect(guest.page).toHaveURL(new RegExp(`/join/${code}$`));
  await expect(guest.page.getByRole('heading', { name: 'The host closed the party.' })).toBeVisible();
  await expect(guest.page.getByRole('heading', { name: 'Join as a guest' })).toHaveCount(0);
  await expect(guest.page.getByLabel('Your name')).toHaveCount(0);
});

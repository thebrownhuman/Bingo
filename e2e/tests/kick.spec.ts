import { expect, test } from '../support/fixtures';
import type { Page } from '@playwright/test';
import {
  confirmButton,
  confirmDialog,
  gameBoard,
  gatherParty,
  hostAction,
  markReady,
  openRoomMenu,
  roomCodeField,
  seatsPill,
  startGame,
} from '../support/game';

async function expectRemoved(page: Page, hostName: string): Promise<void> {
  // (The dialog element itself reads as hidden to Playwright, so check its text.)
  await expect(page.getByRole('dialog').getByText('Removed from party', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByText(`${hostName} removed you from`)).toBeVisible();
  await expect(page).toHaveURL(/\/lobby$/);
}

test('host removes players during setup, from the players dialog and the room menu', async ({ players }) => {
  const [ava, ben, cleo] = await players(3);
  await gatherParty(ava, [ben, cleo]);

  // Players dialog from the seats pill: a remove button on everyone but the host.
  await seatsPill(ava.page).click();
  await expect(ava.page.getByRole('dialog').getByRole('button', { name: 'Remove Ben from the party' })).toBeVisible();
  await expect(ava.page.getByRole('dialog').getByRole('button', { name: 'Remove Ava from the party' })).toHaveCount(0);
  await ava.page.getByRole('dialog').getByRole('button', { name: 'Remove Ben from the party' }).click();
  await expect(confirmDialog(ava.page, 'Remove Ben?')).toBeVisible();
  await confirmButton(ava.page).click();

  await expectRemoved(ben.page, 'Ava');
  await expect(seatsPill(cleo.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');

  // The room menu's "Remove a player…" opens the same dialog.
  await openRoomMenu(ava.page);
  await ava.page.getByRole('menuitem', { name: 'Remove a player…' }).click();
  await ava.page.getByRole('dialog').getByRole('button', { name: 'Remove Cleo from the party' }).click();
  await expect(confirmDialog(ava.page, 'Remove Cleo?')).toBeVisible();
  await confirmButton(ava.page).click();

  await expectRemoved(cleo.page, 'Ava');
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 1 of 6 seats filled');
});

test('host removes a player mid-game; the others play on', async ({ players }) => {
  const all = await players(3);
  const [ava, ben, cleo] = all;
  const code = await gatherParty(ava, [ben, cleo]);
  for (const p of all) await markReady(p.page);
  await startGame(ava, all);

  await hostAction(ava.page, 'remove');
  await ava.page.getByRole('button', { name: 'Remove Cleo from this game' }).click();
  await expect(confirmDialog(ava.page, 'Remove Cleo from this game?')).toBeVisible();
  await confirmButton(ava.page).click();

  await expectRemoved(cleo.page, 'Ava');
  for (const p of [ava, ben]) await expect(gameBoard(p.page)).toBeVisible();

  // Cleo can't take her seat back by code while the game runs: the lobby says why.
  await cleo.page.getByRole('dialog').getByRole('button', { name: 'OK' }).click();
  await roomCodeField(cleo.page).fill(code);
  await cleo.page.getByRole('button', { name: 'Join', exact: true }).click();
  const joinForm = cleo.page.getByRole('form', { name: 'Join a party' });
  await expect(joinForm.getByText('You left this game or were removed from it.')).toBeVisible();
  await expect(roomCodeField(cleo.page)).toHaveAttribute('aria-invalid', 'true');
  await expect(cleo.page).toHaveURL(/\/lobby$/);
});

import { expect, test } from '../support/fixtures';
import type { Page } from '@playwright/test';
import { confirmButton, confirmDialog, hostAction, gameBoard, gatherParty, markReady, seatsPill, startGame } from '../support/game';

async function expectRemoved(page: Page, hostName: string): Promise<void> {
  // (The dialog element itself reads as hidden to Playwright, so check its text.)
  await expect(page.getByRole('dialog').getByText('Removed from party', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByText(`${hostName} removed you from`)).toBeVisible();
  await expect(page).toHaveURL(/\/lobby$/);
}

// APP BUG (expected to fail until fixed): a host cannot remove anyone before the
// game starts. The players dialog only shows remove buttons in game:
// PlayersDialogComponent sets [showKick]="data.isHost() && s.status === 'in_progress'"
// (client/src/app/components/player-list/player-list.component.ts), and the room
// menu's "Remove a player…" is in-game only too. The rules let the host remove
// players in setup, and the server supports it.
test.fail('host removes a player during setup', async ({ players }) => {
  const [ava, ben, cleo] = await players(3);
  await gatherParty(ava, [ben, cleo]);

  await seatsPill(ava.page).click();
  const remove = ava.page.getByRole('button', { name: 'Remove Ben from the party' });
  await expect(remove).toBeVisible({ timeout: 5_000 });
  await remove.click();
  await expect(confirmDialog(ava.page, 'Remove Ben?')).toBeVisible();
  await confirmButton(ava.page).click();

  await expectRemoved(ben.page, 'Ava');
  await expect(seatsPill(cleo.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
});

test('host removes a player mid-game; the others play on', async ({ players }) => {
  const all = await players(3);
  const [ava, ben, cleo] = all;
  await gatherParty(ava, [ben, cleo]);
  for (const p of all) await markReady(p.page);
  await startGame(ava, all);

  await hostAction(ava.page, 'remove');
  await ava.page.getByRole('button', { name: 'Remove Cleo from this game' }).click();
  await expect(confirmDialog(ava.page, 'Remove Cleo from this game?')).toBeVisible();
  await confirmButton(ava.page).click();

  await expectRemoved(cleo.page, 'Ava');
  for (const p of [ava, ben]) await expect(gameBoard(p.page)).toBeVisible();
});

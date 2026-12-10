import { expect, test } from '../support/fixtures';
import { callNumber, confirmButton, confirmDialog, hostAction, gatherParty, markReady, setupBoard, startGame, turnHolder } from '../support/game';

test('host ends the game: everyone goes back to arranging, told who ended it', async ({ players }) => {
  const all = await players(3);
  const [ava, ben, cleo] = all;
  await gatherParty(ava, [ben, cleo]);
  const first = (await setupBoard(ava.page))[0];
  for (const p of all) await markReady(p.page);
  await startGame(ava, all);
  await callNumber(await turnHolder(all), first, all);

  await hostAction(ava.page, 'end');
  await expect(confirmDialog(ava.page, 'End the game for everyone?')).toBeVisible();
  await confirmButton(ava.page).click();

  for (const p of [ben, cleo]) {
    const told = p.page.getByRole('dialog').getByText('Ava ended the game', { exact: true });
    await expect(told).toBeVisible();
    await p.page.getByRole('dialog').getByRole('button', { name: 'Arrange my board' }).click();
    await expect(told).toBeHidden();
  }
  for (const p of all) {
    await expect(p.page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
    await expect(p.page.locator('.board--setup [data-index]')).toHaveCount(25);
  }
});

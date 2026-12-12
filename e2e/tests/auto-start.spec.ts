import { expect, test } from '../support/fixtures';
import { autoStart, confirmButton, gameBoard, gatherParty, markReady } from '../support/game';

/*
 * Auto-start runs on the real server timing: 5 s from the moment everyone is
 * ready. "Within ~7 s" leaves room for the round trip, not for a second countdown.
 */
const STARTS_WITHIN = 7_000;

test('once everyone is ready the game starts by itself, nobody presses Start', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);
  for (const p of all) await markReady(p.page);

  // Both see the countdown; only the host gets Start now and Wait.
  for (const p of all) {
    await expect(autoStart(p.page)).toBeVisible();
    await expect(p.page.locator('.room__head h1')).toHaveText("Everyone's ready");
  }
  await expect(autoStart(ben.page).locator('.js-auto-start-text')).toHaveText(/^Starting in [1-5]…$/);
  await expect(ava.page.locator('.js-start-now')).toBeVisible();
  await expect(ava.page.locator('.js-wait')).toBeVisible();
  await expect(ben.page.locator('.js-start-now')).toHaveCount(0);
  await expect(ben.page.locator('.js-wait')).toHaveCount(0);

  for (const p of all) await expect(gameBoard(p.page)).toBeVisible({ timeout: STARTS_WITHIN });
});

test('going back to rearrange during the countdown stops it for everyone', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);
  for (const p of all) await markReady(p.page);
  for (const p of all) await expect(autoStart(p.page)).toBeVisible();

  // Phones show the button under the list, desktops beside the mini board: use whichever is on screen.
  await ben.page.getByRole('button', { name: /Rearrange/ }).filter({ visible: true }).first().click();
  // Confirm at once: the countdown keeps running while the sheet is open.
  await confirmButton(ben.page).click();

  await expect(autoStart(ava.page)).toHaveCount(0);
  await expect(ava.page.locator('.js-start')).toHaveText(/Waiting on Ben/);
  await expect(ava.page.locator('.js-start')).toBeDisabled();
  await expect(ben.page.locator('.board--setup [data-index]')).toHaveCount(25);

  // Ready again: a fresh countdown, and the game starts.
  await markReady(ben.page);
  await expect(autoStart(ava.page)).toBeVisible();
  for (const p of all) await expect(gameBoard(p.page)).toBeVisible({ timeout: STARTS_WITHIN });
});

test('the host presses Wait: no auto-start, the host starts by hand', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);
  for (const p of all) await markReady(p.page);
  await expect(autoStart(ava.page)).toBeVisible();

  await ava.page.locator('.js-wait').click();
  for (const p of all) await expect(autoStart(p.page)).toHaveCount(0);
  await expect(ben.page.locator('.room__acts .notice')).toHaveText('Ava will start the game.');
  await expect(ben.page.locator('.room__head h1')).toHaveText('Waiting for Ava to start');

  // Deliberately outlast the countdown it replaced: still arranging, nobody has a game board.
  await ava.page.waitForTimeout(STARTS_WITHIN);
  for (const p of all) {
    await expect(p.page.locator('main.room')).toBeVisible();
    await expect(gameBoard(p.page)).toHaveCount(0);
  }

  const start = ava.page.locator('.js-start');
  await expect(start).toHaveText(/Start game/);
  await start.click();
  for (const p of all) await expect(gameBoard(p.page)).toBeVisible();
});

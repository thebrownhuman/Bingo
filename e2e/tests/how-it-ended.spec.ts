import { expect, test } from '../support/fixtures';
import { arrange, callNumber, gatherParty, markReady, overHeading, playCalls, rigFrom, setupBoard, startGame, turnHolder } from '../support/game';

test('How it ended: replay my own board call by call, and a coach tip', async ({ players }) => {
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);

  // Ava wins on the last call; Ben's board never makes a line.
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);
  await playCalls([ava, ben], rig.calls.slice(0, -1));
  await callNumber(await turnHolder([ava, ben]), rig.calls.at(-1)!, [ava, ben]);
  await expect(overHeading(ben.page)).toHaveText('Ava wins');

  const page = ben.page;
  await page.getByRole('button', { name: 'How it ended' }).click();
  const dialog = page.getByRole('dialog', { name: 'How it ended' });
  // The container is zero-size; the sheet inside it is what shows.
  const sheet = dialog.locator('.dialog');
  await expect(dialog.getByRole('heading', { name: 'How it ended' })).toBeVisible();
  const total = rig.calls.length;
  await expect(dialog.locator('.js-step')).toHaveText('Your board at the start');
  await expect(dialog.locator('.cell.is-hit')).toHaveCount(0);

  // Next, then the arrow key: each call marks one more number on my board.
  await dialog.getByRole('button', { name: 'Next call' }).click();
  await expect(dialog.locator('.js-step')).toHaveText(`Call 1 of ${total}`);
  await expect(dialog.locator('.js-call')).toContainText(String(rig.calls[0]));
  await expect(dialog.locator('.cell.is-hit')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(dialog.locator('.js-step')).toHaveText(`Call 2 of ${total}`);
  await expect(dialog.locator('.cell.is-hit')).toHaveCount(2);
  await page.keyboard.press('ArrowLeft');
  await expect(dialog.locator('.js-step')).toHaveText(`Call 1 of ${total}`);

  // The last step: every call marked, still no line for Ben, and who won.
  await page.keyboard.press('End');
  await expect(dialog.locator('.js-step')).toHaveText(`Call ${total} of ${total}`);
  await expect(dialog.locator('.cell.is-hit')).toHaveCount(total);
  await expect(dialog.locator('.js-lines')).toHaveText('0 of 5 lines');
  await expect(dialog.locator('.js-end')).toContainText('Ava got BINGO.');

  // The coach, from Ben's own board: every line held a number nobody called,
  // and on some turn of his one of those would have finished a line.
  await expect(dialog.locator('.js-coach li').first()).toHaveText(/^On call \d+ you called \d+\. \d+ would have completed (a line|two lines|three lines)\.$/);
  await expect(dialog.locator('.js-coach')).toContainText(/You finished without a line\. Your nearest line needed one of [\d, ]+ or \d+\./);

  // Fits the screen: nothing sideways, on the phone too.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const box = (await sheet.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});

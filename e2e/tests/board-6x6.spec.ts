import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import {
  arrange,
  callNumber,
  gameBoard,
  gatherParty,
  linesCount,
  markReady,
  overHeading,
  playCalls,
  seatsPill,
  setupBoard,
  startGame,
  toast,
  turnHolder,
} from '../support/game';

/*
 * A 6x6 room: the host picks the bigger board in setup, every board is dealt
 * again with 1 to 36, and BINGO takes six of the fourteen lines.
 *
 * Rigging, like support/game.ts does for 5x5: lines W = rows 0 and 5 plus
 * columns 0, 2, 3 and 5 cover 28 cells. The other eight cells (columns 1 and
 * 4 of rows 1 to 4) sit in every other line, diagonals included, so calling
 * the 28 W numbers completes exactly those six lines and nothing else. The
 * last of them is cell 35, which closes row 5 and column 5 at once: before
 * it a board has four lines. A board with the eight spare numbers on
 * BLOCK_6 has a spare in all fourteen lines, so it never makes one.
 */
const OTHER_6 = [7, 10, 13, 16, 19, 22, 25, 28];
const WIN_6 = Array.from({ length: 36 }, (_, i) => i).filter((i) => !OTHER_6.includes(i));
const BLOCK_6 = [0, 7, 14, 21, 28, 35, 5, 30];

function rig6(reference: number[]) {
  const spare = OTHER_6.map((i) => reference[i]);
  return {
    calls: WIN_6.map((i) => reference[i]),
    blocked: BLOCK_6.map((i, k) => [i, spare[k]] as [number, number]),
  };
}

/** Picks the board size on the host's settings card (beside the board on desktops, under it on phones). */
async function pickBoard(page: Page, size: 5 | 6): Promise<void> {
  const group = page.getByRole('group', { name: 'Board' }).filter({ visible: true });
  await group.getByRole('button', { name: `${size} by ${size}` }).click();
  await expect(group.getByRole('button', { name: `${size} by ${size}` })).toHaveAttribute('aria-pressed', 'true');
}

const sorted = (ns: number[]) => [...ns].sort((a, b) => a - b);
const ONE_TO_36 = Array.from({ length: 36 }, (_, i) => i + 1);

test('the host picks 6x6: boards are dealt again with 1 to 36, and six lines win', async ({ players }) => {
  test.setTimeout(180_000);
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);

  // Ben is ready on a 5x5 board when the host changes the size: his board is cleared and he arranges again.
  await markReady(ben.page);
  await pickBoard(ava.page, 6);
  await expect(toast(ben.page, 'Ava set the board to 6x6.')).toBeVisible();
  await expect(ben.page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  expect(sorted(await setupBoard(ben.page, 6))).toEqual(ONE_TO_36);
  await expect(ben.page.locator('.js-board-ro').filter({ visible: true })).toHaveText('6×6 · 6 lines to win');
  await expect(ben.page.getByRole('group', { name: 'Board' })).toHaveCount(0);

  // Ava keeps her dealt board; Ben puts the spare numbers where he can never make a line.
  const rig = rig6(await setupBoard(ava.page, 6));
  expect(sorted(await setupBoard(ava.page, 6))).toEqual(ONE_TO_36);
  await arrange(ben.page, rig.blocked, 6);
  await markReady(ava.page);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);

  for (const p of [ava, ben]) {
    await expect(gameBoard(p.page).locator('.cell')).toHaveCount(36);
    await expect(gameBoard(p.page).getByRole('row')).toHaveCount(6);
    await expect(p.page.locator('.board-head .letter')).toHaveText(['B', 'I', 'N', 'G', 'O', '!']);
    await expect(p.page.locator('.board-head__lines')).toHaveText('0 of 6 lines');
  }

  // Every call but the last leaves Ava on four lines: five lines no longer win.
  await playCalls([ava, ben], rig.calls.slice(0, -1));
  await expect(linesCount(ava.page)).toHaveText('4');
  await expect(linesCount(ben.page)).toHaveText('0');
  await expect(overHeading(ava.page)).toHaveCount(0);

  await callNumber(await turnHolder([ava, ben]), rig.calls.at(-1)!, [ava, ben]);
  await expect(overHeading(ava.page)).toHaveText('You win!');
  await expect(overHeading(ben.page)).toHaveText('Ava wins');
  await expect(ben.page.locator('.over__sub')).toContainText('You had 0 of 6 lines.');

  // How it ended replays the 6x6 board to its six lines.
  await ava.page.getByRole('button', { name: 'How it ended' }).click();
  const dialog = ava.page.getByRole('dialog', { name: 'How it ended' });
  await expect(dialog.locator('.board .cell')).toHaveCount(36);
  await dialog.locator('.js-scrub').focus();
  await ava.page.keyboard.press('End');
  await expect(dialog.locator('.js-lines')).toHaveText('6 of 6 lines');
});

test('a bot re-arranges for 6x6 and plays the game to the end', async ({ players }) => {
  test.setTimeout(180_000);
  const [ava] = await players(1);
  await ava.page.getByRole('button', { name: 'Practice vs bot' }).click();
  const dialog = ava.page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /^Normal/ }).check();
  await dialog.getByRole('button', { name: 'Start practice', exact: true }).click();
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  await expect(seatsPill(ava.page)).toHaveAccessibleName(/^Players: 2 of \d seats filled$/);

  await pickBoard(ava.page, 6);
  expect(sorted(await setupBoard(ava.page, 6))).toEqual(ONE_TO_36);
  await markReady(ava.page);
  // The bot was un-readied by the change and readies again with a 6x6 board of its own.
  await startGame(ava, [ava]);
  await expect(gameBoard(ava.page).locator('.cell')).toHaveCount(36);

  const deadline = Date.now() + 150_000;
  while (!(await overHeading(ava.page).isVisible())) {
    expect(Date.now(), 'the 6x6 game against the bot ends').toBeLessThan(deadline);
    const open = ava.page.locator('.board .cell.is-open').first();
    if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    await ava.page.waitForTimeout(200);
  }
  // Someone finished six lines (a whole 6x6 game takes at least 24 calls).
  const lines = await ava.page.locator('.over__sub').textContent();
  expect(lines).not.toContain('Nobody finished');
});

test('the host switches back to 5x5 before the game, and the room plays 1 to 25 again', async ({ players }) => {
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);
  await pickBoard(ava.page, 6);
  expect(sorted(await setupBoard(ben.page, 6))).toEqual(ONE_TO_36);
  await pickBoard(ava.page, 5);
  await expect(toast(ben.page, 'Ava set the board to 5x5.')).toBeVisible();
  expect(sorted(await setupBoard(ben.page, 5))).toEqual(ONE_TO_36.slice(0, 25));
  await expect(ben.page.locator('.js-board-ro').filter({ visible: true })).toHaveText('5×5 · 5 lines to win');
});

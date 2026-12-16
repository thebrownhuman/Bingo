import type { Page } from '@playwright/test';
import { cspViolations, enforceProductionCsp } from '../support/csp';
import { expect, test } from '../support/fixtures';
import {
  arrange,
  callNumber,
  gatherParty,
  markReady,
  openRoomMenu,
  overHeading,
  playCalls,
  rigFrom,
  setupBoard,
  startGame,
  turnHolder,
} from '../support/game';

/** The viewer's own row: other tests' players can share a display name, never the highlight. */
function myRow(page: Page) {
  return page.locator('.js-row[aria-current="true"]');
}

test('the winner of a game shows up on the leaderboard, highlighted, with the win', async ({ players }) => {
  const [ava, ben] = await players(2);
  const violations = [ava, ben].map((p) => cspViolations(p.page));
  for (const p of [ava, ben]) {
    await enforceProductionCsp(p.context);
    await p.page.reload();
    await expect(p.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  }

  // Before any game: Ava has no row on the board.
  await ava.page.getByRole('button', { name: 'Leaderboard', exact: true }).click();
  await expect(ava.page).toHaveURL(/\/leaderboard$/);
  await expect(ava.page.getByRole('tab', { name: 'This season' })).toHaveAttribute('aria-selected', 'true');
  await ava.page.getByRole('tab', { name: 'All time' }).click();
  await expect(ava.page.getByRole('tab', { name: 'All time' })).toHaveAttribute('aria-selected', 'true');
  await expect(ava.page.locator('.js-row, .js-empty').first()).toBeVisible();
  await expect(myRow(ava.page)).toHaveCount(0);
  await ava.page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(ava.page).toHaveURL(/\/lobby$/);

  // A short rigged game that Ava wins.
  await gatherParty(ava, [ben]);
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);
  await playCalls([ava, ben], rig.calls.slice(0, -1));
  await callNumber(await turnHolder([ava, ben]), rig.calls.at(-1)!, [ava, ben]);
  await expect(overHeading(ava.page)).toHaveText('You win!');

  // From the finished room's menu, Ava finds herself on the board with the win.
  await openRoomMenu(ava.page);
  await ava.page.getByRole('menuitem', { name: 'Leaderboard' }).click();
  await expect(ava.page).toHaveURL(/\/leaderboard$/);
  await expect(myRow(ava.page)).toHaveCount(1);
  await expect(myRow(ava.page).locator('.lb__n')).toHaveText(/Ava\s*You/);
  await expect(myRow(ava.page).locator('.lb__w')).toHaveText(/1\s*win$/);
  await expect(myRow(ava.page).locator('.lb__s')).toHaveText('1 game · 100% won');

  // It counts this week too.
  await ava.page.getByRole('tab', { name: 'This week' }).click();
  await expect(ava.page.getByRole('tab', { name: 'This week' })).toHaveAttribute('aria-selected', 'true');
  await expect(myRow(ava.page).locator('.lb__w')).toHaveText(/1\s*win$/);

  // Back returns to the finished room.
  await ava.page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(ava.page).toHaveURL(/\/room\//);
  await expect(overHeading(ava.page)).toHaveText('You win!');

  // Ben, from the lobby: on the board with the loss, ranked below Ava's win.
  await ben.page.getByRole('button', { name: 'Back to lobby' }).click();
  await expect(ben.page).toHaveURL(/\/lobby$/);
  await ben.page.getByRole('button', { name: 'Leaderboard', exact: true }).click();
  await expect(myRow(ben.page).locator('.lb__n')).toHaveText(/Ben\s*You/);
  await expect(myRow(ben.page).locator('.lb__w')).toHaveText(/0\s*wins$/);
  await expect(myRow(ben.page).locator('.lb__s')).toHaveText('1 game · 0% won');

  expect(violations.flat()).toEqual([]);
});

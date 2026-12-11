import type { Page } from '@playwright/test';
import { cspViolations, enforceProductionCsp } from '../support/csp';
import { expect, test } from '../support/fixtures';
import { callNumber, gatherParty, markReady, setupBoard, startGame, turnHolder } from '../support/game';

/*
 * Quick emoji reactions: a fixed set of six, sent by id, shown floating over
 * the room with the sender's name for about 2 s. No text, nothing stored.
 */

function react(page: Page, label: string) {
  return page.getByRole('button', { name: `React with ${label}` }).click();
}

function floats(page: Page) {
  return page.locator('.rx-float');
}

test('one player reacts and the other sees it, in setup and in game, without blocking the board', async ({ players }) => {
  const [ava, ben] = await players(2);
  const violations = [ava, ben].map((p) => cspViolations(p.page));
  for (const p of [ava, ben]) {
    await enforceProductionCsp(p.context);
    await p.page.reload();
    await expect(p.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  }
  await gatherParty(ava, [ben]);

  // Setup: Ben reacts; he sees his own at once, Ava sees it with his name.
  await expect(ben.page.getByRole('group', { name: 'Send a reaction' }).getByRole('button')).toHaveCount(6);
  await react(ben.page, 'Fire');
  await expect(floats(ben.page).filter({ hasText: '🔥' }).filter({ hasText: 'You' })).toBeVisible();
  const seen = floats(ava.page).filter({ hasText: '🔥' });
  await expect(seen).toContainText(ben.user.displayName);
  // Gone after about two seconds.
  await expect(floats(ava.page)).toHaveCount(0, { timeout: 5_000 });

  await setupBoard(ava.page);
  await setupBoard(ben.page);
  await markReady(ava.page);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);

  // In game: Ava taps one emoji five times in a row; the limit lets three through.
  for (let i = 0; i < 5; i++) await react(ava.page, 'Party');
  await expect(floats(ben.page).filter({ hasText: ava.user.displayName })).toHaveCount(3);
  await expect(floats(ava.page)).toHaveCount(3);

  // While they float, whoever's turn it is can still tap a cell on the board.
  const caller = await turnHolder([ava, ben]);
  const cell = caller.page.locator('.board .cell.is-open').first();
  await expect(floats(caller.page).first()).toBeVisible();
  // A trial click fails if anything on top (a float) would take the tap.
  await cell.click({ trial: true, timeout: 2_000 });
  await callNumber(caller, Number(await cell.innerText()), [ava, ben]);

  await expect(floats(ben.page)).toHaveCount(0, { timeout: 5_000 });
  expect(violations.flat()).toEqual([]);
});

import type { Page } from '@playwright/test';
import { cspViolations, enforceProductionCsp } from '../support/csp';
import { expectShareCard } from '../support/share';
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
  rigFrom,
  setupBoard,
  startGame,
  turnHolder,
} from '../support/game';

/** True once canvas-confetti has sized the game-over canvas to the screen, which it does as it fires. */
function burstFired(page: Page): Promise<boolean> {
  return page
    .locator('canvas.burst')
    .evaluate((c: HTMLCanvasElement) => c.width > 0 && c.width === Math.floor(c.getBoundingClientRect().width));
}

test('two players: tap-to-swap, ready up, play to a single winner', async ({ players }) => {
  const [ava, ben] = await players(2);
  // Play under the production CSP, watching for anything it refuses (confetti, sounds, speech).
  // Voice is off by default, so both turn it on to have the calls spoken here too.
  const violations = [ava, ben].map((p) => cspViolations(p.page));
  for (const p of [ava, ben]) {
    await enforceProductionCsp(p.context);
    await p.page.evaluate(() => localStorage.setItem('bingo-party-voice', '1'));
    await p.page.reload();
    await expect(p.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  }
  await gatherParty(ava, [ben]);

  // Ava keeps her shuffled board; Ben moves six numbers so he can never make a line.
  const rig = rigFrom(await setupBoard(ava.page));

  // Start is blocked until everyone is ready.
  await markReady(ava.page);
  await expect(ava.page.locator('.js-start')).toBeDisabled();
  await expect(ava.page.locator('.js-start')).toHaveText(/Waiting on/);

  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);

  // Every call but the last leaves Ava short of five lines.
  await playCalls([ava, ben], rig.calls.slice(0, -1));
  // The last number is the corner that closes row 4 and column 4.
  await expect(linesCount(ava.page)).toHaveText('3');
  await expect(linesCount(ben.page)).toHaveText('0');

  const last = rig.calls.at(-1)!;
  await callNumber(await turnHolder([ava, ben]), last, [ava, ben]);

  await expect(overHeading(ava.page)).toHaveText('You win!');
  await expect(overHeading(ben.page)).toHaveText('Ava wins');
  for (const p of [ava, ben]) await expect(gameBoard(p.page)).toHaveCount(0);
  await expect(ava.page.getByRole('button', { name: 'Play again' })).toBeVisible();
  await expect(ben.page.getByRole('button', { name: 'Play again' })).toHaveCount(0);
  await expect(ben.page.getByRole('button', { name: 'Back to lobby' })).toBeVisible();

  // The winner's big burst and the light one for Ben both fire with nothing refused.
  for (const p of [ava, ben]) await expect.poll(() => burstFired(p.page)).toBe(true);

  // Share result: the winner's and the loser's own card is a PNG, saved here (no file sharing) or
  // handed to the share sheet (file sharing), and the production CSP refuses none of it.
  for (const p of [ava, ben]) await expectShareCard(p.page, 'Share result');
  expect(violations.flat()).toEqual([]);
});

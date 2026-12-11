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

test('two players: tap-to-swap, ready up, play to a single winner', async ({ players }) => {
  const [ava, ben] = await players(2);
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
});

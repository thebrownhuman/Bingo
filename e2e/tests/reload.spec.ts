import { expect, test } from '../support/fixtures';
import {
  arrange,
  calledOnBoard,
  gameBoard,
  gatherParty,
  linesCount,
  markReady,
  playCalls,
  rigFrom,
  setupBoard,
  startGame,
} from '../support/game';

test('reloading mid-game restores the board, the calls and the lines', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, all);

  // Row 0 is the first five numbers of the plan: Ava has one line.
  await playCalls(all, rig.calls.slice(0, 6));
  await expect(linesCount(ava.page)).toHaveText('1');
  const called = await calledOnBoard(ava.page);
  expect(called).toHaveLength(6);

  for (const p of all) {
    await p.page.reload();
    await expect(gameBoard(p.page)).toBeVisible();
    await expect.poll(() => calledOnBoard(p.page)).toEqual(called);
  }
  await expect(linesCount(ava.page)).toHaveText('1');
  await expect(linesCount(ben.page)).toHaveText('0');

  // And the game carries on.
  await playCalls(all, rig.calls.slice(6, 7));
  await expect.poll(() => calledOnBoard(ben.page)).toHaveLength(7);
});

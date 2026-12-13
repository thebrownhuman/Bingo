import { expect, test } from '../support/fixtures';
import { arrange, gameBoard, gatherParty, markReady, playCalls, rigFrom, setupBoard, startGame, stripEntry, toast } from '../support/game';

/** The board's one-away state, set from the player's own board only. */
const oneAway = (page: import('@playwright/test').Page) => page.locator('.board-wrap');

test('one number from BINGO: the board says so, and each rival on 4 lines gets one toast', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);

  // Both boards win on lines W (rows 0 and 4, columns 0, 2 and 4). Cell 1 sits on row 0
  // only, so holding its number back leaves both on 4 lines, one call from BINGO.
  const reference = await setupBoard(ava.page);
  const rig = rigFrom(reference);
  const last = reference[1];
  await markReady(ava.page);
  await arrange(ben.page, [...rig.winner, [1, last]]);
  await markReady(ben.page);
  await startGame(ava, all);

  for (const p of all) await expect(oneAway(p.page)).toHaveAttribute('data-one-away', 'false');

  await playCalls(all, rig.calls.filter((n) => n !== last));

  for (const [me, rival] of [[ava, ben], [ben, ava]] as const) {
    await expect(me.page.locator('.board-head b')).toHaveText('4');
    await expect(oneAway(me.page)).toHaveAttribute('data-one-away', 'true');
    // The number that would do it glows on my own board.
    await expect(gameBoard(me.page).locator('.cell.is-key')).toHaveText(String(last));
    await expect(gameBoard(me.page).locator('.cell.is-near')).toHaveCount(5);
    await expect(toast(me.page, `${rival.name} has 4 lines!`)).toHaveCount(1);
    await expect(stripEntry(me.page, rival.name)).toHaveAttribute('data-hot', 'true');
    await expect(stripEntry(me.page, me.name)).not.toHaveAttribute('data-hot', 'true');
  }
});

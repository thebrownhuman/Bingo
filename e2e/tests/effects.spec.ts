import { expect, test } from '../support/fixtures';
import { arrange, gameBoard, gatherParty, markReady, overHeading, playCalls, rigFrom, setupBoard, startGame, stripEntry, toast, watchToasts } from '../support/game';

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

  // Toasts close by themselves after 2 s: write down each one as it shows.
  const seen = await Promise.all(all.map((p) => watchToasts(p.page)));
  const rivalToasts = async (i: number, name: string) => (await seen[i]()).filter((t) => t.text.startsWith(`${name} has 4 lines!`));

  await playCalls(all, rig.calls.filter((n) => n !== last));

  for (const [i, me, rival] of [[0, ava, ben], [1, ben, ava]] as const) {
    await expect(me.page.locator('.board-head b')).toHaveText('4');
    await expect(oneAway(me.page)).toHaveAttribute('data-one-away', 'true');
    // The number that would do it glows on my own board.
    await expect(gameBoard(me.page).locator('.cell.is-key')).toHaveText(String(last));
    await expect(gameBoard(me.page).locator('.cell.is-near')).toHaveCount(5);
    await expect.poll(async () => (await rivalToasts(i, rival.name)).length).toBe(1);
    // At the top, under the top bar (never over its buttons), with a × big enough to tap.
    for (const t of await rivalToasts(i, rival.name)) {
      expect(t.top, 'toast stack top').toBeGreaterThanOrEqual(t.barBottom);
      expect(t.top, 'toast stack top').toBeLessThan(t.innerHeight / 3);
      expect(t.closeWidth, 'toast × width').toBeGreaterThanOrEqual(44);
      expect(t.closeHeight, 'toast × height').toBeGreaterThanOrEqual(44);
    }
    await expect(stripEntry(me.page, rival.name)).toHaveAttribute('data-hot', 'true');
    await expect(stripEntry(me.page, me.name)).not.toHaveAttribute('data-hot', 'true');
  }

  // Nobody has to close them: they go by themselves.
  for (const p of all) await expect(p.page.locator('.toast')).toHaveCount(0, { timeout: 5_000 });

  // The last number finishes the game. The results carry no "4 lines" news.
  await playCalls(all, [last]);
  for (const [i, p, rival] of [[0, ava, ben], [1, ben, ava]] as const) {
    await expect(overHeading(p.page)).toBeVisible();
    await expect(toast(p.page, 'has 4 lines!')).toHaveCount(0);
    expect(await rivalToasts(i, rival.name)).toHaveLength(1);
  }
});

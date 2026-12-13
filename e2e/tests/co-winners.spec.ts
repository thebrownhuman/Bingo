import { expect, test } from '../support/fixtures';
import { arrange, gatherParty, markReady, overHeading, playCalls, rigFrom, setupBoard, startGame } from '../support/game';

test('four players: three reach BINGO on the same call and all are co-winners', async ({ players }) => {
  const all = await players(4);
  const [ava, ben, cleo, dev] = all;
  await gatherParty(ava, [ben, cleo, dev]);

  // Ava's shuffled board sets the plan; Ben and Cleo copy her six "spare" cells,
  // so all three finish line five on the last call. Dev can never make a line.
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await Promise.all([
    arrange(ben.page, rig.winner).then(() => markReady(ben.page)),
    arrange(cleo.page, rig.winner).then(() => markReady(cleo.page)),
    arrange(dev.page, rig.blocked).then(() => markReady(dev.page)),
  ]);
  await startGame(ava, all);

  await playCalls(all, rig.calls);

  for (const p of all) {
    const heading = overHeading(p.page);
    await expect(heading).toHaveText(/ win$/);
    for (const winner of [ava, ben, cleo]) {
      await expect(heading).toContainText(winner === p ? 'You' : winner.name);
    }
    await expect(heading).not.toContainText('Dev');
    await expect(p.page.locator('.stamp')).toHaveText('Bingo · co-winners');
    await expect(p.page.locator('.over__sub')).toContainText(/got BINGO together\. Last call: \d+ by /);
    await expect(p.page.locator('.over .win')).toHaveCount(3);
  }
  await expect(dev.page.locator('.over__sub')).toContainText(/You had [0-4] of 5 lines/);
  // "You" comes first for a co-winner.
  await expect(overHeading(ben.page)).toHaveText(/^You, /);
});

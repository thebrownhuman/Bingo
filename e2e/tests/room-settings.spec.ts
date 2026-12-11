import { expect, test } from '../support/fixtures';
import { gatherParty, latestCall, markReady, startGame, toast, turnHolder } from '../support/game';

/*
 * Room settings run on the real server timings: the default turn is 30 s, so
 * an auto-call well before that proves the room's own 15 s limit is used.
 */
const TURN = 15_000;

test('the host picks a 15 s turn limit and an idle player is auto-called after about 15 s', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);

  // Phones show the card under the board, desktops beside it: pick whichever is on screen.
  const turnTime = ava.page.getByRole('group', { name: 'Turn time' }).filter({ visible: true });
  await turnTime.getByRole('button', { name: '15 seconds' }).click();
  await expect(turnTime.getByRole('button', { name: '15 seconds' })).toHaveAttribute('aria-pressed', 'true');
  await expect(turnTime.getByRole('button', { name: '30 seconds' })).toHaveAttribute('aria-pressed', 'false');

  // Ben can't change them, but hears about the change and reads the new limit.
  await expect(toast(ben.page, 'Ava set the turn limit to 15 seconds.')).toBeVisible();
  await expect(ben.page.getByRole('group', { name: 'Turn time' })).toHaveCount(0);
  await expect(ben.page.locator('.js-turn-ro').filter({ visible: true })).toHaveText('15 seconds');

  await markReady(ava.page);
  await markReady(ben.page);
  await startGame(ava, all);
  for (const p of all) await expect(p.page.locator('.js-settings-summary')).toHaveText('15 s turns');

  // Nobody calls: the first turn holder is auto-called once their 15 s run out.
  const holder = await turnHolder(all);
  const name = holder === ava ? 'Ava' : 'Ben';
  const watcher = holder === ava ? ben : ava;
  const started = Date.now();
  await expect(latestCall(watcher.page)).toHaveText(new RegExp(`^\\d+ auto-called for ${name}$`), { timeout: TURN + 8_000 });
  const waited = Date.now() - started;
  expect(waited).toBeGreaterThan(TURN - 5_000);
  expect(waited).toBeLessThan(TURN + 8_000);
  await expect(toast(watcher.page, `${name}'s 15 seconds ran out.`)).toBeVisible();
  await expect(toast(holder.page, 'Your 15 seconds ran out.')).toBeVisible();
});

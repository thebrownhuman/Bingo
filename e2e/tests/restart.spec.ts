import type { Page } from '@playwright/test';
import { CONTROL_PORT } from '../support/env';
import { expect, test } from '../support/fixtures';
import {
  arrange,
  callNumber,
  calledOnBoard,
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

/*
 * The server is restarted in place (scripts/start-server.cjs): it closes the
 * way it does on SIGTERM, saving every live room, and boots again on the same
 * port. Pages are never reloaded: the client has to find its way back alone.
 * This runs in its own Playwright project, after every other test, since the
 * whole server goes down for a moment.
 */
test.describe.configure({ mode: 'serial' });

async function restartServer(options: { dropRooms?: boolean } = {}): Promise<void> {
  const query = options.dropRooms ? '?dropRooms=1' : '';
  const res = await fetch(`http://127.0.0.1:${CONTROL_PORT}/restart${query}`, { method: 'POST' });
  expect(res.status, await res.text()).toBe(204);
}

/** Tags the page, so a later check can tell that it was never reloaded. */
async function tagPage(page: Page): Promise<void> {
  await page.evaluate(() => ((window as unknown as { e2eTag: boolean }).e2eTag = true));
}
function stillTagged(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as { e2eTag?: boolean }).e2eTag === true);
}

test('a game in progress survives a server restart and plays on to a win', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  const code = await gatherParty(ava, [ben]);
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, all);

  await playCalls(all, rig.calls.slice(0, 6));
  await expect(linesCount(ava.page)).toHaveText('1');
  const called = await calledOnBoard(ava.page);
  expect(called).toHaveLength(6);
  for (const p of all) await tagPage(p.page);

  await restartServer();

  for (const p of all) {
    await expect(p.page).toHaveURL(new RegExp(`/room/${code}$`));
    await expect(gameBoard(p.page)).toBeVisible();
    await expect.poll(() => calledOnBoard(p.page), { timeout: 20_000 }).toEqual(called);
    expect(await stillTagged(p.page), `${p.name}'s page was not reloaded`).toBe(true);
  }
  await expect(linesCount(ava.page)).toHaveText('1');
  await expect(linesCount(ben.page)).toHaveText('0');

  // Play on to the win the rig sets up for Ava.
  await playCalls(all, rig.calls.slice(6, -1));
  await expect(linesCount(ava.page)).toHaveText('3');
  await callNumber(await turnHolder(all), rig.calls.at(-1)!, all);
  await expect(overHeading(ava.page)).toHaveText('You win!');
  await expect(overHeading(ben.page)).toHaveText('Ava wins');
});

test('a party that does not come back after a restart sends everyone to the lobby with a message', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  const code = await gatherParty(ava, [ben]);
  for (const p of all) await tagPage(p.page);

  // As if the saved room were lost (expired or unreadable) across the restart.
  await restartServer({ dropRooms: true });

  for (const p of all) {
    await expect(p.page.getByText(`You're no longer in room ${code}`)).toBeVisible({ timeout: 20_000 });
    await expect(p.page).toHaveURL(/\/lobby$/);
    expect(await stillTagged(p.page), `${p.name}'s page was not reloaded`).toBe(true);
  }
});

test('a series score survives a server restart', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);
  const series = ava.page.getByRole('group', { name: 'Series' }).filter({ visible: true });
  await series.getByRole('button', { name: 'Best of 3' }).click();
  await expect(series.getByRole('button', { name: 'Best of 3' })).toHaveAttribute('aria-pressed', 'true');

  // Ava wins game 1 of the series, and the host goes back to setup.
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, all);
  await playCalls(all, rig.calls);
  await expect(overHeading(ava.page)).toHaveText('You win!');
  await ava.page.getByRole('button', { name: 'Play again' }).click();
  await expect(series.getByRole('button', { name: 'Off' })).toBeDisabled();
  for (const p of all) await tagPage(p.page);

  await restartServer();

  // The lock comes back with the room (no running score is shown mid-series).
  for (const p of all) {
    await expect(p.page.locator('.js-series-ro, .js-series-locked').filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
    expect(await stillTagged(p.page), `${p.name}'s page was not reloaded`).toBe(true);
  }
  await expect(series.getByRole('button', { name: 'Best of 3' })).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  await expect(series.getByRole('button', { name: 'Off' })).toBeDisabled();

  // And so does the score: Ava's game 1 win counts, so game 2 takes the series 2-0.
  const rig2 = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig2.blocked);
  await markReady(ben.page);
  await startGame(ava, all);
  await playCalls(all, rig2.calls);
  await expect(ava.page.locator('.js-series-win')).toHaveText('You win the series 2–0');
  await expect(ben.page.locator('.js-series-win')).toHaveText('Ava wins the series 2–0');
});

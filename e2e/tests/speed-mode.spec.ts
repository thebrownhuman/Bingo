import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { calledOnBoard, gatherParty, latestCall, markReady, seatsPill, setupBoard, startGame, toast, turnBanner, turnHolder } from '../support/game';

/*
 * A Speed room: the host switches it on in setup, every turn is 10 s and bots
 * play fast. The turn picker and the bot picker lock while it is on, and give
 * the host's own choices back when it is switched off. A player who lets the
 * 10 s run out has a number called for them, on the server's real clock.
 */
const group = (page: Page, name: string) => page.getByRole('group', { name }).filter({ visible: true });
const pressed = (page: Page, groupName: string, button: string) => group(page, groupName).getByRole('button', { name: button });

async function pickSpeed(page: Page, on: boolean): Promise<void> {
  await group(page, 'Speed').getByRole('button', { name: on ? 'On' : 'Off', exact: true }).click();
  await expect(group(page, 'Speed').getByRole('button', { name: on ? 'On' : 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
}

test('Speed locks the turn limit and bot speed, turning it off gives them back, and an idle turn is auto-called after 10 s', async ({ players }) => {
  test.setTimeout(150_000);
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);

  // The host's own choices first: a 60 s turn and relaxed bots.
  await pressed(ava.page, 'Turn time', '60 seconds').click();
  await expect(pressed(ava.page, 'Turn time', '60 seconds')).toHaveAttribute('aria-pressed', 'true');
  await pressed(ava.page, 'Bot speed', 'Relaxed').click();
  await expect(pressed(ava.page, 'Bot speed', 'Relaxed')).toHaveAttribute('aria-pressed', 'true');

  // Speed on: Ben hears about it and reads it; the host's two pickers are locked, with the reason.
  await pickSpeed(ava.page, true);
  await expect(toast(ben.page, 'Ava turned Speed on.')).toBeVisible();
  await expect(ben.page.locator('.js-speed-ro').filter({ visible: true })).toHaveText('On');
  await expect(ben.page.locator('.js-turn-ro').filter({ visible: true })).toHaveText('10 seconds');
  await expect(ben.page.locator('.js-bots-ro').filter({ visible: true })).toHaveText('Fast');
  await expect(group(ben.page, 'Speed')).toHaveCount(0);
  for (const name of ['15 seconds', '30 seconds', '60 seconds', '90 seconds']) {
    await expect(pressed(ava.page, 'Turn time', name)).toBeDisabled();
    await expect(pressed(ava.page, 'Turn time', name)).toHaveAttribute('aria-pressed', 'false');
  }
  for (const name of ['Relaxed', 'Normal', 'Fast']) await expect(pressed(ava.page, 'Bot speed', name)).toBeDisabled();
  await expect(pressed(ava.page, 'Bot speed', 'Fast')).toHaveAttribute('aria-pressed', 'true');
  await expect(ava.page.locator('.js-speed-locked').filter({ visible: true })).toContainText('Locked by Speed');
  await expect(ava.page.locator('.js-speed-locked').filter({ visible: true })).toContainText('Your 60 s and relaxed bots come back');

  // Speed off: the 60 s turn and relaxed bots are back, as the host left them.
  await pickSpeed(ava.page, false);
  await expect(toast(ben.page, 'Ava turned Speed off.')).toBeVisible();
  await expect(pressed(ava.page, 'Turn time', '60 seconds')).toHaveAttribute('aria-pressed', 'true');
  await expect(pressed(ava.page, 'Turn time', '60 seconds')).toBeEnabled();
  await expect(pressed(ava.page, 'Bot speed', 'Relaxed')).toHaveAttribute('aria-pressed', 'true');
  await expect(pressed(ava.page, 'Bot speed', 'Relaxed')).toBeEnabled();
  await expect(ben.page.locator('.js-turn-ro').filter({ visible: true })).toHaveText('60 seconds');
  await expect(ava.page.locator('.js-speed-badge')).toHaveCount(0);

  // On again, and start.
  await pickSpeed(ava.page, true);
  await markReady(ava.page);
  await markReady(ben.page);
  await startGame(ava, all);
  for (const p of all) {
    await expect(p.page.locator('.js-speed-badge')).toBeVisible();
    await expect(p.page.locator('.js-settings-summary')).toContainText('10 s turns');
    const left = Number((await turnBanner(p.page).getByRole('timer').getAttribute('aria-label'))!.split(' ')[0]);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(10);
  }

  // Nobody calls: the turn holder is auto-called once their 10 s (plus a short grace) run out, not the 60 s.
  const holder = await turnHolder(all);
  const name = holder === ava ? 'Ava' : 'Ben';
  const watcher = holder === ava ? ben : ava;
  const started = Date.now();
  await expect(latestCall(watcher.page)).toHaveText(new RegExp(`^\\d+ auto-called for ${name}$`), { timeout: 10_000 + 8_000 });
  const waited = Date.now() - started;
  expect(waited).toBeGreaterThan(5_000);
  expect(waited).toBeLessThan(10_000 + 8_000);
  await expect(toast(watcher.page, `${name}'s 10 seconds ran out.`)).toBeVisible();
  await expect(toast(holder.page, 'Your 10 seconds ran out.')).toBeVisible();
});

test('a bot keeps up in a Speed room: it calls within a couple of seconds, turn after turn', async ({ players }) => {
  test.setTimeout(150_000);
  const [ava] = await players(1);
  await ava.page.getByRole('button', { name: 'Practice vs bot' }).click();
  const dialog = ava.page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /^Lethal/ }).check();
  await dialog.getByRole('button', { name: 'Start practice', exact: true }).click();
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  await expect(seatsPill(ava.page)).toHaveAccessibleName(/^Players: 2 of \d seats filled$/);

  // The bot sits on the host's relaxed pace until Speed is switched on.
  await pressed(ava.page, 'Bot speed', 'Relaxed').click();
  await expect(pressed(ava.page, 'Bot speed', 'Relaxed')).toHaveAttribute('aria-pressed', 'true');
  await pickSpeed(ava.page, true);
  await setupBoard(ava.page);
  await markReady(ava.page);
  await startGame(ava, [ava]);
  await expect(ava.page.locator('.js-speed-badge')).toBeVisible();

  // Ava calls at once each time; the bot's reply must follow well inside the 10 s turn.
  const worst: number[] = [];
  for (let round = 0; round < 3; round++) {
    await expect(ava.page.locator('.board .cell.is-open').first()).toBeVisible({ timeout: 12_000 });
    const before = (await calledOnBoard(ava.page)).length;
    await ava.page.locator('.board .cell.is-open').first().click();
    const sent = Date.now();
    await expect.poll(async () => (await calledOnBoard(ava.page)).length, { timeout: 8_000, intervals: [100] }).toBeGreaterThanOrEqual(before + 2);
    worst.push(Date.now() - sent);
  }
  for (const ms of worst) expect(ms).toBeLessThan(5_000);
  await expect(latestCall(ava.page)).not.toContainText('auto-called');
});

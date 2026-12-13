import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import { arrange, gatherParty, markReady, overHeading, playCalls, rigFrom, setupBoard, startGame, toast } from '../support/game';

/*
 * Series play: the host picks best of 3; every game's winner scores a point,
 * the score shows in the game bar and on the results screen, and the first
 * to 2 is crowned. The crown stays in the room until the next game starts a
 * new series.
 */

/** One game where `winner` gets BINGO on the last call and `loser` never makes a line. */
async function playGame(host: Player, winner: Player, loser: Player): Promise<void> {
  const rig = rigFrom(await setupBoard(winner.page));
  await markReady(winner.page);
  await arrange(loser.page, rig.blocked);
  await markReady(loser.page);
  await startGame(host, [winner, loser]);
  await playCalls([winner, loser], rig.calls);
  await expect(overHeading(winner.page)).toHaveText('You win!');
}

const seriesGroup = (page: Page) => page.getByRole('group', { name: 'Series' }).filter({ visible: true });
const chip = (page: Page) => page.locator('.topbar .js-series-chip');

/** Nothing on the page is wider than the window, and the score chip is fully on screen. */
async function expectFits(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await expect(chip(page)).toBeVisible();
  const fit = await page.evaluate(() => {
    const box = document.querySelector('.topbar .js-series-chip')!.getBoundingClientRect();
    return { docW: document.documentElement.scrollWidth, innerW: window.innerWidth, left: box.left, right: box.right };
  });
  expect(fit.docW, `page width at ${width}x${height}`).toBeLessThanOrEqual(fit.innerW);
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right, `chip right edge at ${width}x${height}`).toBeLessThanOrEqual(fit.innerW);
}

test('a best of 3: the score runs across rematches and the champion is crowned', async ({ players }, testInfo) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);

  // The host picks best of 3; Ben hears about it and reads it.
  await seriesGroup(ava.page).getByRole('button', { name: 'Best of 3' }).click();
  await expect(seriesGroup(ava.page).getByRole('button', { name: 'Best of 3' })).toHaveAttribute('aria-pressed', 'true');
  await expect(toast(ben.page, 'Ava set the series to best of 3.')).toBeVisible();
  await expect(ben.page.locator('.js-series-ro').filter({ visible: true })).toHaveText('Best of 3');

  // Game 1: Ava wins. The results show the score.
  await playGame(ava, ava, ben);
  for (const p of all) {
    await expect(p.page.locator('.js-series-over')).toBeVisible();
    await expect(p.page.locator('.js-series-row').first()).toContainText('Ava');
    await expect(p.page.locator('.js-series-row td').first()).toHaveText('1');
  }
  await expect(ava.page.locator('.js-again')).toHaveText('Play again');

  // Mid-series the setting is locked.
  await ava.page.locator('.js-again').click();
  await expect(seriesGroup(ava.page).getByRole('button', { name: 'Off' })).toBeDisabled();
  await expect(ava.page.locator('.js-series-locked').filter({ visible: true })).toHaveText('Locked until this series is won.');

  // Game 2: the chip shows the running score in the game bar, and fits small phones.
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, all);
  for (const p of all) {
    await expect(chip(p.page)).toHaveText(/^\s*Bo3\s*·\s*Ava\s*1\s*–\s*Ben\s*0\s*$/);
    await expect(chip(p.page)).toHaveAttribute('aria-label', /Best of 3 series, first to 2 wins\. (Ava|You) 1, (Ben|You) 0\./);
  }
  if (testInfo.project.name === 'phone') {
    const before = ben.page.viewportSize()!;
    await expectFits(ben.page, 320, 568);
    await expectFits(ben.page, 390, 664);
    await ben.page.setViewportSize(before);
  }
  // Tap for the full table.
  await chip(ben.page).click();
  const dialog = ben.page.getByRole('dialog', { name: 'Series · best of 3' });
  await expect(dialog.getByRole('heading', { name: 'Series · best of 3' })).toBeVisible();
  await expect(dialog.locator('.js-series-row')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await expect(dialog).toHaveCount(0);

  await playCalls(all, rig.calls);
  await expect(overHeading(ava.page)).toHaveText('You win!');

  // Ava takes the series 2-0: the crown moment, and New series for the host.
  await expect(ava.page.locator('.js-series-win')).toHaveText('You win the series 2–0');
  await expect(ben.page.locator('.js-series-win')).toHaveText('Ava wins the series 2–0');
  await expect(ben.page.locator('.js-series-over .js-champ')).toHaveText('Champion');
  await expect(chip(ben.page)).toHaveClass(/is-won/);
  await expect(ava.page.locator('.js-again')).toHaveText('New series');
  await expect(ben.page.getByText('Ava can start a new series.')).toBeVisible();

  // Back in setup the crown stays next to Ava's name until the next game starts.
  await ava.page.locator('.js-again').click();
  await expect(seriesGroup(ava.page).getByRole('button', { name: 'Off' })).toBeEnabled();
  const rig3 = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  const champ = ava.page.locator('.prow').filter({ visible: true, hasText: 'Ava' }).locator('.js-champ');
  await expect(champ).toHaveText('Champion');
  await arrange(ben.page, rig3.blocked);
  await markReady(ben.page);
  await startGame(ava, all);
  // Game 1 of a new series: the crown is off and the score starts again.
  for (const p of all) {
    await expect(chip(p.page)).not.toHaveClass(/is-won/);
    await expect(chip(p.page)).toHaveAttribute('aria-label', /first to 2 wins\. \w+ 0, \w+ 0\./);
  }
});

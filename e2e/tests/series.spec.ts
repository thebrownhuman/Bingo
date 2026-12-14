import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import { arrange, gatherParty, markReady, overHeading, playCalls, rigFrom, setupBoard, startGame } from '../support/game';

/*
 * Series play: the host picks best of 3; every game's winner scores a point
 * and the first to 2 is crowned. The series is played out first: no running
 * score in the room bar or on the results between games, just "Game 1 of 3".
 * The full result (champion, everyone's wins) shows once it is won. The crown
 * stays in the room until the next game starts a new series.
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
const topbar = (page: Page) => page.locator('header.topbar');

/** The room bar holds no series score, and the room code and every bar button are fully on screen. */
async function expectBarFits(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await expect(topbar(page).locator('.room-id b')).toBeVisible();
  await expect(topbar(page).locator('.js-series-chip')).toHaveCount(0);
  const fit = await page.evaluate(() => {
    const bar = document.querySelector('header.topbar')!;
    const parts = [bar.querySelector('.room-id b')!, ...Array.from(bar.querySelectorAll('button'))].map((el) => {
      const box = el.getBoundingClientRect();
      return { what: el.getAttribute('aria-label') ?? el.textContent!.trim(), left: box.left, right: box.right, width: box.width };
    });
    const code = bar.querySelector('.room-id b')!;
    const room = bar.querySelector('.room-id')!.getBoundingClientRect();
    const clipped = code.scrollWidth > code.clientWidth + 1 || code.getBoundingClientRect().right > room.right + 1;
    return { docW: document.documentElement.scrollWidth, innerW: window.innerWidth, parts, codeClipped: clipped };
  });
  expect(fit.docW, `page width at ${width}x${height}`).toBeLessThanOrEqual(fit.innerW);
  expect(fit.codeClipped, `room code clipped at ${width}x${height}`).toBe(false);
  for (const part of fit.parts) {
    expect(part.width, `${part.what} at ${width}x${height}`).toBeGreaterThan(0);
    expect(part.left, `${part.what} at ${width}x${height}`).toBeGreaterThanOrEqual(0);
    expect(part.right, `${part.what} at ${width}x${height}`).toBeLessThanOrEqual(fit.innerW);
  }
}

test('a best of 3: played out game by game, then the champion and everyone\'s wins', async ({ players }, testInfo) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);

  // The host picks best of 3; Ben hears about it, taps the toast's × and it goes.
  await seriesGroup(ava.page).getByRole('button', { name: 'Best of 3' }).click();
  const note = ben.page.locator('.toast', { hasText: 'Ava set the series to best of 3.' });
  const closeNote = note.getByRole('button', { name: 'Dismiss' });
  await closeNote.click();
  await expect(note).toHaveCount(0);
  await expect(seriesGroup(ava.page).getByRole('button', { name: 'Best of 3' })).toHaveAttribute('aria-pressed', 'true');
  await expect(ben.page.locator('.js-series-ro').filter({ visible: true })).toHaveText('Best of 3');

  // Game 1: Ava wins. The results say which game it was, and nothing about the score.
  await playGame(ava, ava, ben);
  for (const p of all) {
    await expect(p.page.locator('.js-series-next')).toHaveText('Game 1 of 3 · next game starts soon');
    await expect(p.page.locator('.js-series-over')).toHaveCount(0);
    await expect(p.page.locator('.js-series-row')).toHaveCount(0);
    await expect(topbar(p.page)).not.toContainText('Bo3');
  }
  await expect(ava.page.locator('.js-again')).toHaveText('Play again');

  // Mid-series the setting is locked, and setup shows no score either.
  await ava.page.locator('.js-again').click();
  await expect(seriesGroup(ava.page).getByRole('button', { name: 'Off' })).toBeDisabled();
  await expect(ava.page.locator('.js-series-locked').filter({ visible: true })).toHaveText('Locked until this series is won.');
  await expect(ava.page.locator('.js-series-chip')).toHaveCount(0);

  // Game 2: the room bar has the room code, players, reactions and menu, and fits small phones.
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, all);
  for (const p of all) {
    await expect(topbar(p.page).locator('.js-series-chip')).toHaveCount(0);
    await expect(topbar(p.page)).not.toContainText('Bo3');
  }
  if (testInfo.project.name === 'phone') {
    const before = ben.page.viewportSize()!;
    await expectBarFits(ben.page, 320, 568);
    await expectBarFits(ben.page, 390, 664);
    await ben.page.setViewportSize(before);
  }

  await playCalls(all, rig.calls);
  await expect(overHeading(ava.page)).toHaveText('You win!');

  // Ava takes the series 2-0: the crown moment, everyone's wins, and New series for the host.
  await expect(ava.page.locator('.js-series-win')).toHaveText('You win the series 2–0');
  await expect(ben.page.locator('.js-series-win')).toHaveText('Ava wins the series 2–0');
  await expect(ben.page.locator('.js-series-over .js-champ')).toHaveText('Champion');
  const rows = ben.page.locator('.js-series-over .js-series-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Ava');
  await expect(rows.nth(0).locator('td')).toHaveText('2 wins');
  await expect(rows.nth(1)).toContainText('Ben');
  await expect(rows.nth(1).locator('td')).toHaveText('0 wins');
  for (const p of all) await expect(p.page.locator('.js-series-next')).toHaveCount(0);
  await expect(ava.page.locator('.js-again')).toHaveText('New series');
  await expect(ben.page.getByText('Ava can start a new series.')).toBeVisible();
  if (testInfo.project.name === 'phone') {
    const before = ben.page.viewportSize()!;
    await expectBarFits(ben.page, 320, 568);
    await ben.page.setViewportSize(before);
  }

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
  // Game 1 of a new series: the first result says so.
  await playCalls(all, rig3.calls);
  for (const p of all) await expect(p.page.locator('.js-series-next')).toHaveText('Game 1 of 3 · next game starts soon');
});

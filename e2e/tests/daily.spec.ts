import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import { confirmButton, gameBoard, markReady, openRoomMenu, overHeading } from '../support/game';

/*
 * The daily challenge: the same three seeded bots for everyone today. The
 * first game of the day counts on today's board; any later one is practice.
 * Nobody hosts a daily room, so the game starts by itself once you're ready.
 */

/** Calls the first open number whenever it is my turn, until the game is over. */
async function playToTheEnd(me: Player): Promise<void> {
  const deadline = Date.now() + 150_000;
  while (!(await overHeading(me.page).isVisible())) {
    expect(Date.now(), 'the daily ends').toBeLessThan(deadline);
    const open = me.page.locator('.board .cell.is-open').first();
    if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    await me.page.waitForTimeout(200);
  }
}

/** Nothing on the page is wider than the window. */
async function expectNoSideScroll(page: Page, what: string): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${what} fits the width`).toBeLessThanOrEqual(0);
}

test('the daily from the lobby: played to the end, ranked once, then practice', async ({ players }) => {
  test.setTimeout(240_000);
  const [ava] = await players(1);
  const card = ava.page.locator('.js-daily');
  await expect(card.locator('.js-daily-status')).toHaveText('Play');
  await expect(card.locator('.js-daily-countdown')).toHaveText(/^\d+(h|m|s)/);
  await ava.page.setViewportSize({ width: 320, height: 568 });
  await expectNoSideScroll(ava.page, 'the lobby with the daily card at 320px');

  await card.getByRole('button', { name: "Play today's daily" }).click();
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  await markReady(ava.page);
  await expect(ava.page.locator('.js-daily-room')).toHaveText(/^Daily #\d+ · Ranked$/);
  // No host controls in a daily room: it starts by itself.
  await expect(ava.page.locator('.js-start, .js-add-bot')).toHaveCount(0);
  // Same boards for everyone, ranked on calls: no hints, and no Hints setting shown.
  await expect(ava.page.locator('.js-hints, .js-hints-ro')).toHaveCount(0);
  await expect(gameBoard(ava.page)).toBeVisible({ timeout: 20_000 });
  await expect(ava.page.locator('.js-hint')).toHaveCount(0);

  await playToTheEnd(ava);
  const results = ava.page.locator('.js-daily-results');
  await expect(results).toBeVisible();
  await expect(results.locator('#dres-h')).toHaveText(/^Daily #\d+ · Ranked$/);
  await expect(results.locator('.js-daily-board li.me')).toContainText('Ava');
  await expect(ava.page.locator('.js-again')).toHaveCount(0);
  await expectNoSideScroll(ava.page, 'the daily results at 320px');

  // A second go, straight from the results, opens a new daily room.
  const rankedUrl = ava.page.url();
  await results.getByRole('button', { name: "Practice today's daily" }).click();
  await expect(ava.page).not.toHaveURL(rankedUrl);
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  await expect(ava.page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();

  // Leave it from the room menu, in the app: a fresh page load would jump
  // straight back into any unfinished room, this one included.
  await openRoomMenu(ava.page);
  await ava.page.getByRole('menuitem', { name: 'Leave party' }).click();
  await confirmButton(ava.page).click();
  await expect(ava.page).toHaveURL(/\/lobby$/);

  // The lobby card shows the finished daily; any further go is practice.
  await expect(card.locator('.js-daily-status')).toHaveText(/^Done: (Won in \d+ \(#\d+\)|Lost)$/);
  await expect(card.locator('.js-daily-play')).toHaveText("Practice today's daily");
  await card.locator('.js-daily-play').click();
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  await markReady(ava.page);
  await expect(ava.page.locator('.js-daily-room')).toHaveText(/^Daily #\d+ · Practice$/);
});

test('a guest plays the daily as practice from the sign-in page', async ({ newGuest }) => {
  const { page } = await newGuest();
  await page.goto('login');
  await page.getByRole('button', { name: "Today's daily challenge" }).click();
  await expect(page).toHaveURL(/\/daily$/);
  await page.getByLabel('Your name').fill('Wren');
  await page.getByRole('button', { name: "Play today's daily" }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  await markReady(page);
  await expect(page.locator('.js-daily-room')).toHaveText(/^Daily #\d+ · Practice$/);
  await expect(gameBoard(page)).toBeVisible({ timeout: 20_000 });
});

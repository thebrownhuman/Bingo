import type { BrowserContext, Page } from '@playwright/test';
import type { Player } from '../support/fixtures';
import { BASE_URL } from '../support/env';
import { expect, test } from '../support/fixtures';
import { calledOnBoard, gameBoard, markReady, overHeading, startGame } from '../support/game';

/**
 * Play with bots offline (docs/offline-play.md §2.5): signed out, with every
 * request to the API and the socket refused, a whole game against a bot runs
 * in the tab, survives a reload mid-game, and lands in the device's offline
 * history. Same-origin scripts and styles still load: they stand in for the
 * service worker's cache, which the dev server doesn't have.
 */

// One run is enough: the phone project would only repeat the same flow.
test.skip(({ isMobile }) => isMobile, 'desktop project only');

/** From now on the API, the socket and any other site fail as with no network; each attempt is recorded. */
async function cutServer(context: BrowserContext, blocked: string[]): Promise<void> {
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (!url.startsWith(BASE_URL) || /\/(api|socket\.io)\//.test(url)) {
      blocked.push(url);
      return route.abort('internetdisconnected');
    }
    return route.continue();
  });
}

async function pickLevel(page: Page, level: 'Easy' | 'Normal' | 'Hard' | 'Lethal', confirmLabel: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: new RegExp(`^${level}`) }).check();
  await dialog.getByRole('button', { name: confirmLabel, exact: true }).click();
}

/** Calls the first open number whenever it is your turn, until the game is over (or `until` says stop). */
async function play(page: Page, until: () => Promise<boolean> = () => overHeading(page).isVisible()): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (!(await until())) {
    expect(Date.now(), 'the offline game moves on').toBeLessThan(deadline);
    const open = page.locator('.board .cell.is-open').first();
    if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(200);
  }
}

test('plays a whole game against a bot with no server, through a reload', async ({ browser, playerContext }) => {
  const context = await browser.newContext(playerContext);
  const page = await context.newPage();
  const blocked: string[] = [];
  try {
    await page.goto('login');
    await expect(page.locator('.js-offline')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await cutServer(context, blocked);

    await page.locator('.js-offline').click();
    await expect(page).toHaveURL(/\/offline$/);
    await expect(page.locator('.js-history-empty')).toBeVisible();
    await page.getByLabel('Your name').fill('Ava');
    await page.locator('.js-offline-start').click();
    await pickLevel(page, 'Easy', 'Start game');
    await expect(page).toHaveURL(/\/offline\/room\/[A-Z0-9]{4}$/);

    // You host, the bot is seated and ready; no invite, reactions or TV here.
    await expect(page.locator('app-players-strip, .pill').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Invite players' })).toHaveCount(0);
    await markReady(page);
    await startGame({ page } as Player, [{ page } as Player]);
    await expect(page.locator('app-players-strip').getByRole('button', { name: /^Bot 1, easy bot\./ })).toBeVisible();

    // A few calls in, the tab reloads (or the phone killed it): the game comes back as it was.
    await play(page, async () => (await overHeading(page).isVisible()) || (await calledOnBoard(page)).length >= 4);
    if (!(await overHeading(page).isVisible())) {
      await page.waitForTimeout(600); // past the save debounce
      const before = await calledOnBoard(page);
      await page.reload();
      await expect(gameBoard(page).or(overHeading(page))).toBeVisible();
      if (await gameBoard(page).isVisible()) expect(await calledOnBoard(page)).toEqual(expect.arrayContaining(before));
    }

    await play(page);
    await expect(overHeading(page)).toBeVisible();
    await expect(page.locator('app-game-over .js-practice')).toHaveText('Offline game: kept on this device only, not in your history or stats.');

    await page.locator('app-game-over .js-lobby').click();
    await expect(page).toHaveURL(/\/offline$/);
    await expect(page.locator('.js-history-row')).toHaveCount(1);
    await expect(page.locator('.js-history-row')).toContainText(/vs Bot 1 · \d+ calls/);
    await expect(page.locator('.js-resume')).toHaveCount(0);

    // Nothing reached for the server the whole time.
    expect(blocked.filter((u) => /\/(api|socket\.io)\//.test(u))).toEqual([]);
  } finally {
    await context.close();
  }
});

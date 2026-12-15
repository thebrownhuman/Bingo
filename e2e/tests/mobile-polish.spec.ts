import type { Browser, Page } from '@playwright/test';
import { createPlayer } from '../support/api';
import { expect, signIn, test } from '../support/fixtures';
import {
  arrange,
  callNumber,
  gameBoard,
  gatherParty,
  markReady,
  overHeading,
  playCalls,
  rigFrom,
  setupBoard,
  startGame,
  turnHolder,
} from '../support/game';

/*
 * Phone polish: no double-tap zoom on tap targets, no focus zoom on fields,
 * no sideways scrolling, and Add to Home Screen steps worded per iOS browser.
 */

const PHONE_WIDTHS = [320, 375, 430];

/** Checks that the page does not scroll sideways at any phone width, then leaves it at 375 px. */
async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const height = page.viewportSize()?.height ?? 800;
  for (const width of [...PHONE_WIDTHS, 375]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(
        // The document, and the shell's scrolling .main, which holds each screen.
        () =>
          page.evaluate(() =>
            Math.max(...[document.documentElement, ...Array.from(document.querySelectorAll('.main'))].map((el) => el.scrollWidth - el.clientWidth)),
          ),
        {
          message: `${where} at ${width}px`,
        },
      )
      .toBeLessThanOrEqual(0);
  }
}

/** The smallest computed font size of the visible fields on the page (iOS zooms into anything under 16px). */
function smallestFieldFont(page: Page): Promise<number> {
  return page.locator('input:not([type=hidden]), select, textarea').evaluateAll((els) => {
    const sizes = els.filter((el) => el.getClientRects().length > 0).map((el) => parseFloat(getComputedStyle(el).fontSize));
    return sizes.length ? Math.min(...sizes) : Infinity;
  });
}

function touchAction(page: Page, selector: string): Promise<string> {
  return page.locator(selector).first().evaluate((el) => getComputedStyle(el).touchAction);
}

test.describe('on a phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone viewport only');

  test('taps never zoom, fields never zoom on focus, and no screen scrolls sideways', async ({ players, newGuest }) => {
    // Login.
    const { page: guest } = await newGuest();
    await guest.setViewportSize({ width: 375, height: 812 });
    await guest.goto('login');
    await expect(guest.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    expect(await touchAction(guest, 'html')).toBe('manipulation');
    expect(await touchAction(guest, 'body')).toBe('manipulation');
    expect(await touchAction(guest, 'button')).toBe('manipulation');
    expect(await smallestFieldFont(guest)).toBeGreaterThanOrEqual(16);
    await expectNoSidewaysScroll(guest, 'login');

    // Lobby.
    const [ava, ben] = await players(2);
    for (const p of [ava, ben]) await p.page.setViewportSize({ width: 375, height: 812 });
    const page = ava.page;
    expect(await smallestFieldFont(page)).toBeGreaterThanOrEqual(16);
    await expectNoSidewaysScroll(page, 'lobby');

    // Room setup: the Shuffle button the player double-tapped.
    await gatherParty(ava, [ben]);
    const shuffle = page.getByRole('button', { name: 'Shuffle' });
    await expect(shuffle).toBeVisible();
    expect(await shuffle.evaluate((el) => getComputedStyle(el).touchAction)).toBe('manipulation');
    await expectNoSidewaysScroll(page, 'room setup');

    // Game: the board cells. Ben's board can never make a line, so Ava wins on the last call.
    const rig = rigFrom(await setupBoard(page));
    await markReady(page);
    await arrange(ben.page, rig.blocked);
    await markReady(ben.page);
    await startGame(ava, [ava, ben]);
    const cell = gameBoard(page).locator('.cell').first();
    await expect(cell).toBeVisible();
    expect(await cell.evaluate((el) => getComputedStyle(el).touchAction)).toBe('manipulation');
    await expectNoSidewaysScroll(page, 'game');

    // Results.
    await playCalls([ava, ben], rig.calls.slice(0, -1));
    await callNumber(await turnHolder([ava, ben]), rig.calls.at(-1)!, [ava, ben]);
    await expect(overHeading(page)).toBeVisible();
    await expectNoSidewaysScroll(page, 'results');

    // Leaderboard.
    await page.goto('leaderboard');
    await expect(page.getByRole('tab', { name: 'All time' })).toBeVisible();
    await expectNoSidewaysScroll(page, 'leaderboard');
  });
});

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const SAFARI_IOS = `${IOS} Version/26.1 Mobile/15E148 Safari/604.1`;
const CHROME_IOS = `${IOS} CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1`;

/** Signs a new player in on an iPhone with the given browser and returns the lobby's Add to Home Screen hint text. */
async function iosHint(browser: Browser, baseURL: string | undefined, userAgent: string, name: string): Promise<string> {
  const user = await createPlayer(name);
  const context = await browser.newContext({ baseURL, userAgent, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('login');
    await signIn(page, user);
    await expect(page).toHaveURL(/\/lobby$/);
    const hint = page.locator('.js-ios-hint');
    await expect(hint).toBeVisible();
    return ((await hint.locator('.js-ios-steps').textContent()) ?? '').replace(/\s+/g, ' ').trim();
  } finally {
    await context.close();
  }
}

test('the Add to Home Screen hint is worded for Safari and for Chrome on iPhone', async ({ browser, baseURL, isMobile }) => {
  test.skip(!isMobile, 'phone viewport only');
  const safari = await iosHint(browser, baseURL, SAFARI_IOS, 'Sia');
  expect(safari).toContain('Tap Share');
  expect(safari).toContain('under the ••• button');
  expect(safari).toContain('Add to Home Screen');

  const chrome = await iosHint(browser, baseURL, CHROME_IOS, 'Cy');
  expect(chrome).toContain('Tap Share in the address bar, then Add to Home Screen');
  expect(chrome).not.toContain('•••');
});

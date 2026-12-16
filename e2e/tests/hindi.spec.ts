import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { gameBoard, overHeading } from '../support/game';
import { expectShareCard } from '../support/share';

/*
 * Hindi: the language switch on the login page and in the lobby, the choice kept on the device,
 * `lang="hi"` on the document, and a practice game against a bot played in Hindi.
 */

const LANG_KEY = 'bingo-party-lang';

/** Nothing scrolls sideways and no button or chip clips its label. */
async function expectFits(page: Page, where: string): Promise<void> {
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth + 1) out.push(`page scrolls sideways (${root.scrollWidth} > ${root.clientWidth})`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, .btn, .chip, [role="button"], a.btn'))) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (el.scrollWidth > el.clientWidth + 1 || box.right > root.clientWidth + 1 || box.left < -1) {
        out.push(`"${(el.textContent ?? "").trim().slice(0, 40)}" .${el.className} ${Math.round(box.left)}-${Math.round(box.right)} sw${el.scrollWidth} cw${el.clientWidth} is clipped or off screen`);
      }
    }
    return out;
  });
  expect(problems, where).toEqual([]);
}

test('the login page switches to Hindi, keeps the choice across a reload and switches back', async ({ newGuest }) => {
  const { page } = await newGuest();
  await page.goto('login');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.locator('.js-lang-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(page.getByLabel('यूज़रनेम', { exact: true })).toBeVisible();
  await expect(page.getByLabel('पासवर्ड', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'लॉग इन', exact: true })).toBeVisible();
  await expectFits(page, 'login');
  expect(await page.evaluate((k) => localStorage.getItem(k), LANG_KEY)).toBe('hi');

  // The choice is per device: a reload keeps Hindi, and the document says so before Angular starts.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(page.getByRole('button', { name: 'लॉग इन', exact: true })).toBeVisible();

  await page.locator('.js-lang-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
});

test('a practice game against a bot, played in Hindi', async ({ players }) => {
  const [ava] = await players(1);
  const page = ava.page;

  await page.locator('.js-lang-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(page.getByRole('button', { name: 'बॉट के साथ प्रैक्टिस' })).toBeVisible();
  await expectFits(page, 'lobby');

  await page.getByRole('button', { name: 'बॉट के साथ प्रैक्टिस' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'बॉट के साथ प्रैक्टिस' })).toBeVisible();
  await dialog.getByRole('radio', { name: /^आसान/ }).check();
  await expectFits(page, 'bot level dialog');
  await dialog.getByRole('button', { name: 'प्रैक्टिस शुरू करें', exact: true }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);

  // Arranging the board and getting ready, in Hindi.
  await expect(page.getByRole('heading', { name: 'अपना कार्ड सजाएँ' })).toBeVisible();
  await expectFits(page, 'arrange your board');
  await page.getByRole('button', { name: 'मैं तैयार हूँ' }).click();
  await expect(page.locator('main.room')).toBeVisible();
  await expect(page.locator('.board--setup')).toHaveCount(0);

  // With the bot ready the auto-start countdown runs; start now or let it run out.
  const startNow = page.locator('.js-start-now');
  const start = page.locator('.js-start');
  await expect(gameBoard(page).or(startNow).or(start)).toBeVisible();
  if (!(await gameBoard(page).isVisible())) {
    if (await startNow.isVisible()) await startNow.click({ timeout: 3_000 }).catch(() => undefined);
    else if (await start.isEnabled()) await start.click();
  }
  await expect(gameBoard(page)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await expectFits(page, 'game');

  // The bot level chip and the whole game stay in Hindi to the end.
  const deadline = Date.now() + 120_000;
  while (!(await overHeading(page).isVisible())) {
    expect(Date.now(), 'the practice game ends').toBeLessThan(deadline);
    const open = page.locator('.board .cell.is-open').first();
    if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(200);
  }
  await expect(page.locator('.js-practice')).toContainText('बॉट के साथ प्रैक्टिस गेम');
  await expect(page.getByRole('button', { name: 'फिर खेलें' })).toBeVisible();
  await expectFits(page, 'game over');
  // The share card button and picture in Hindi too (the canvas draws Devanagari from the system fonts).
  await expectShareCard(page, 'नतीजा शेयर करें');

  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
});

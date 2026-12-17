import { cspViolations, enforceProductionCsp } from '../support/csp';
import { adminState, getStatus } from '../support/api';
import { ADMIN_FOR_PROJECT, CONTROL_PORT } from '../support/env';
import { expect, test, type Player } from '../support/fixtures';
import type { Page } from '@playwright/test';

const LANG_KEY = 'bingo-party-lang';

/** The IST calendar month `back` months before now, as `YYYY-MM` plus its English and Hindi names. */
function pastMonth(back: number): { key: string; en: string; enShort: string; hi: string } {
  const ist = new Date(Date.now() + 5.5 * 3_600_000);
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - back, 15));
  const name = (locale: string, month: 'long' | 'short') => new Intl.DateTimeFormat(locale, { month, year: 'numeric', timeZone: 'UTC' }).format(d);
  return {
    key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
    en: name('en-IN', 'long'),
    enShort: name('en-IN', 'short'),
    hi: name('hi-IN', 'long'),
  };
}

/** The e2e server's hook (scripts/start-server.cjs): `count` finished games in a past month, then that season frozen. */
async function seed(player: Player, month: string, count: number, won: boolean): Promise<void> {
  const url = `http://127.0.0.1:${CONTROL_PORT}/seasons/seed?user=${player.user.id}&month=${month}&n=${count}&won=${won ? 1 : 0}`;
  const res = await fetch(url, { method: 'POST' });
  expect(res.status).toBe(204);
}

/**
 * Each project (desktop, phone) and each test seeds its own past month, so
 * none rewrites another's archive or competes with another's players; all
 * share one server.
 */
function monthFor(projectName: string, test: 1 | 2): ReturnType<typeof pastMonth> {
  return pastMonth((projectName === 'phone' ? 2 : 1) + (test === 2 ? 2 : 0));
}

async function openLeaderboard(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Leaderboard', exact: true }).click();
  await expect(page).toHaveURL(/\/leaderboard$/);
}

test('the leaderboard opens on this season; a past season is read-only and its top players hold season badges', async ({ players }, testInfo) => {
  const month = monthFor(testInfo.project.name, 1);
  const [ava, ben, cleo] = await players(3);
  const violations = [ava, ben, cleo].map((p) => cspViolations(p.page));
  for (const p of [ava, ben, cleo]) {
    await enforceProductionCsp(p.context);
    await p.page.reload();
    await expect(p.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  }

  // Ava wins all 3, Ben 2 of 3, Cleo only 2 games (too few to be ranked).
  await seed(ava, month.key, 3, true);
  await seed(ben, month.key, 2, true);
  await seed(ben, month.key, 1, false);
  await seed(cleo, month.key, 2, true);

  // It opens on This season: nothing played this month by these players yet.
  await openLeaderboard(ava.page);
  const page = ava.page;
  await expect(page.getByRole('tab', { name: 'This season' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.js-season-note')).toContainText('A season is one calendar month');
  await expect(page.locator('.js-row[aria-current="true"]')).toHaveCount(0);

  // The picker lists the past season by name, after the running one.
  const picker = page.locator('.js-season');
  await expect(picker.locator(`option[value="${month.key}"]`)).toHaveText(month.en);
  await picker.selectOption(month.key);
  await expect(page.locator('.js-season-note')).toHaveText(`Final standings for ${month.en}. You needed 3 games to be ranked.`);

  // Ava is first, with 3 wins; Ben second; Cleo is listed but not ranked.
  const mine = page.locator('.js-row[aria-current="true"]');
  await expect(mine).toHaveCount(1);
  await expect(mine.locator('.lb__n')).toHaveText(/Ava\s*You/);
  await expect(mine.locator('.lb__w')).toHaveText(/3\s*wins$/);
  await expect(mine.locator('.lb__s')).toHaveText('3 games · 100% won · 3 in a row');
  const bens = page.locator('.js-row', { hasText: ben.name }).first();
  await expect(bens.locator('.lb__w')).toHaveText(/2\s*wins$/);
  const cleos = page.locator('.js-row', { hasText: cleo.name }).first();
  await expect(cleos.locator('.lb__rank')).toHaveText('–');

  // Past standings are read-only: nothing to press but the tabs, the picker, a profile link and Back.
  await expect(page.locator('.lb__card button, .lb__card input')).toHaveCount(0);

  // Back to the running season, and on to All time: the old games count there too.
  await picker.selectOption('');
  await expect(page.locator('.js-season-note')).toContainText('A season is one calendar month');
  await page.getByRole('tab', { name: 'All time' }).click();
  await expect(page.locator('.js-season')).toHaveCount(0);
  await expect(mine.locator('.lb__w')).toHaveText(/3\s*wins$/);

  // Profiles: Ava is season champion, Ben runner-up, Cleo has no season badge.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.goto('profile/me');
  const champion = page.locator(`.js-badge[data-badge="season-${month.key}-1"]`);
  await expect(champion).toBeVisible();
  await expect(champion).not.toHaveClass(/is-locked/);
  await expect(champion).toContainText(`Season champion ${month.enShort}`);
  await ben.page.goto('profile/me');
  await expect(ben.page.locator(`.js-badge[data-badge="season-${month.key}-2"]`)).toContainText(`Season runner-up ${month.enShort}`);
  await cleo.page.goto('profile/me');
  await expect(cleo.page.locator('.js-profile-name')).toHaveText(cleo.name);
  await expect(cleo.page.locator('.js-badge[data-badge^="season-"]')).toHaveCount(0);

  // The old standings are not rewritten, so the badge is awarded once.
  await expect(page.locator('.js-badge[data-badge^="season-"]')).toHaveCount(1);

  expect(violations.flat()).toEqual([]);
});

test('the season view, picker and badge speak Hindi, with the month named by Intl', async ({ players }, testInfo) => {
  const month = monthFor(testInfo.project.name, 2);
  const [ava, ben] = await players(2);
  await seed(ava, month.key, 3, true);
  await seed(ben, month.key, 3, false);
  const page = ava.page;
  await page.evaluate((k) => localStorage.setItem(k, 'hi'), LANG_KEY);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');

  await page.locator('button[aria-label]').filter({ hasText: /लीडरबोर्ड|Leaderboard/ }).first().click().catch(() => undefined);
  if (!/\/leaderboard$/.test(page.url())) await page.goto('leaderboard');
  await expect(page).toHaveURL(/\/leaderboard$/);
  const picker = page.locator('.js-season');
  await expect(picker.locator(`option[value="${month.key}"]`)).toHaveText(month.hi);
  await picker.selectOption(month.key);
  await expect(page.locator('.js-season-note')).toContainText(month.hi);
  await expect(page.locator('.js-row[aria-current="true"]')).toHaveCount(1);

  await page.goto('profile/me');
  const champion = page.locator(`.js-badge[data-badge="season-${month.key}-1"]`);
  await expect(champion).toBeVisible();
  const shortHi = new Intl.DateTimeFormat('hi-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const [y, m] = month.key.split('-').map(Number);
  await expect(champion).toContainText(shortHi.format(new Date(Date.UTC(y, m - 1, 15))));
  // The page does not scroll sideways.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('a season key that is malformed, in the future or before the first game is refused', async ({ players }, testInfo) => {
  await players(1);
  const admin = adminState(ADMIN_FOR_PROJECT[testInfo.project.name]).token;
  const status = async (key: string) => (await getStatus(`/api/leaderboard/seasons/${key}`, admin)).status;
  expect(await status('nov-2026')).toBe(400);
  expect(await status('2026-13')).toBe(400);
  expect(await status('2999-01')).toBe(400);
  expect(await status('0001-01')).toBe(404);
  expect(await status(pastMonth(0).key)).toBe(200);
});

test('opening the season view and switching seasons shifts nothing (CLS under 0.1)', async ({ players }, testInfo) => {
  const month = monthFor(testInfo.project.name, 2);
  const [ava] = await players(1);
  await seed(ava, month.key, 3, true);
  const page = ava.page;
  // Counts layout shifts the way Lighthouse does: no shift that follows the player's own input, summed.
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: number };
    w.__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) w.__cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto('leaderboard');
  await expect(page.locator('.js-season')).toBeVisible();
  await expect(page.locator('.js-row, .js-empty').first()).toBeVisible();
  await page.waitForTimeout(500);
  await page.locator('.js-season').selectOption(month.key);
  await expect(page.locator('.js-row[aria-current="true"]')).toHaveCount(1);
  await page.getByRole('tab', { name: 'All time' }).click();
  await expect(page.locator('.js-row').first()).toBeVisible();
  await page.getByRole('tab', { name: 'This season' }).click();
  await page.waitForTimeout(500);
  const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
  expect(cls).toBeLessThanOrEqual(0.1);
  console.log(`[${testInfo.project.name}] leaderboard CLS ${cls.toFixed(4)}`);
});

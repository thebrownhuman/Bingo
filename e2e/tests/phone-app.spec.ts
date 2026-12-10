import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { createParty } from '../support/game';

test('the app manifest is linked and served, with its icons', async ({ page }) => {
  await page.goto('');
  const manifestUrl = await page.locator('link[rel="manifest"]').evaluate((l: HTMLLinkElement) => l.href);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);

  const res = await page.request.get(manifestUrl);
  expect(res.ok()).toBe(true);
  const manifest = await res.json();
  expect(manifest).toMatchObject({ name: 'Bingo Party', start_url: '/bingo/', scope: '/bingo/', display: 'standalone' });
  expect(manifest.icons.length).toBeGreaterThan(0);

  for (const icon of manifest.icons as { src: string; type: string }[]) {
    const img = await page.request.get(new URL(icon.src, manifestUrl).href);
    expect(img.ok(), icon.src).toBe(true);
    expect(img.headers()['content-type'], icon.src).toContain(icon.type);
  }
});

/** A switch in the room menu, opening the menu first if picking an item closed it. */
async function menuSwitch(page: Page, name: string) {
  if (!(await page.getByRole('menu', { name: 'Room menu' }).isVisible())) {
    await page.getByRole('button', { name: 'Room menu' }).click();
  }
  return page.getByRole('menuitemcheckbox', { name });
}

test('the Sounds and Vibration switches stay off after a reload', async ({ players }) => {
  const [ava] = await players(1);
  const { page } = ava;
  await createParty(page);
  // Vibration is offered only where the browser can vibrate (Chrome can; iPhone Safari can't).
  expect(await page.evaluate(() => typeof navigator.vibrate === 'function')).toBe(true);

  for (const name of ['Sounds', 'Vibration']) {
    const item = await menuSwitch(page, name);
    await expect(item).toBeChecked();
    await item.click();
    await expect(await menuSwitch(page, name)).not.toBeChecked();
  }

  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  await expect(await menuSwitch(page, 'Sounds')).not.toBeChecked();
  await expect(await menuSwitch(page, 'Vibration')).not.toBeChecked();

  // And back on, so the other switch is not just stuck.
  await (await menuSwitch(page, 'Vibration')).click();
  await expect(await menuSwitch(page, 'Vibration')).toBeChecked();
  await expect(await menuSwitch(page, 'Sounds')).not.toBeChecked();
});

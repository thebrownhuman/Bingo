import type { Locator, Page } from '@playwright/test';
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

const roomMenu = (page: Page) => page.getByRole('menu', { name: 'Room menu' });

/** Opens the room menu (it must be closed) and returns one of its switches. */
async function openSwitch(page: Page, name: string): Promise<Locator> {
  await expect(roomMenu(page)).toBeHidden();
  await page.getByRole('button', { name: 'Room menu' }).click();
  await expect(roomMenu(page)).toBeVisible();
  return roomMenu(page).getByRole('menuitemcheckbox', { name });
}

/** Checks a switch, then closes the menu with Escape. */
async function expectSwitch(page: Page, name: string, on: boolean): Promise<void> {
  const item = await openSwitch(page, name);
  if (on) await expect(item).toBeChecked();
  else await expect(item).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(roomMenu(page)).toBeHidden();
}

/** Flips a switch. A click on a CDK menu item closes the menu. */
async function flip(page: Page, name: string): Promise<void> {
  await (await openSwitch(page, name)).click();
  await expect(roomMenu(page)).toBeHidden();
}

test('the Sounds, Voice and Vibration switches keep their setting after a reload', async ({ players }) => {
  const [ava] = await players(1);
  const { page } = ava;
  await createParty(page);
  // Vibration is offered only where the browser can vibrate (Chrome can; iPhone Safari can't).
  expect(await page.evaluate(() => typeof navigator.vibrate === 'function')).toBe(true);
  // Voice is offered only where the browser can speak (Chrome and iPhone Safari both can).
  expect(await page.evaluate(() => 'speechSynthesis' in window)).toBe(true);

  // Sounds and Vibration start on; Voice starts off until the player turns it on.
  for (const [name, on] of [['Sounds', true], ['Voice', false], ['Vibration', true]] as const) {
    await expectSwitch(page, name, on);
    await flip(page, name);
    await expectSwitch(page, name, !on);
  }

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  await expectSwitch(page, 'Sounds', false);
  await expectSwitch(page, 'Voice', true);
  await expectSwitch(page, 'Vibration', false);

  // And back again, so the switches are not just stuck.
  await flip(page, 'Voice');
  await flip(page, 'Vibration');
  await expectSwitch(page, 'Voice', false);
  await expectSwitch(page, 'Vibration', true);
  await expectSwitch(page, 'Sounds', false);
});

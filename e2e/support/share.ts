import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

const PNG_SIGNATURE = '89504e470d0a1a0a';

/** Width and height from the PNG's IHDR chunk. */
function pngSize(bytes: Buffer): { width: number; height: number } {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * The result screen's share button, on a browser that cannot share files (the Web Share API
 * taken away): the card is drawn on a canvas and saved as a PNG download, no upload. Then on a
 * browser that can, the same click hands the PNG file to the share sheet instead.
 */
export async function expectShareCard(page: Page, buttonName: string): Promise<void> {
  const button = page.getByRole('button', { name: buttonName, exact: true });
  await expect(button).toBeVisible();
  // Layout shift from here on: pressing the button (the busy state, the toast) must move nothing.
  await page.evaluate(() => {
    const w = window as unknown as { __cls: number };
    w.__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) w.__cls += e.value;
    }).observe({ type: 'layout-shift', buffered: false });
  });
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const origin = new URL(page.url()).origin;

  // No file sharing: the download fallback.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
  });
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toBe('bingo-party-result.png');
  const path = await download.path();
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString('hex')).toBe(PNG_SIGNATURE);
  expect(pngSize(bytes)).toEqual({ width: 1080, height: 1620 });
  expect(bytes.length).toBeGreaterThan(5_000);
  await expect(button).toBeEnabled();

  // File sharing: the share sheet gets the PNG, and nothing is downloaded.
  await page.evaluate(() => {
    const w = window as unknown as { __shared?: { name: string; type: string; size: number }[] };
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'share', {
      value: async (data: ShareData) => {
        w.__shared = (data.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size }));
      },
      configurable: true,
    });
  });
  let downloaded = false;
  page.once('download', () => (downloaded = true));
  await button.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __shared?: unknown[] }).__shared?.length ?? 0))
    .toBe(1);
  const shared = await page.evaluate(() => (window as unknown as { __shared: { name: string; type: string; size: number }[] }).__shared[0]);
  expect(shared).toMatchObject({ name: 'bingo-party-result.png', type: 'image/png' });
  expect(shared.size).toBeGreaterThan(5_000);
  expect(downloaded).toBe(false);

  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __cls: number }).__cls)).toBeLessThanOrEqual(0.1);

  // No upload: every request the page made while sharing went to the app's own origin.
  expect(requests.filter((u) => !u.startsWith(origin) && !/^(blob|data):/.test(u))).toEqual([]);
}

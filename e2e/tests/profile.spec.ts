import { deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { cspViolations, enforceProductionCsp } from '../support/csp';
import { expect, test } from '../support/fixtures';
import {
  arrange,
  callNumber,
  gatherParty,
  markReady,
  overHeading,
  playCalls,
  rigFrom,
  setupBoard,
  startGame,
  turnHolder,
  watchToasts,
} from '../support/game';

/** A small, real PNG (a colour gradient), made here so the repo needs no binary fixture. */
function gradientPng(width = 120, height = 90): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      row[1 + x * 3] = Math.round((x / width) * 255);
      row[2 + x * 3] = Math.round((y / height) * 255);
      row[3 + x * 3] = 160;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function openMyProfile(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Your profile' }).first().click();
  await expect(page).toHaveURL(/\/profile\/me$/);
}

/** With E2E_SHOTS set to a folder, saves the profile at the sizes the design is checked at. */
async function shoot(page: Page, name: string): Promise<void> {
  const dir = process.env['E2E_SHOTS'];
  if (!dir) return;
  const original = page.viewportSize();
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${dir}/${name}-${w}x${h}.png`, fullPage: true });
  }
  if (original) await page.setViewportSize(original);
}

test('pick an emoji, then upload a photo: others see it, and a profile shows the head-to-head', async ({ players }, testInfo) => {
  const [ava, ben] = await players(2);
  const violations = [ava, ben].map((p) => cspViolations(p.page));
  for (const p of [ava, ben]) {
    await enforceProductionCsp(p.context);
    await p.page.reload();
    await expect(p.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  }

  // Ava's own profile, from the lobby's top bar: pick an emoji on a colour.
  await openMyProfile(ava.page);
  await expect(ava.page.locator('.js-profile-name')).toHaveText(ava.name);
  await expect(ava.page.locator('.js-badge.is-locked').first()).toBeVisible();
  await ava.page.locator('.js-edit-avatar-btn').click();
  const editor = ava.page.getByRole('dialog', { name: 'Your avatar' });
  // The CDK container lays out its pane with display:contents, so check the heading.
  await expect(editor.getByRole('heading', { name: 'Your avatar' })).toBeVisible();
  // Tap the swatches as a person would; the radios inside are visually hidden.
  await editor.locator('label.ep__emoji', { hasText: '🐼' }).click();
  await expect(editor.getByRole('radio', { name: 'Emoji 2', exact: true })).toBeChecked();
  await editor.locator('label.ep__color', { has: ava.page.getByRole('radio', { name: 'Mint', exact: true }) }).click();
  await expect(editor.getByRole('radio', { name: 'Mint', exact: true })).toBeChecked();
  await expect(editor.getByRole('radio', { name: 'Emoji 2', exact: true })).toBeChecked();
  const saved = ava.page.waitForResponse((r) => r.url().endsWith('/api/profile/me/avatar') && r.request().method() === 'PUT');
  await editor.getByRole('button', { name: 'Use this emoji' }).click();
  expect((await saved).request().postDataJSON()).toEqual({ emoji: '🐼', color: 'mint' });
  await expect(editor).toBeHidden();
  await expect(ava.page.locator('.pf__hero .avatar__emoji')).toHaveText('🐼');

  // Then a photo: picked, cropped (zoomed a little), sent as a small WebP.
  await ava.page.locator('.js-edit-avatar-btn').click();
  await editor.getByRole('tab', { name: 'Photo' }).click();
  await editor.locator('.js-photo-file').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: gradientPng() });
  await expect(editor.locator('.js-crop')).toBeVisible();
  await editor.getByRole('slider', { name: 'Zoom' }).fill('1.5');
  const upload = ava.page.waitForResponse((r) => r.url().endsWith('/api/profile/me/photo') && r.request().method() === 'POST');
  await editor.getByRole('button', { name: 'Use this photo' }).click();
  const sent = await upload;
  expect(sent.status()).toBe(200);
  expect(['image/webp', 'image/jpeg']).toContain(sent.request().headers()['content-type']);
  expect((sent.request().postDataBuffer() ?? Buffer.alloc(0)).length).toBeLessThanOrEqual(100 * 1024);
  await expect(editor).toBeHidden();
  const heroPhoto = ava.page.locator('.pf__hero img.avatar__img');
  await expect(heroPhoto).toBeVisible();
  await expect.poll(() => heroPhoto.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(256);
  if (testInfo.project.name === 'desktop') await shoot(ava.page, 'profile-own');

  // Back in the lobby the top bar shows it too.
  await ava.page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(ava.page).toHaveURL(/\/lobby$/);
  await expect(ava.page.locator('.js-profile img.avatar__img')).toBeVisible();

  // Ben sees Ava's photo in the room's player list.
  await gatherParty(ava, [ben]);
  const avaRow = ben.page.locator('.prow', { hasText: ava.name });
  await expect(avaRow.locator('img.avatar__img')).toHaveAttribute('src', /\/api\/avatars\/[^/]+\/[a-f0-9]{32}$/);

  // A short rigged game that Ava wins.
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);
  await playCalls([ava, ben], rig.calls.slice(0, -1));
  // Toasts close by themselves after 2 s: write down each one as it shows.
  const avaToasts = await watchToasts(ava.page);
  await callNumber(await turnHolder([ava, ben]), rig.calls.at(-1)!, [ava, ben]);
  await expect(overHeading(ava.page)).toHaveText('You win!');

  // Ava hears about her first badge, at the top, under the top bar, with a ×; it goes by itself.
  // ("New badge: First BINGO", or one "2 new badges" toast naming it when the
  // same win earns another, such as Night owl for a game after midnight.)
  await expect.poll(async () => (await avaToasts()).filter((t) => t.text.includes('First BINGO')).length).toBe(1);
  for (const t of await avaToasts()) {
    expect(t.top, `${t.text}: toast stack top`).toBeGreaterThanOrEqual(t.barBottom);
    expect(Math.min(t.closeWidth, t.closeHeight), `${t.text}: toast ×`).toBeGreaterThanOrEqual(44);
  }
  await expect(ava.page.locator('.toast')).toHaveCount(0, { timeout: 5_000 });

  // Ben opens Ava's profile from the final standings: Ava leads 1–0.
  await ben.page.locator('.js-standing-profile', { hasText: ava.name }).click();
  await expect(ben.page).toHaveURL(/\/profile\/[^/]+$/);
  await expect(ben.page.locator('.js-profile-name')).toHaveText(ava.name);
  const versus = ben.page.locator('.js-versus');
  await expect(versus).toContainText(`${ava.name} leads · 1 game together`);
  await expect(versus).toHaveClass(/pf__vs--them/);
  await expect(ben.page.locator('.js-badge[data-badge="first-bingo"]')).not.toHaveClass(/is-locked/);
  await expect(ben.page.locator('.pf__hero img.avatar__img')).toBeVisible();
  if (testInfo.project.name === 'desktop') await shoot(ben.page, 'profile-other');

  expect(violations.flat()).toEqual([]);
});

test('a guest picks an emoji for the game; profiles stay closed to guests', async ({ players, newGuest }) => {
  const [ava] = await players(1);
  const { page: guest } = await newGuest();
  await ava.page.getByRole('button', { name: 'Create party' }).click();
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  const code = ava.page.url().split('/').pop()!;

  await guest.goto(`join/${code}`);
  await guest.getByLabel('Your name').fill('Visitor');
  await guest.locator('.js-guest-look summary').click();
  await guest.getByRole('radio', { name: 'Emoji 1', exact: true }).check({ force: true });
  await guest.getByRole('button', { name: 'Join as guest' }).click();
  await expect(guest).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(ava.page.locator('.prow', { hasText: 'Visitor' }).locator('.avatar__emoji')).toHaveText('🦊');

  // A guest's pass only opens their room: the profile route sends them back to it.
  await guest.goto('profile/me');
  await expect(guest).not.toHaveURL(/\/profile\//);
});

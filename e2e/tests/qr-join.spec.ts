import type { Page } from '@playwright/test';
import { cspViolations, enforceProductionCsp } from '../support/csp';
import { BASE_URL } from '../support/env';
import { expect, test } from '../support/fixtures';
import { createParty, seatsPill } from '../support/game';

/** Opens the host's Show QR dialog and returns the QR's SVG markup. */
async function showQr(host: Page, code: string): Promise<string> {
  await host.getByRole('button', { name: 'Invite players' }).click();
  await expect(host.getByRole('heading', { name: `Invite to ${code}` })).toBeVisible();
  const qr = host.locator('.js-invite-dialog .js-qr');
  await expect(qr.locator('svg path')).toHaveCount(1);
  return qr.locator('svg').evaluate((svg) => {
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    return copy.outerHTML;
  });
}

/**
 * Fakes the back camera: getUserMedia hands back a canvas stream showing the
 * given QR on white, the way a phone sees the host's screen. The page's own
 * decoder (BarcodeDetector or jsqr) then reads real pixels.
 */
async function fakeCameraShowing(page: Page, svg: string): Promise<void> {
  await page.evaluate((markup) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 480;
    const ctx = canvas.getContext('2d')!;
    const img = new Image();
    const draw = () => {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 480, 480);
      if (img.complete && img.naturalWidth) ctx.drawImage(img, 40, 40, 400, 400);
    };
    img.onload = draw;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    setInterval(draw, 100);
    const w = window as unknown as { __cameraAsks: unknown[] };
    w.__cameraAsks = [];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      w.__cameraAsks.push(constraints);
      draw();
      return canvas.captureStream(10);
    };
  }, svg);
}

test('the host shows a QR of the join link, with the room code under it', async ({ players }) => {
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  await showQr(ava.page, code);

  const qr = ava.page.locator('.js-invite-dialog .js-qr');
  await expect(qr).toHaveAttribute('data-qr-text', `${BASE_URL}join/${code}`);
  await expect(qr.getByRole('img')).toHaveAccessibleName(`QR code for the invite link to room ${code}`);
  await expect(ava.page.locator('.js-invite-dialog').getByRole('img', { name: `Room code ${code.split('').join(' ')}` })).toBeVisible();
  // Dark on white in either theme, so phone cameras always get the contrast.
  await expect(qr).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('Scan to join in the lobby reads the host\'s QR and lands in the room', async ({ players }) => {
  const [ava, ben] = await players(2);
  const code = await createParty(ava.page);
  const svg = await showQr(ava.page, code);
  await ava.page.keyboard.press('Escape');

  // Under the production CSP: the scanner chunk, jsqr and the camera all have to work with it.
  await enforceProductionCsp(ben.context);
  const violations = cspViolations(ben.page);
  await ben.page.reload();
  await expect(ben.page.getByRole('heading', { name: 'Join a party' })).toBeVisible();
  await fakeCameraShowing(ben.page, svg);

  await ben.page.getByRole('button', { name: 'Scan to join' }).click();
  await expect(ben.page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(ben.page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
  expect(await ben.page.evaluate(() => (window as unknown as { __cameraAsks: unknown[] }).__cameraAsks)).toEqual([
    { video: { facingMode: 'environment' }, audio: false },
  ]);
  expect(violations).toEqual([]);
});

test('a signed-out visitor can scan from the login page and is offered the guest join', async ({ players, newGuest }) => {
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const svg = await showQr(ava.page, code);

  const { page } = await newGuest();
  await page.goto('login');
  await fakeCameraShowing(page, svg);
  await page.getByRole('button', { name: 'Scan to join' }).click();
  await expect(page).toHaveURL(new RegExp(`/join/${code}$`));
  await expect(page.getByRole('heading', { name: 'Join as a guest' })).toBeVisible();
});

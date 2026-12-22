import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * The installed app must open with no network (offline LAN play starts
 * there). The service worker only exists in a production build, so this
 * serves `client/dist/client/browser` (run `npx ng build` first; skipped
 * without it) under /bingo/ on a throwaway port, lets the worker install,
 * cuts the network (or the server) and reopens the app.
 */
const DIST = path.join(__dirname, '..', '..', 'client', 'dist', 'client', 'browser');
const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

test.skip(({ isMobile }) => isMobile, 'desktop project only');
test.skip(!existsSync(path.join(DIST, 'ngsw.json')), 'needs a production build (npx ng build)');

let server: Server;
let base: string;
/** Answer like Cloudflare does when the home server is off: an error page for everything. */
let serverDown = false;
let updateChecksWhileDown = 0;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (serverDown) {
      if (url.pathname.endsWith('/ngsw.json')) updateChecksWhileDown++;
      return void res.writeHead(530, { 'content-type': 'text/html' }).end('<h1>Error 1033</h1>');
    }
    if (!url.pathname.startsWith('/bingo/')) return void res.writeHead(404).end();
    let file = path.join(DIST, decodeURIComponent(url.pathname.slice('/bingo/'.length)));
    if (!file.startsWith(DIST)) return void res.writeHead(403).end();
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (path.extname(file)) return void res.writeHead(404).end();
      file = path.join(DIST, 'index.html'); // app route
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}/bingo/`;
});

test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** Opens the app and waits until its service worker is in control and has the whole shell cached. */
async function install(context: BrowserContext): Promise<{ page: Page; shell: string[] }> {
  const page = await context.newPage();
  await page.goto(`${base}lab/lan`);
  await expect(page.locator('.js-lan-lab')).toBeVisible();

  // Wait for the worker to take over and finish prefetching the shell.
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 }).catch(async () => {
    await page.reload(); // first load: the worker registers when the app is stable, controls the next one
    await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 });
  });
  const manifest = (await (await page.request.get(`${base}ngsw.json`)).json()) as {
    assetGroups: { name: string; urls: string[] }[];
  };
  const shell = manifest.assetGroups.find((g) => g.name === 'shell')!.urls;
  await expect
    .poll(async () => page.evaluate(async (urls) => {
      const cached = new Set<string>();
      for (const key of await caches.keys()) {
        for (const req of await (await caches.open(key)).keys()) cached.add(new URL(req.url).pathname);
      }
      return urls.filter((u) => !cached.has(u));
    }, shell), { timeout: 30_000, message: 'shell files not cached yet' })
    .toEqual([]);
  return { page, shell };
}

test('the installed app shell, every lazy chunk and the LAN lab open with no network', async ({ browser }) => {
  const context = await browser.newContext();
  const { shell } = await install(context);
  // Every lazy chunk (QR drawing, the scanner, jsQR, every page) is in the prefetched shell.
  const chunks = shell.filter((u) => /\/chunk-[^/]+\.js$/.test(u));
  expect(chunks.length).toBeGreaterThan(20);

  await context.setOffline(true);
  for (const route of ['', 'lab/lan', 'login']) {
    const offline = await context.newPage();
    await offline.goto(`${base}${route}`);
    await expect(offline.locator('app-root')).not.toBeEmpty();
    if (route === 'lab/lan') {
      await expect(offline.locator('.js-lan-lab')).toBeVisible();
      // The lab's lazy QR code still draws. Chrome's offline emulation also stops WebRTC (see
      // lan-lab.spec.ts), and the code holds this device's address, so for this step the network
      // is back and the server is dead: the QR chunk can still only come from the saved shell.
      serverDown = true;
      try {
        await context.setOffline(false);
        await offline.locator('.js-name').fill('Hana');
        await offline.locator('.js-host').click();
        await offline.locator('.js-add-player').click();
        await expect(offline.locator('.lab__qr svg path')).toHaveAttribute('d', /^M/);
      } finally {
        await context.setOffline(true);
        serverDown = false;
      }
    } else {
      // No account offline: the shell lands on the sign-in screen rather than a browser error page.
      await expect(offline).toHaveURL(/\/bingo\/login/);
      await expect(offline.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    }
    await offline.close();
  }
  await context.close();
});

test('the installed app keeps opening while the phone is online but the server is down', async ({ browser }) => {
  const context = await browser.newContext();
  await install(context);

  serverDown = true;
  updateChecksWhileDown = 0;
  try {
    const first = await context.newPage();
    await first.goto(`${base}login`);
    await expect(first.locator('app-root')).not.toBeEmpty();
    // The worker looks for a new version soon after a page opens. The error page it gets
    // must not make it stop serving the saved app to the pages opened next.
    await expect.poll(() => updateChecksWhileDown, { timeout: 30_000 }).toBeGreaterThan(0);
    await first.waitForTimeout(500);

    await first.reload();
    await expect(first.locator('app-root')).not.toBeEmpty();
    const second = await context.newPage();
    await second.goto(`${base}login`);
    await expect(second.locator('app-root')).not.toBeEmpty();
    await expect(second.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  } finally {
    serverDown = false;
    await context.close();
  }
});

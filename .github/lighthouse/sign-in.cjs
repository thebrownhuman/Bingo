'use strict';

/**
 * Lighthouse CI `puppeteerScript` (see lighthouserc.json). LHCI calls it once
 * per URL, before that URL's runs, with the browser Lighthouse then drives.
 *
 * - /bingo/login: clears the origin's stored data, so the sign-in form is what
 *   gets audited and not a redirect to the lobby.
 * - /bingo/lobby: signs in through the real login form with the account that
 *   run.mjs prepared, so the lobby runs load signed in.
 *
 * Lighthouse clears the HTTP cache, service workers and Cache Storage before
 * every run, but its default `clearStorageTypes` keeps localStorage, where the
 * app keeps its session. So every lobby run is still a cold load, just with
 * the session token already stored.
 */
module.exports = async function signIn(browser, { url }) {
  const { origin, pathname } = new URL(url);
  const page = await browser.newPage();
  try {
    const cdp = await page.createCDPSession();
    await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    if (!pathname.endsWith('/lobby')) return;

    const username = process.env.LHCI_USERNAME;
    const password = process.env.LHCI_PASSWORD;
    if (!username || !password) {
      throw new Error('LHCI_USERNAME and LHCI_PASSWORD are not set. Run Lighthouse CI through .github/lighthouse/run.mjs.');
    }

    await page.goto(`${origin}/bingo/login`, { waitUntil: 'load' });
    await page.waitForSelector('input[name="username"]', { visible: true });
    await page.type('input[name="username"]', username);
    await page.type('input[name="password"]', password);
    await page.click('form button[type="submit"]');
    // A forced password change would land on /change-password instead: run.mjs
    // has already done it, so anything but the lobby is a real failure.
    await page.waitForFunction(() => location.pathname === '/bingo/lobby', { timeout: 30_000 });
    await page.waitForFunction(() => localStorage.getItem('bingo-party-auth') !== null, { timeout: 5_000 });
  } finally {
    // Closing the tab drops its socket; Lighthouse opens its own tab next.
    await page.close();
  }
};

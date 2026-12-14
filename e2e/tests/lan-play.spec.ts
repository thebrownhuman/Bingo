import type { Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import type { Player } from '../support/fixtures';
import { BASE_URL } from '../support/env';
import { expect, test } from '../support/fixtures';
import { calledOnBoard, markReady, overHeading, startGame } from '../support/game';

/**
 * A hotspot game (docs/offline-play.md §3): two browser contexts stand in
 * for two phones on one Wi-Fi. Signed out, with the API, the socket and any
 * other site refused, the host's phone opens a room, the other phone pairs
 * by pasted codes, and they play a whole game over the data channel. Mid-game
 * the guest's page reloads: it pairs again and gets its own seat and board
 * back. Same-origin scripts load, standing in for the service worker's cache
 * (the dev server has none); see lan-lab.spec.ts for why the network is cut
 * by routing rather than `setOffline`, which also stops WebRTC.
 */

// One run is enough: the phone project would only repeat the same WebRTC path.
test.skip(({ isMobile }) => isMobile, 'desktop project only');

interface Phone {
  context: BrowserContext;
  page: Page;
  /** Requests to the API, the socket or other sites, all refused (and none expected to the first two). */
  blocked: string[];
}

/** Opens the offline page signed out, then refuses the server and every other site from now on. */
async function openPhone({ browser, playerContext }: { browser: Browser; playerContext: BrowserContextOptions }): Promise<Phone> {
  const context = await browser.newContext(playerContext);
  const page = await context.newPage();
  const phone: Phone = { context, page, blocked: [] };
  await page.goto('login');
  await expect(page.locator('.js-offline')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (!url.startsWith(BASE_URL) || /\/(api|socket\.io)\//.test(url)) {
      phone.blocked.push(url);
      return route.abort('internetdisconnected');
    }
    return route.continue();
  });
  await page.locator('.js-offline').click();
  await expect(page).toHaveURL(/\/offline$/);
  return phone;
}

/** The host adds a phone, the guest takes its code and replies, the host connects: the guest lands in the room. */
async function pair(host: Page, guest: Page): Promise<void> {
  await host.locator('.js-lan-add').click();
  const slot = host.locator('.js-lan-slot').last();
  await expect(slot.locator('.js-lan-slot-status')).toHaveText('Waiting for their reply');
  await slot.getByText('Pair by copy and paste').click();
  const offer = await slot.locator('.js-lan-offer-code').inputValue();
  expect(offer).toMatch(/^BL1O[0-9A-Z $%*+\-./:]+$/);

  await guest.getByText('Paste a code instead').click();
  await guest.locator('.js-lan-paste-offer').fill(offer);
  await guest.locator('.js-lan-use-code').click();
  const replyCard = guest.locator('.js-lan-reply');
  await replyCard.getByText('Pair by copy and paste').click();
  const reply = await replyCard.locator('.js-lan-reply-code').inputValue();
  expect(reply).toMatch(/^BL1A[0-9A-Z $%*+\-./:]+$/);

  await slot.locator('.js-lan-paste-reply').fill(reply);
  await slot.locator('.js-lan-connect').click();
  await expect(guest).toHaveURL(/\/offline\/join\/room\/[A-Z0-9]{4}$/, { timeout: 20_000 });
}

/** Each phone calls its first open number whenever it is its turn, until `done`. */
async function play(phones: Page[], done: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 150_000;
  while (!(await done())) {
    expect(Date.now(), 'the hotspot game moves on').toBeLessThan(deadline);
    for (const page of phones) {
      const open = page.locator('.board .cell.is-open').first();
      if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    }
    await phones[0].waitForTimeout(200);
  }
}

test('two phones play a whole hotspot game with no server, and a reloaded guest gets its seat back', async ({ browser, playerContext }) => {
  test.setTimeout(240_000);
  const fx = { browser, playerContext };
  const host = await openPhone(fx);
  const guest = await openPhone(fx);
  try {
    // The host's phone opens a room.
    await host.page.locator('.js-lan-host').click();
    await expect(host.page).toHaveURL(/\/offline\/host$/);
    await expect(host.page.getByText('Turn on your hotspot')).toBeVisible();
    await host.page.getByLabel('Your name').fill('Ava');
    await host.page.locator('.js-lan-open').click();
    await expect(host.page.locator('.js-lan-count')).toHaveText('1 of 8');

    // The friend's phone joins it.
    await guest.page.locator('.js-lan-join').click();
    await expect(guest.page).toHaveURL(/\/offline\/join$/);
    await expect(guest.page.getByText("Join the host's Wi-Fi")).toBeVisible();
    await guest.page.getByLabel('Your name').fill('Ben');
    await pair(host.page, guest.page);
    const code = /room\/([A-Z0-9]{4})$/.exec(guest.page.url())![1];
    await expect(host.page.locator('.js-lan-count')).toHaveText('2 of 8');
    await expect(host.page.locator('.js-lan-players')).toContainText('Ben');

    await host.page.locator('.js-lan-go').click();
    await expect(host.page).toHaveURL(new RegExp(`/offline/room/${code}$`));
    // The host adds phones where others invite; the guest's phone has no host controls.
    await expect(host.page.locator('.js-lan-phones')).toBeVisible();
    await expect(guest.page.locator('.js-lan-phones')).toHaveCount(0);
    await expect(guest.page.locator('.js-add-bot')).toHaveCount(0);

    await markReady(guest.page);
    await markReady(host.page);
    const players = [host, guest].map((p) => ({ page: p.page }) as Player);
    await startGame(players[0], players);

    // A few calls in, the guest's page reloads: the link is gone, so it goes back to pairing.
    await play([host.page, guest.page], async () => (await overHeading(host.page).isVisible()) || (await calledOnBoard(host.page)).length >= 4);
    if (!(await overHeading(host.page).isVisible())) {
      const before = await calledOnBoard(guest.page);
      await guest.page.reload();
      await expect(guest.page).toHaveURL(/\/offline\/join$/);

      // The host sees the phone drop and adds it again; the guest is back in its own seat, board and all.
      await expect(host.page.locator('.js-lan-problem')).toContainText("Ben's phone lost the link", { timeout: 15_000 });
      await host.page.locator('.js-lan-fix').click();
      await expect(host.page).toHaveURL(/\/offline\/host$/);
      await pair(host.page, guest.page);
      await expect(guest.page).toHaveURL(new RegExp(`/offline/join/room/${code}$`));
      await expect(host.page.locator('.js-lan-count')).toHaveText('2 of 8');
      await expect(host.page.locator('.js-lan-problem')).toHaveCount(0);
      await expect(guest.page.locator('.board[role="grid"]').or(overHeading(guest.page))).toBeVisible();
      if (!(await overHeading(guest.page).isVisible())) expect(await calledOnBoard(guest.page)).toEqual(expect.arrayContaining(before));
      await host.page.locator('.js-lan-go').click();
      await expect(host.page).toHaveURL(new RegExp(`/offline/room/${code}$`));
    }

    await play([host.page, guest.page], async () => (await overHeading(host.page).isVisible()) && (await overHeading(guest.page).isVisible()));

    // Nothing reached for the server the whole time.
    const server = (urls: string[]) => urls.filter((u) => /\/(api|socket\.io)\//.test(u));
    expect(server(host.blocked)).toEqual([]);
    expect(server(guest.blocked)).toEqual([]);
  } finally {
    await host.context.close();
    await guest.context.close();
  }
});

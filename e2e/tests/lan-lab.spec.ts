import type { Browser, BrowserContext, BrowserContextOptions, Locator, Page } from '@playwright/test';
import { BASE_URL } from '../support/env';
import { expect, test } from '../support/fixtures';

/**
 * LAN play proof (hidden page /lab/lan): browser contexts pair over WebRTC
 * by trading pasted codes, with every HTTP request blocked once the page has
 * loaded, then share a counter and a chat with no server involved. Each
 * context stands in for one phone; nothing here talks to the API server.
 *
 * Why not `context.setOffline(true)`: Chrome's offline emulation also stops
 * WebRTC's UDP sockets (even loopback, even with real host IPs), so two
 * offline contexts can never connect. A phone in airplane mode with Wi-Fi
 * on is different: no internet, but the LAN still carries UDP. Aborting
 * every request is the closest honest stand-in: no server, no internet,
 * and the test fails if the page tries to reach either.
 */

// One run is enough: the phone project would only repeat the same WebRTC path.
test.skip(({ isMobile }) => isMobile, 'desktop project only');

interface Phone {
  context: BrowserContext;
  page: Page;
  /** Requests the page tried after the network was cut. */
  blocked: string[];
}

/** From now on every request from this "phone" fails, as with no network at all; each attempt is recorded. */
async function cutNetwork(phone: Phone): Promise<void> {
  await phone.context.route('**/*', (route) => {
    phone.blocked.push(route.request().url());
    return route.abort('internetdisconnected');
  });
}

async function openLab({ browser, playerContext }: { browser: Browser; playerContext: BrowserContextOptions }, name: string): Promise<Phone> {
  const context = await browser.newContext(playerContext);
  const page = await context.newPage();
  await page.goto('lab/lan');
  await expect(page.locator('.js-lan-lab')).toBeVisible();
  // The page warms its lazy chunks (QR drawing, scanner); let them land before going offline.
  await page.waitForLoadState('networkidle');
  await page.locator('.js-name').fill(name);
  return { context, page, blocked: [] };
}

const slot = (host: Page, n: number): Locator => host.locator(`.js-slot[data-slot="${n}"]`);

/** Host adds a player, the guest takes the host code and replies, the host connects. */
async function pair(host: Page, guest: Page, n: number): Promise<{ offer: string; reply: string }> {
  await host.locator('.js-add-player').click();
  const card = slot(host, n);
  await expect(card.locator('.js-slot-status')).toHaveText('Waiting for the reply');
  await card.getByText('Pair by copy and paste').click();
  const offer = await card.locator('.js-offer-code').inputValue();
  expect(offer).toMatch(/^BL1O[0-9A-Z $%*+\-./:]+$/);

  await guest.getByText('Paste a code instead').click();
  await guest.locator('.js-paste-offer').fill(offer);
  await guest.locator('.js-use-code').click();
  await guest.getByText('Pair by copy and paste').click();
  const reply = await guest.locator('.js-reply-code').inputValue();
  expect(reply).toMatch(/^BL1A[0-9A-Z $%*+\-./:]+$/);

  await card.locator('.js-paste-reply').fill(reply);
  await card.locator('.js-connect').click();
  await expect(card.locator('.js-slot-status')).toContainText('Connected', { timeout: 20_000 });
  await expect(guest.locator('.js-guest-status')).toContainText('Connected');
  return { offer, reply };
}

test('phones pair by pasted codes and play over the data channel with every request blocked', async ({ browser, playerContext }, testInfo) => {
  const fx = { browser, playerContext };
  const host = await openLab(fx, 'Hana');
  const guests = [await openLab(fx, 'Gus'), await openLab(fx, 'Ivo'), await openLab(fx, 'Fay')];
  try {
    for (const phone of [host, ...guests]) await cutNetwork(phone);

    await host.page.locator('.js-host').click();
    for (const g of guests) await g.page.locator('.js-join').click();

    const codes = await pair(host.page, guests[0].page, 1);
    testInfo.annotations.push({ type: 'offer chars', description: String(codes.offer.length) });
    testInfo.annotations.push({ type: 'reply chars', description: String(codes.reply.length) });
    const details = await host.page.locator('.js-details').textContent();
    testInfo.annotations.push({ type: 'details', description: details?.replace(/\s+/g, ' ').trim() ?? '' });
    console.log(`[lan] offer ${codes.offer.length} chars, reply ${codes.reply.length} chars; ${details?.replace(/\s+/g, ' ').trim()}`);

    await pair(host.page, guests[1].page, 2);
    await pair(host.page, guests[2].page, 3);
    // Three guests is the most the lab takes.
    await expect(host.page.locator('.js-add-player')).toBeDisabled();

    // Everyone sees the same roster.
    for (const phone of [host, ...guests]) {
      await expect(phone.page.locator('.js-players')).toHaveText('Hana, Gus, Ivo, Fay');
    }

    // A guest's +1 goes through the host to every phone; so does the host's.
    await guests[0].page.locator('.js-inc').click();
    await host.page.locator('.js-inc').click();
    await guests[2].page.locator('.js-inc').click();
    for (const phone of [host, ...guests]) await expect(phone.page.locator('.js-counter')).toHaveText('3');

    await guests[1].page.locator('.js-chat-input').fill('hello from Ivo');
    await guests[1].page.locator('.js-send').click();
    await host.page.locator('.js-chat-input').fill('hi all');
    await host.page.locator('.js-send').click();
    for (const phone of [host, ...guests]) {
      await expect(phone.page.locator('.js-chat li')).toHaveText(['Ivo: hello from Ivo', 'Hana: hi all']);
    }

    // Round trips are measured both ways.
    await expect(slot(host.page, 1).locator('.js-slot-status')).toHaveText(/Connected · \d+ ms/);
    await expect(guests[0].page.locator('.js-guest-status')).toHaveText(/Connected · \d+ ms/);

    // A guest leaving shows up on the host; the others keep playing.
    await guests[2].context.close();
    await expect(slot(host.page, 3).locator('.js-slot-status')).toHaveText('Disconnected', { timeout: 30_000 });
    await expect(host.page.locator('.js-add-player')).toBeEnabled();
    await guests[0].page.locator('.js-inc').click();
    await expect(host.page.locator('.js-counter')).toHaveText('4');
    await expect(guests[1].page.locator('.js-counter')).toHaveText('4');

    // The whole session ran without the server: no API or socket call, nothing off this site.
    // (A lazily used font weight may be asked for; the service worker caches those for offline use.)
    for (const phone of [host, guests[0], guests[1]]) {
      const serverCalls = phone.blocked.filter((u) => /\/(api|socket\.io)\//.test(u) || !u.startsWith(BASE_URL) || !/\.(woff2|js|css|svg|png)(\?|$)/.test(u));
      expect(serverCalls).toEqual([]);
    }
  } finally {
    for (const phone of [host, ...guests]) await phone.context.close().catch(() => undefined);
  }
});

test('a wrong or damaged code gets a clear message, and the guest can try again', async ({ browser, playerContext }) => {
  const fx = { browser, playerContext };
  const host = await openLab(fx, 'Hana');
  const guest = await openLab(fx, 'Gus');
  try {
    for (const phone of [host, guest]) await cutNetwork(phone);
    await host.page.locator('.js-host').click();
    await guest.page.locator('.js-join').click();
    await host.page.locator('.js-add-player').click();
    const card = slot(host.page, 1);
    await card.getByText('Pair by copy and paste').click();
    const offer = await card.locator('.js-offer-code').inputValue();

    await guest.page.getByText('Paste a code instead').click();
    const paste = guest.page.locator('.js-paste-offer');
    const error = guest.page.locator('.js-guest-error');

    await paste.fill('https://example.com/not-a-code');
    await guest.page.locator('.js-use-code').click();
    await expect(error).toHaveText("That's not a Bingo LAN code.");

    await paste.fill(offer.slice(0, -6));
    await guest.page.locator('.js-use-code').click();
    await expect(error).toHaveText('The code is damaged or incomplete.');

    // The host pasting its own kind of code into the reply box is caught too.
    await card.locator('.js-paste-reply').fill(offer);
    await card.locator('.js-connect').click();
    await expect(card.locator('.js-slot-error')).toHaveText("That's a host code. Scan the reply on the guest's phone.");

    // Line breaks from a messaging app don't matter.
    await paste.fill(offer.replace(/(.{40})/g, '$1\n'));
    await guest.page.locator('.js-use-code').click();
    await guest.page.getByText('Pair by copy and paste').click();
    const reply = await guest.page.locator('.js-reply-code').inputValue();
    await card.locator('.js-paste-reply').fill(reply);
    await card.locator('.js-connect').click();
    await expect(card.locator('.js-slot-status')).toContainText('Connected', { timeout: 20_000 });
  } finally {
    for (const phone of [host, guest]) await phone.context.close().catch(() => undefined);
  }
});

test('the host can take its time scanning the reply', async ({ browser, playerContext }) => {
  // The guest starts ICE checks as soon as it makes its reply, while the host
  // is still fumbling with the camera. The link must still come up later.
  test.slow();
  const fx = { browser, playerContext };
  const host = await openLab(fx, 'Hana');
  const guest = await openLab(fx, 'Gus');
  try {
    for (const phone of [host, guest]) await cutNetwork(phone);
    await host.page.locator('.js-host').click();
    await guest.page.locator('.js-join').click();
    await host.page.locator('.js-add-player').click();
    const card = slot(host.page, 1);
    await card.getByText('Pair by copy and paste').click();
    await guest.page.getByText('Paste a code instead').click();
    await guest.page.locator('.js-paste-offer').fill(await card.locator('.js-offer-code').inputValue());
    await guest.page.locator('.js-use-code').click();
    await guest.page.getByText('Pair by copy and paste').click();
    const reply = await guest.page.locator('.js-reply-code').inputValue();

    await host.page.waitForTimeout(45_000);
    await card.locator('.js-paste-reply').fill(reply);
    await card.locator('.js-connect').click();
    await expect(card.locator('.js-slot-status')).toContainText('Connected', { timeout: 20_000 });
    await guest.page.locator('.js-inc').click();
    await expect(host.page.locator('.js-counter')).toHaveText('1');
  } finally {
    for (const phone of [host, guest]) await phone.context.close().catch(() => undefined);
  }
});

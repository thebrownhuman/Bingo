import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { createParty, seatsPill } from '../support/game';

/*
 * "Play as guest" on the login page: a stranger with a room code from a
 * friend gets from the login page into that room, and wrong codes run into
 * the server's guess limit (10 wrong codes per address per 15 minutes).
 */

/** Signed out on the login page, opens the guest code step. */
async function openGuestStep(page: Page): Promise<void> {
  await page.goto('login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Have a room code from a friend? Guests play in that room only; nothing is saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Play as guest' }).click();
  await expect(page.getByRole('heading', { name: 'Play as guest' })).toBeVisible();
  await expect(page.getByLabel('Room code')).toBeFocused();
}

/** On the code step: enters `typed` and goes on to the name screen for `code`. */
async function enterCode(page: Page, typed: string, code: string): Promise<void> {
  await page.getByLabel('Room code').fill(typed);
  await expect(page.getByLabel('Room code')).toHaveValue(code);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(new RegExp(`/join/${code}$`));
  await expect(page.getByRole('heading', { name: 'Join as a guest' })).toBeVisible();
}

async function submitName(page: Page, name: string): Promise<void> {
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join as guest' }).click();
}

test('a signed-out stranger plays as guest from the login page, and the host sees the guest tag', async ({ players, newGuest }) => {
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const { page } = await newGuest();

  await openGuestStep(page);
  // Lower case and a stray space are tidied as typed; O/0/I/1 are flagged at once.
  await page.getByLabel('Room code').fill('o');
  await expect(page.getByText('There is no O, 0, I or 1.')).toBeVisible();
  await enterCode(page, ` ${code.toLowerCase()}`, code);
  await submitName(page, 'Gus');

  await expect(page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();

  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
  await seatsPill(ava.page).click();
  await expect(ava.page.getByRole('dialog').locator('.prow').filter({ hasText: 'Gus' }).locator('.chip--guest')).toHaveText('Guest');
});

test('a pasted invite link works in the code step', async ({ players, newGuest }) => {
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const { page } = await newGuest();
  await openGuestStep(page);
  await enterCode(page, `https://bingo.example.com/bingo/join/${code}`, code);
});

test('repeated wrong room codes hit the limit message', async ({ browser, playerContext, players }, testInfo) => {
  // Its own client address, so the wrong codes tried here never block the
  // guests in other tests (every browser in the run comes from 127.0.0.1).
  // The dev-server proxy passes X-Forwarded-For through and the server trusts one hop.
  const project = testInfo.project.name === 'desktop' ? 1 : 2;
  const address = `198.51.100.${project * 20 + testInfo.retry}`;
  const context = await browser.newContext({ ...playerContext, extraHTTPHeaders: { 'X-Forwarded-For': address } });
  try {
    const page = await context.newPage();
    // A real room, to show that once blocked even a good code waits.
    const [ava] = await players(1);
    const realCode = await createParty(ava.page);
    const wrong = realCode === 'ZZZZ' ? 'ZZZY' : 'ZZZZ';

    await openGuestStep(page);
    await enterCode(page, wrong, wrong);
    for (let attempt = 1; attempt <= 10; attempt++) {
      await submitName(page, 'Gus');
      await expect(page.getByRole('alert')).toHaveText('Room not found or not joinable.');
      if (attempt === 1) {
        // Back to the code step with the code filled in, and on again.
        await page.getByRole('link', { name: 'Use a different room code' }).click();
        await expect(page.getByLabel('Room code')).toHaveValue(wrong);
        await page.getByRole('button', { name: 'Next' }).click();
        await expect(page).toHaveURL(new RegExp(`/join/${wrong}$`));
      }
    }
    await submitName(page, 'Gus');
    await expect(page.getByRole('alert')).toHaveText('Too many tries. Wait a few minutes.');

    await page.getByRole('link', { name: 'Use a different room code' }).click();
    await enterCode(page, realCode, realCode);
    await submitName(page, 'Gus');
    await expect(page.getByRole('alert')).toHaveText('Too many tries. Wait a few minutes.');
    await expect(page).toHaveURL(new RegExp(`/join/${realCode}$`));
  } finally {
    await context.close();
  }
});

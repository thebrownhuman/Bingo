import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import { createParty, gameBoard, gatherParty, markReady, openRoomMenu, overHeading, seatsPill, startGame } from '../support/game';
import { RawSocket } from '../support/raw-socket';

/*
 * Practice bots: a signed-in player starts a practice game against a bot
 * from the lobby, or the host seats bots in room setup. Bots play at the
 * product's real think time (0.8-2.5 s a call) and see only what any player
 * sees. A game with a bot is practice: nobody's history records it.
 */

const AUTH_KEY = 'bingo-party-auth';

/** The bot level dialog: picks `level` and confirms with `confirmLabel`. */
async function pickLevel(page: Page, level: 'Easy' | 'Normal' | 'Hard', confirmLabel: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: new RegExp(`^${level}`) }).check();
  await dialog.getByRole('button', { name: confirmLabel, exact: true }).click();
}

/** The host's Add bot: the setup card's button where it shows (wide screens), else the room menu (a phone arranging its board). */
async function openAddBot(page: Page): Promise<void> {
  const button = page.locator('.js-add-bot:visible');
  if (await button.count()) return button.first().click();
  await openRoomMenu(page);
  await page.getByRole('menuitem', { name: 'Add a bot…' }).click();
}

/** Calls the first open number whenever it is `me`'s turn, until the game is over. */
async function playToTheEnd(me: Player): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (!(await overHeading(me.page).isVisible())) {
    expect(Date.now(), 'the practice game ends').toBeLessThan(deadline);
    const open = me.page.locator('.board .cell.is-open').first();
    if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    await me.page.waitForTimeout(200);
  }
}

test('practice vs an Easy bot from the lobby, played to the end', async ({ players }) => {
  const [ava] = await players(1);
  await ava.page.getByRole('button', { name: 'Practice vs bot' }).click();
  await expect(ava.page.getByRole('heading', { name: 'Practice vs bot' })).toBeVisible();
  await pickLevel(ava.page, 'Easy', 'Start practice');
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);

  // The bot is seated and ready; Ava hosts.
  await expect(seatsPill(ava.page)).toHaveAccessibleName(/^Players: 2 of \d seats filled$/);
  await markReady(ava.page);
  await startGame(ava, [ava]);

  // The bot shows as an Easy bot in the strip.
  await expect(ava.page.locator('app-players-strip').getByRole('button', { name: /^Bot 1, easy bot\./ })).toBeVisible();

  await playToTheEnd(ava);
  await expect(overHeading(ava.page)).toBeVisible();
  await expect(ava.page.locator('.js-practice')).toHaveText("Practice game with a bot: not saved to anyone's history or stats.");
  await expect(ava.page.locator('.over .chip--bot')).toHaveText('Easy bot');

  // Play again keeps the bot at its level; it readies up again by itself.
  await ava.page.getByRole('button', { name: 'Play again' }).click();
  await expect(ava.page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
  await expect(seatsPill(ava.page)).toHaveAccessibleName(/^Players: 2 of \d seats filled$/);
  await markReady(ava.page);
  await startGame(ava, [ava]);
  await expect(ava.page.locator('app-players-strip').getByRole('button', { name: /^Bot 1, easy bot\./ })).toBeVisible();
});

test('the host adds a bot in setup and removes it again', async ({ players }) => {
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);

  // Only the host gets Add bot.
  await expect(ben.page.locator('.js-add-bot')).toHaveCount(0);
  await openRoomMenu(ben.page);
  await expect(ben.page.getByRole('menuitem', { name: 'Add a bot…' })).toHaveCount(0);
  await ben.page.keyboard.press('Escape');
  await openAddBot(ava.page);
  await expect(ava.page.getByRole('heading', { name: 'Add a bot' })).toBeVisible();
  await pickLevel(ava.page, 'Normal', 'Add bot');

  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 3 of 6 seats filled');
  await expect(seatsPill(ben.page)).toHaveAccessibleName('Players: 3 of 6 seats filled');
  await seatsPill(ben.page).click();
  await expect(ben.page.getByRole('dialog').locator('.prow').filter({ hasText: 'Bot 1' }).locator('.chip--bot')).toHaveText('Normal bot');
  await ben.page.keyboard.press('Escape');

  // Removing a bot in setup needs no confirm.
  await seatsPill(ava.page).click();
  await ava.page.getByRole('dialog').getByRole('button', { name: 'Remove Bot 1 from the party' }).click();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
  await expect(seatsPill(ben.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
  await expect(ava.page.getByRole('alertdialog')).toHaveCount(0);
});

test("a guest can't add a bot or start a practice game", async ({ players, newGuest }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'protocol check: desktop only (guest mint limit)');
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const { page } = await newGuest();
  await joinAsGuestAndReady(page, code);

  // In the app: no Add bot for a guest.
  await expect(page.locator('.js-add-bot')).toHaveCount(0);

  // On the wire: the server refuses both. (The page lets go of its socket first: one live session per pass.)
  const token = await page.evaluate((key) => (JSON.parse(localStorage.getItem(key)!) as { token: string }).token, AUTH_KEY);
  await page.goto('about:blank');
  const connected = await RawSocket.connect(token);
  if (!('socket' in connected)) throw new Error(`guest pass refused: ${connected.refused.message}`);
  const { socket } = connected;
  expect(await socket.emit('party:addBot', { roomCode: code, level: 'easy' })).toEqual({ ok: false, error: "Guests can't add bots." });
  expect((await socket.emit('party:practice', { level: 'easy' })).ok).toBe(false);
  socket.close();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
});

async function joinAsGuestAndReady(page: Page, code: string): Promise<void> {
  await page.goto(`join/${code}`);
  await page.getByLabel('Your name').fill('Gus');
  await page.getByRole('button', { name: 'Join as guest' }).click();
  await expect(page).toHaveURL(new RegExp(`/room/${code}$`));
  await markReady(page);
  await expect(gameBoard(page)).toHaveCount(0);
}

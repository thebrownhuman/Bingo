import type { BrowserContext, Page } from '@playwright/test';
import { getStatus } from '../support/api';
import { expect, test, type Player } from '../support/fixtures';
import {
  arrange,
  confirmButton,
  confirmDialog,
  createParty,
  gameBoard,
  hostAction,
  joinParty,
  markReady,
  openRoomMenu,
  overHeading,
  playCalls,
  rigFrom,
  seatsPill,
  setupBoard,
  startGame,
  toast,
} from '../support/game';
import { RawSocket } from '../support/raw-socket';

/*
 * Guest join: someone without an account opens the invite link and plays
 * that one room under a display name. The guest pass works for that room
 * only, can't host, and ends with the party.
 *
 * Every browser here reaches the server from the same address, and a wrong
 * room code counts against that address's guest limit (10 per 15 minutes;
 * good codes never count), so the protocol-level checks run on the desktop
 * project only and tests that try wrong codes on purpose use their own
 * address (see guest-button.spec.ts).
 */

const AUTH_KEY = 'bingo-party-auth';

/** A signed-out visitor opens the invite link and joins as a guest; lands on the room's setup. */
async function joinAsGuest(page: Page, code: string, name: string): Promise<void> {
  await page.goto(`join/${code}`);
  await expect(page.getByRole('heading', { name: 'Join as a guest' })).toBeVisible();
  await expect(page.locator('.js-code')).toHaveText(code);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join as guest' }).click();
  await expect(page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
}

/** The guest pass the page holds, or null once it was dropped. */
function storedToken(page: Page): Promise<string | null> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? ((JSON.parse(raw) as { token?: string }).token ?? null) : null;
  }, AUTH_KEY);
}

/** A guest, shaped like a signed-in player so the game helpers can drive them. */
function asPlayer(name: string, context: BrowserContext, page: Page): Player {
  return { name, user: { id: '', username: '', password: '', displayName: name }, context, page };
}

/** The guest's pass ended: they're on the room's join screen, signed out, with `notice` if given. */
async function expectBackOnJoinScreen(page: Page, code: string, notice?: string | RegExp): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`/join/${code}$`));
  await expect(page.getByRole('heading', { name: 'Join as a guest' })).toBeVisible();
  if (notice) await expect(page.getByRole('status').filter({ hasText: notice })).toBeVisible();
  expect(await storedToken(page)).toBeNull();
}

test('a guest joins by invite link, is tagged as a guest and plays to the end', async ({ players, newGuest }) => {
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const { context, page } = await newGuest();
  await joinAsGuest(page, code, 'Gus');
  const gus = asPlayer('Gus', context, page);

  // No lobby for a guest: no back button in setup.
  await expect(page.getByRole('button', { name: /^Back to lobby/ })).toHaveCount(0);

  // The host sees the guest tag in the players list.
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
  await seatsPill(ava.page).click();
  const dialog = ava.page.getByRole('dialog');
  await expect(dialog.locator('.prow').filter({ hasText: 'Gus' }).locator('.chip--guest')).toHaveText('Guest');
  await ava.page.keyboard.press('Escape');
  await expect(ava.page.locator('.cdk-overlay-container .chip--guest')).toHaveCount(0);

  // Ava keeps her board; Gus moves six numbers so he never makes a line.
  const rig = rigFrom(await setupBoard(ava.page));
  await arrange(page, rig.blocked);
  await markReady(ava.page);
  await markReady(page);
  await startGame(ava, [ava, gus]);

  await playCalls([ava, gus], rig.calls);
  await expect(overHeading(ava.page)).toHaveText('You win!');
  await expect(overHeading(page)).toHaveText('Ava wins');

  // The game over screen offers a guest "Leave room", which ends the pass.
  await page.getByRole('button', { name: 'Leave room' }).click();
  await expectBackOnJoinScreen(page, code);
});

test('the host removes a guest mid-game; the guest pass ends and the room stays closed to them', async ({ players, newGuest }) => {
  const [ava, ben] = await players(2);
  const code = await createParty(ava.page);
  await joinParty(ben.page, code);
  const { context, page } = await newGuest();
  await joinAsGuest(page, code, 'Gus');
  const gus = asPlayer('Gus', context, page);

  for (const p of [ava, ben, gus]) await markReady(p.page);
  await startGame(ava, [ava, ben, gus]);

  await hostAction(ava.page, 'remove');
  await ava.page.getByRole('button', { name: 'Remove Gus from this game' }).click();
  await expect(confirmDialog(ava.page, 'Remove Gus from this game?')).toBeVisible();
  await confirmButton(ava.page).click();

  await expectBackOnJoinScreen(page, code, `Ava removed you from room ${code}.`);
  for (const p of [ava, ben]) await expect(gameBoard(p.page)).toBeVisible();

  // Joining again while the game runs is refused.
  await page.getByLabel('Your name').fill('Gus');
  await page.getByRole('button', { name: 'Join as guest' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Room not found or not joinable.' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/join/${code}$`));
});

test('a guest cannot create a room, nor use any REST route', async ({ players, newGuest }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'protocol check: desktop only');
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const { page } = await newGuest();
  await joinAsGuest(page, code, 'Gus');
  const token = (await storedToken(page))!;
  expect(token).toBeTruthy();

  // In the app: a guest has no lobby. Going there ends the pass and lands on the join screen.
  await page.goto('lobby');
  await expectBackOnJoinScreen(page, code);
  await expect(page.getByRole('button', { name: 'Create party' })).toHaveCount(0);

  // On the wire: the server refuses party:create for a guest pass...
  const connected = await RawSocket.connect(token);
  if (!('socket' in connected)) throw new Error(`guest pass refused: ${connected.refused.message}`);
  const create = await connected.socket.emit('party:create', { maxPlayers: 4 });
  connected.socket.close();
  expect(create).toEqual({ ok: false, error: "Guests can't create rooms. Sign in to host one." });

  // ...and every REST route refuses it.
  expect(await getStatus(`/api/players/${ava.user.username}`, token)).toEqual({ status: 403, code: 'guest_forbidden' });
  expect(await getStatus('/api/admin/users', token)).toEqual({ status: 403, code: 'guest_forbidden' });
});

test("a guest pass is refused for any other room", async ({ players, newGuest }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'protocol check: desktop only');
  const [ava, ben] = await players(2);
  const roomA = await createParty(ava.page);
  const roomB = await createParty(ben.page);
  const { page } = await newGuest();
  await joinAsGuest(page, roomA, 'Gus');
  const token = (await storedToken(page))!;

  // In the app: another room's invite link drops the pass and offers that room's join screen.
  await page.goto(`join/${roomB}`);
  await expect(page.getByRole('heading', { name: 'Join as a guest' })).toBeVisible();
  await expect(page.locator('.js-code')).toHaveText(roomB);
  expect(await storedToken(page)).toBeNull();

  // On the wire: the pass for room A can't join or rejoin room B, but still works for A.
  const connected = await RawSocket.connect(token);
  if (!('socket' in connected)) throw new Error(`guest pass refused: ${connected.refused.message}`);
  const { socket } = connected;
  expect(await socket.emit('party:join', { roomCode: roomB })).toEqual({
    ok: false,
    error: 'Your guest pass only works for the room you were invited to.',
  });
  expect(await socket.emit('party:rejoin', { roomCode: roomB })).toEqual({ ok: true, present: false });
  expect((await socket.emit('party:join', { roomCode: roomA })).ok).toBe(true);
  socket.close();

  await expect(seatsPill(ben.page)).toHaveAccessibleName('Players: 1 of 6 seats filled');
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
});

test("a guest the host removed can't come back from the same browser, even after a reload under a new name", async ({ players, newGuest }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'mints two guest passes: desktop only');
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  const { page } = await newGuest();
  await joinAsGuest(page, code, 'Gus');

  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');
  await seatsPill(ava.page).click();
  await ava.page.getByRole('dialog').getByRole('button', { name: 'Remove Gus from the party' }).click();
  await expect(confirmDialog(ava.page, 'Remove Gus?')).toBeVisible();
  await confirmButton(ava.page).click();
  await expectBackOnJoinScreen(page, code, `Ava removed you from room ${code}.`);

  // This browser is remembered for the room: a reload and another name don't get back in.
  await page.reload();
  await page.getByLabel('Your name').fill('Someone New');
  await page.getByRole('button', { name: 'Join as guest' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "The host removed you from this room, so you can't join it again." })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/join/${code}$`));
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 1 of 6 seats filled');
});

test('names never clash: a guest cannot take a seated name, and an account joining under a guest\'s name keeps it', async ({ players, newGuest }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'mints two guest passes: desktop only');
  const [ava, ben] = await players(2);
  const code = await createParty(ava.page);
  const { page } = await newGuest();

  // The host's name is taken, any case.
  await page.goto(`join/${code}`);
  await page.getByLabel('Your name').fill('ava');
  await page.getByRole('button', { name: 'Join as guest' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Someone in this room already uses that name. Pick another.' })).toBeVisible();

  // "Ben" is free while Ben's account isn't in the room yet.
  await joinAsGuest(page, code, 'Ben');
  await joinParty(ben.page, code);

  // The account keeps "Ben"; the guest shows as "Ben (guest)" and is told why.
  await expect(toast(page, 'Room update')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('so you show as "Ben (guest)" in this room.');
  await seatsPill(ava.page).click();
  const dialog = ava.page.getByRole('dialog');
  await expect(dialog.locator('.prow').filter({ hasText: 'Ben (guest)' }).locator('.chip--guest')).toHaveText('Guest');
  const benRow = dialog.locator('.prow').filter({ hasText: 'Ben' }).filter({ hasNotText: '(guest)' });
  await expect(benRow).toHaveCount(1);
  await expect(benRow.locator('.chip--guest')).toHaveCount(0);
});

test('the only account quits mid-game: the guest plays on against the bot to the end, with no host and no next round', async ({ players, newGuest }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'bot game at real speed: desktop only');
  const [ava] = await players(1);
  const code = await createParty(ava.page);
  await ava.page.locator('.js-add-bot:visible').first().click();
  const levels = ava.page.getByRole('dialog');
  await levels.getByRole('radio', { name: /^Easy/ }).check();
  await levels.getByRole('button', { name: 'Add bot', exact: true }).click();
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 2 of 6 seats filled');

  const { context, page } = await newGuest();
  await joinAsGuest(page, code, 'Gus');
  const gus = asPlayer('Gus', context, page);
  await markReady(ava.page);
  await markReady(page);
  await startGame(ava, [ava, gus]);

  await openRoomMenu(ava.page);
  await ava.page.getByRole('menuitem', { name: 'Quit this game' }).click();
  await confirmButton(ava.page).click();

  await expect(toast(page, 'Ava left the game')).toBeVisible();
  await expect(page.locator('.js-end')).toHaveCount(0);

  // Gus calls on his turns; the bot plays its own; nobody hosts.
  const deadline = Date.now() + 120_000;
  while (!(await overHeading(page).isVisible())) {
    expect(Date.now(), 'the host-less game ends').toBeLessThan(deadline);
    const open = page.locator('.board .cell.is-open').first();
    if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(200);
  }
  await expect(page.locator('.js-host-left')).toHaveText("The host left, so this room has no next round. Leave when you're done.");
  await expect(page.getByRole('button', { name: 'Play again' })).toHaveCount(0);

  // The last guest leaving closes the room.
  await page.getByRole('button', { name: 'Leave room' }).click();
  await expectBackOnJoinScreen(page, code);
});

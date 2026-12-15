import type { Page } from '@playwright/test';
import { CONTROL_PORT } from '../support/env';
import { expect, test, type Player } from '../support/fixtures';
import { arrange, callNumber, gatherParty, markReady, overHeading, playCalls, rigFrom, setupBoard, startGame, toast, turnHolder } from '../support/game';

/** `2026-12-18T21:30` in this machine's time zone, the way the form's date field takes it. */
function localInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The e2e server's hook (scripts/start-server.cjs): this night's start, `inMs` from now. Nothing else moves. */
async function moveStart(id: string, inMs: number): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${CONTROL_PORT}/gamenight/start?id=${encodeURIComponent(id)}&inMs=${inMs}`, { method: 'POST' });
  expect(res.status).toBe(204);
}

/** Ava plays a short rigged game against the others and wins it: that makes them people she knows. */
async function playTogether(ava: Player, others: Player[]): Promise<void> {
  const everyone = [ava, ...others];
  await gatherParty(ava, others);
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  for (const p of others) {
    await arrange(p.page, rig.blocked);
    await markReady(p.page);
  }
  await startGame(ava, everyone);
  await playCalls(everyone, rig.calls.slice(0, -1));
  await callNumber(await turnHolder(everyone), rig.calls.at(-1)!, everyone);
  await expect(overHeading(ava.page)).toHaveText('You win!');
  for (const p of everyone) {
    await p.page.goto('lobby');
    await expect(p.page.getByRole('heading', { name: 'Game nights' })).toBeVisible();
  }
}

const card = (page: Page) => page.locator('.js-gn-card');
const rows = (page: Page) => page.locator('.js-gn-row');

test('schedule a game night, answer, edit, then the host opens the room and the invitees are invited', async ({ players }) => {
  const [ava, ben, cleo] = await players(3);
  await playTogether(ava, [ben, cleo]);

  // Nothing planned yet: the card says so and keeps its place.
  await expect(card(ava.page).locator('.js-gn-empty')).toBeVisible();

  // Ava schedules one for 2 hours from now: 6x6, Blind, with Ben and Cleo.
  const startsAt = Math.ceil((Date.now() + 2 * 60 * 60_000) / 60_000) * 60_000;
  await card(ava.page).getByRole('button', { name: 'Schedule' }).click();
  const form = ava.page.getByRole('dialog', { name: 'Schedule a game night' });
  await form.locator('.js-gn-title').fill('Friday bingo');
  await form.locator('.js-gn-start').fill(localInput(startsAt));
  await form.locator('.js-gn-board').filter({ hasText: '6×6' }).click();
  await form.locator('.js-gn-blind').filter({ hasText: 'On' }).click();
  await form.locator('.js-gn-invitee[data-name="Ben"]').check();
  await form.locator('.js-gn-invitee[data-name="Cleo"]').check();
  await form.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(toast(ava.page, 'Game night scheduled.')).toBeVisible();

  await expect(rows(ava.page)).toHaveCount(1);
  await expect(rows(ava.page).locator('.js-gn-name')).toHaveText('Friday bingo');
  const id = (await rows(ava.page).first().getAttribute('data-night'))!;

  // The invitees are told in the lobby and answer from the card.
  await expect(toast(ben.page, 'Ava invited you to "Friday bingo".')).toBeVisible();
  await expect(toast(cleo.page, 'Ava invited you to "Friday bingo".')).toBeVisible();
  await expect(rows(ben.page)).toHaveCount(1);
  await rows(ben.page).locator('.js-gn-rsvp[data-answer="yes"]').click();
  await expect(rows(ben.page).locator('.js-gn-rsvp[data-answer="yes"]')).toHaveAttribute('aria-pressed', 'true');
  await rows(cleo.page).locator('.js-gn-rsvp[data-answer="no"]').click();
  await expect(rows(cleo.page).locator('.js-gn-rsvp[data-answer="no"]')).toHaveAttribute('aria-pressed', 'true');

  // The host sees who said what.
  await rows(ava.page).getByRole('button', { name: 'Details' }).click();
  const detail = ava.page.getByRole('dialog', { name: 'Friday bingo' });
  await expect(detail.locator('.js-gn-invitees li').filter({ hasText: 'Ben' }).locator('.js-gn-answer')).toHaveText('Yes');
  await expect(detail.locator('.js-gn-invitees li').filter({ hasText: 'Cleo' }).locator('.js-gn-answer')).toHaveText('No');
  await expect(detail.locator('.js-gn-settings')).toContainText('6×6 · Blind');

  // Edit: longer turns. Everyone invited is told.
  await detail.getByRole('button', { name: 'Edit time or settings' }).click();
  const edit = ava.page.getByRole('dialog', { name: 'Edit game night' });
  await edit.locator('.js-gn-turn').filter({ hasText: '60 s' }).click();
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(toast(ava.page, 'Game night updated.')).toBeVisible();
  await expect(toast(ben.page, 'Ava changed the room settings of "Friday bingo".')).toBeVisible();
  await expect(toast(cleo.page, 'Ava changed the room settings of "Friday bingo".')).toBeVisible();

  // Ben adds it to his calendar: the file has the start in UTC and a 15-minute alert.
  await rows(ben.page).getByRole('button', { name: 'Details' }).click();
  const benDetail = ben.page.getByRole('dialog', { name: 'Friday bingo' });
  const download = ben.page.waitForEvent('download');
  await benDetail.getByRole('button', { name: 'Add to calendar' }).click();
  const ics = await (await import('node:fs/promises')).readFile((await (await download).path())!, 'utf-8');
  const stamp = new Date(startsAt).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  expect(ics).toContain(`DTSTART:${stamp}`);
  expect(ics).toContain('TRIGGER:-PT15M');
  expect(ics).toContain('SUMMARY:Bingo: Friday bingo');
  await benDetail.getByRole('button', { name: 'Close', exact: true }).first().click();

  // 15 minutes before: Yes and Maybe get the reminder, a No does not.
  await moveStart(id, 15 * 60_000 + 2000);
  await expect(toast(ben.page, '"Friday bingo" starts in 15 minutes.')).toBeVisible({ timeout: 15_000 });
  await expect(toast(cleo.page, /starts in 15 minutes/)).toHaveCount(0);

  // The start: the host is told to open the room, and does.
  await moveStart(id, 1500);
  await expect(toast(ava.page, 'Time to open the room for "Friday bingo".')).toBeVisible({ timeout: 15_000 });
  await expect(rows(ava.page).locator('.js-gn-open')).toBeVisible();
  await rows(ava.page).locator('.js-gn-open').click();
  await expect(ava.page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  const code = ava.page.url().split('/').pop()!;

  // The saved settings are the room's settings.
  await expect(ava.page.locator('.js-board[data-board="6"]').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(ava.page.locator('.js-blind[data-blind="on"]').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(ava.page.locator('.js-turn').filter({ hasText: '60' }).first()).toHaveAttribute('aria-pressed', 'true');

  // Ben said Yes: the normal in-app invite pops up and takes him in. Cleo said No: nothing.
  const popup = ben.page.getByRole('alertdialog', { name: 'Join a game?' });
  await expect(popup).toContainText(`room ${code}`);
  await popup.getByRole('button', { name: 'Join' }).click();
  await expect(ben.page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(cleo.page.getByRole('alertdialog')).toHaveCount(0);
  await expect(cleo.page).toHaveURL(/\/lobby$/);
});

test('a night the host calls off is called off for everyone, and strangers never see it', async ({ players }) => {
  const [ava, ben, cleo, dev] = await players(4);
  await playTogether(ava, [ben, cleo]);

  await card(ava.page).getByRole('button', { name: 'Schedule' }).click();
  const form = ava.page.getByRole('dialog', { name: 'Schedule a game night' });
  await form.locator('.js-gn-start').fill(localInput(Date.now() + 3 * 60 * 60_000));
  await form.locator('.js-gn-invitee[data-name="Ben"]').check();
  await form.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(rows(ava.page)).toHaveCount(1);
  await expect(toast(ben.page, 'Ava invited you to a game night.')).toBeVisible();

  // Cleo (not invited) and Dev (a stranger) have nothing in their card.
  await expect(rows(cleo.page)).toHaveCount(0);
  await expect(rows(dev.page)).toHaveCount(0);

  await rows(ava.page).getByRole('button', { name: 'Details' }).click();
  await ava.page.getByRole('button', { name: 'Cancel this game night' }).click();
  await ava.page.getByRole('alertdialog').getByRole('button', { name: 'Cancel game night' }).click();
  await expect(toast(ben.page, /Ava cancelled/)).toBeVisible();
  await expect(rows(ben.page).locator('.js-gn-state')).toHaveText('Cancelled');
  await expect(rows(ben.page).locator('.js-gn-rsvp')).toHaveCount(0);
});

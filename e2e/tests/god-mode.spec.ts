import type { Locator, Page } from '@playwright/test';
import { adminState } from '../support/api';
import { ADMIN_FOR_PROJECT } from '../support/env';
import { expect, signIn, test } from '../support/fixtures';
import {
  arrange,
  gameBoard,
  gatherParty,
  linesCount,
  markReady,
  callNumber,
  overHeading,
  playCalls,
  rigFrom,
  setupBoard,
  startGame,
  turnHolder,
} from '../support/game';

function gameOptions(page: Page): Locator {
  return page.getByRole('button', { name: 'Game options' });
}

/**
 * Socket.IO events (not acks or pings) a page receives on sockets it opens from now on.
 * A player's own new badges are left out: a game finished between midnight and 5 am
 * IST earns "Night owl", which says nothing about anyone's God mode.
 */
function eventsReceived(page: Page): string[] {
  const events: string[] = [];
  page.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.startsWith('42')) return;
      if (payload.startsWith('42["profile:badges",') && !/god|swap|suggest/i.test(payload)) return;
      events.push(payload);
    }),
  );
  return events;
}

/**
 * Frames about the game: everything but Ben's own badge news, which can come at
 * a game's end depending on the time of day (the night-owl badge).
 */
function gameFrames(frames: string[]): string[] {
  return frames.filter((f) => !f.startsWith('42["profile:badges",'));
}

/** Everything another player could notice: their screen's text, board and the room's players strip. */
async function whatTheySee(page: Page): Promise<string> {
  return page.locator('main').evaluate((main: HTMLElement) => main.innerText);
}

// Both tests sign in the same admin. Run in parallel, the second sign-in kicks the first
// session out ("Already signed in elsewhere") and that dialog blocks its next click.
test.describe.configure({ mode: 'serial' });

test('God mode: granted by an admin, used only in a game, unseen by the others', async ({ players, newGuest }, testInfo) => {
  const [ava, ben] = await players(2);
  // Listen to every event Ben's app receives: reload so it opens a socket we see.
  const benHeard = eventsReceived(ben.page);
  await ben.page.reload();
  await expect(ben.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();

  // An admin grants Ava the power from Manage players; Ben stays without it.
  const admin = await newGuest();
  await admin.page.goto('login');
  await signIn(admin.page, adminState(ADMIN_FOR_PROJECT[testInfo.project.name]));
  await expect(admin.page).toHaveURL(/\/lobby$/);
  const panel = admin.page.locator('.lobby__admin');
  const avaSwitch = panel.locator('li.prow').filter({ hasText: ava.user.username }).getByRole('switch', { name: 'God mode for Ava' });
  const benSwitch = panel.locator('li.prow').filter({ hasText: ben.user.username }).getByRole('switch', { name: 'God mode for Ben' });
  await expect(avaSwitch).not.toBeChecked();
  await avaSwitch.click();
  await expect(avaSwitch).toBeChecked();
  await expect(benSwitch).not.toBeChecked();
  // Still on after a reload: it is saved on Ava's account.
  await admin.page.reload();
  await expect(avaSwitch).toBeChecked();

  // Nothing in the lobby or while setting up a board.
  await expect(ava.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  await expect(gameOptions(ava.page)).toHaveCount(0);
  await gatherParty(ava, [ben]);
  const rig = rigFrom(await setupBoard(ava.page));
  // Both boards keep 0 lines through every call; Ava will swap hers into a winner.
  await arrange(ava.page, rig.blocked);
  await expect(gameOptions(ava.page)).toHaveCount(0);
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await expect(gameOptions(ava.page)).toHaveCount(0);
  await startGame(ava, [ava, ben]);

  // In the game only Ava has the options menu; it starts off.
  await expect(gameOptions(ava.page)).toBeVisible();
  await expect(gameOptions(ben.page)).toHaveCount(0);
  await expect(ava.page.locator('.gm-hint')).toHaveCount(0);

  // Granting Ben mid-game shows him the menu at once; revoking takes it away again.
  await benSwitch.click();
  await expect(benSwitch).toBeChecked();
  await expect(gameOptions(ben.page)).toBeVisible();
  await benSwitch.click();
  await expect(benSwitch).not.toBeChecked();
  await expect(gameOptions(ben.page)).toHaveCount(0);

  await playCalls([ava, ben], rig.calls);
  await expect(linesCount(ava.page)).toHaveText('0');
  await expect(linesCount(ben.page)).toHaveText('0');

  const heardBefore = benHeard.length;
  const benBefore = await whatTheySee(ben.page);

  await gameOptions(ava.page).click();
  const toggle = ava.page.getByRole('menuitemcheckbox', { name: 'God mode' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(ava.page.locator('.gm-hint')).toHaveText('Tap two numbers to swap');

  // Ava's spare numbers sit on the blocking cells 0, 6, 12, 18, 24 and 4. Moving
  // the four on 0, 12, 24 and 4 to 8, 11, 13 and 16 leaves every called number
  // on rows 0 and 4 and columns 0, 2 and 4: five lines, on the last swap.
  const cell = (i: number) => gameBoard(ava.page).locator('.cell').nth(i);
  const swaps: Array<[number, number]> = [[0, 8], [12, 11], [24, 13], [4, 16]];
  const expectedLines = ['1', '2', '3', '5'];
  const lastCall = rig.calls[rig.calls.length - 1];
  const logLines: string[] = [];
  for (const [k, [a, b]] of swaps.entries()) {
    const [x, y] = [(await cell(a).innerText()).trim(), (await cell(b).innerText()).trim()];
    logLines.unshift(`${x} ⇄ ${y}, after call ${rig.calls.length} (${lastCall})`);
    // The first tap can come within the menu's ghost-click guard; tap again if it was dropped.
    await expect(async () => {
      if ((await cell(a).getAttribute('aria-pressed')) !== 'true') await cell(a).click();
      await expect(cell(a)).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await expect(cell(a)).toHaveClass(/is-swap-pick/);
    await cell(b).click();
    // Only Ava's own count moves; the numbers changed places on her board.
    await expect(linesCount(ava.page)).toHaveText(expectedLines[k]);
    await expect(cell(a)).not.toHaveClass(/is-swap-pick/);
  }

  // Five lines, and still no win: a swap never ends the game; the next call does.
  await expect(overHeading(ava.page)).toHaveCount(0);
  await expect(overHeading(ben.page)).toHaveCount(0);
  await ava.page.waitForTimeout(500);
  await expect(overHeading(ava.page)).toHaveCount(0);
  // Ben heard nothing at all, and his screen names nothing of it.
  expect(benHeard.length).toBeGreaterThan(0);
  expect(benHeard.slice(heardBefore)).toEqual([]);
  expect(benBefore).not.toMatch(/god|swap/i);
  await expect(ben.page.locator('main')).not.toContainText(/god mode|swap/i);

  // Ava's menu lists her swaps, newest first, with the call each came after.
  await gameOptions(ava.page).click();
  const log = ava.page.getByRole('group', { name: 'Your swaps' });
  await expect(log.getByRole('listitem')).toHaveText(logLines);
  // Switch it off so a tap calls again, then the next call ends the game.
  await ava.page.getByRole('menuitemcheckbox', { name: 'God mode' }).click();
  await expect(ava.page.locator('.gm-hint')).toHaveCount(0);
  const finalBoard = (await gameBoard(ava.page).locator('.cell').allInnerTexts()).map((t) => t.trim());
  const caller = await turnHolder([ava, ben]);
  await callNumber(caller, rig.spare[0], [ava, ben]);

  await expect(overHeading(ava.page)).toHaveText('You win!');
  await expect(overHeading(ben.page)).toHaveText('Ava wins');
  // What Ben heard from that call on: the game's states only, with no trace of the swaps.
  const benHears = benHeard.slice(heardBefore);
  expect(gameFrames(benHears).length).toBeGreaterThan(0);
  for (const frame of gameFrames(benHears)) expect(frame).toMatch(/^42\["state",/);
  for (const frame of benHears) expect(frame).not.toMatch(/god|swap/i);
  await expect(ben.page.locator('main')).not.toContainText(/god mode|swap/i);

  // Nothing on the results screen, for either player.
  await expect(gameOptions(ava.page)).toHaveCount(0);
  await expect(ava.page.locator('main')).not.toContainText(/god mode|swap/i);

  // Ava's "How it ended" plays her final board from the first frame, as if it
  // never changed, and shows BINGO only on the call that ended the game.
  await ava.page.getByRole('button', { name: 'How it ended' }).click();
  const replay = ava.page.getByRole('dialog', { name: 'How it ended' });
  const total = rig.calls.length + 1;
  await expect(replay.locator('.js-step')).toHaveText('Your board at the start');
  await expect(replay.locator('.board .cell')).toHaveText(finalBoard);
  await replay.getByRole('button', { name: 'Next call' }).click();
  await ava.page.keyboard.press('End');
  await expect(replay.locator('.js-step')).toHaveText(`Call ${total} of ${total}`);
  // (Next is disabled on the last frame, so it lost focus: buttons from here.)
  await replay.getByRole('button', { name: 'Previous call' }).click();
  // The swaps made five lines after this call; the replay still shows four here.
  await expect(replay.locator('.js-step')).toHaveText(`Call ${total - 1} of ${total}`);
  await expect(replay.locator('.board .cell')).toHaveText(finalBoard);
  await expect(replay.locator('.js-lines')).toHaveText('4 of 5 lines');
  await expect(replay.locator('.letter.is-on')).toHaveCount(4);
  await replay.getByRole('button', { name: 'Next call' }).click();
  await expect(replay.locator('.js-step')).toHaveText(`Call ${total} of ${total}`);
  await expect(replay.locator('.js-lines')).toHaveText('5 of 5 lines');
  await expect(replay.locator('.js-end')).toContainText('You got BINGO.');
  await expect(replay).not.toContainText(/swap|god mode|you took/i);
});

test('God mode suggestions: the holder sees what to call, the other player sees no trace', async ({ players, newGuest }, testInfo) => {
  const [ava, ben] = await players(2);
  const benHeard = eventsReceived(ben.page);
  await ben.page.reload();
  await expect(ben.page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();

  const admin = await newGuest();
  await admin.page.goto('login');
  await signIn(admin.page, adminState(ADMIN_FOR_PROJECT[testInfo.project.name]));
  await expect(admin.page).toHaveURL(/\/lobby$/);
  const avaSwitch = admin.page.locator('.lobby__admin li.prow').filter({ hasText: ava.user.username }).getByRole('switch', { name: 'God mode for Ava' });
  await avaSwitch.click();
  await expect(avaSwitch).toBeChecked();

  // Ava's board wins on the last of the rigged calls; Ben's never gets near.
  await gatherParty(ava, [ben]);
  const rig = rigFrom(await setupBoard(ava.page));
  await arrange(ava.page, rig.winner);
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);

  // Play to the point where Ava is to call and one number is left to win:
  // all but the last rigged call made, plus (if needed) Ben calling the spare
  // that sits on cell 18 of Ava's board and cell 4 of his: it finishes no line on either.
  await playCalls([ava, ben], rig.calls.slice(0, 17));
  if ((await turnHolder([ava, ben])) === ben) {
    await callNumber(ben, rig.calls[17], [ava, ben]);
  } else {
    await callNumber(ava, rig.calls[17], [ava, ben]);
    await callNumber(ben, rig.spare[5], [ava, ben]);
  }
  expect(await turnHolder([ava, ben])).toBe(ava);
  const winning = rig.calls[18];

  // Off: nothing on the board.
  const tips = (page: Page) => gameBoard(page).locator('.cell.is-tip, .cell.is-avoid');
  await expect(tips(ava.page)).toHaveCount(0);

  const heardBefore = benHeard.length;
  const benBefore = await whatTheySee(ben.page);

  await gameOptions(ava.page).click();
  const suggest = ava.page.getByRole('menuitemcheckbox', { name: /Suggestions/ });
  await expect(suggest).toHaveAttribute('aria-checked', 'false');
  await suggest.click();

  // The winning number is marked on Ava's board, softly, and it is the only tip.
  const tipCell = gameBoard(ava.page).locator('.cell.is-tip');
  await expect(tipCell).toHaveCount(1);
  await expect(tipCell).toHaveText(String(winning));
  // Above her board, one action leads: the call and its chance.
  await expect(ava.page.locator('.js-gm-act')).toHaveText(`Call ${winning} · 100%`);
  await expect(ben.page.locator('.js-gm-act, .js-gm-swap')).toHaveCount(0);

  // The menu shows the switch on and names the tip; the swap switch is still off.
  await gameOptions(ava.page).click();
  await expect(suggest).toHaveAttribute('aria-checked', 'true');
  // A sure win: the chance is shown, 100%.
  await expect(suggest.locator('.gm-tip')).toHaveText(`Try ${winning} · 100%`);
  await expect(ava.page.getByRole('menuitemcheckbox', { name: 'God mode' })).toHaveAttribute('aria-checked', 'false');
  await ava.page.keyboard.press('Escape');
  await expect(suggest).toHaveCount(0);

  expect(await whatTheySee(ben.page)).toBe(benBefore);
  await expect(tips(ben.page)).toHaveCount(0);
  // Taps still call: Ava takes the tip and wins.
  await callNumber(ava, winning, [ava]);
  await expect(overHeading(ava.page)).toHaveText('You win!');
  await expect(overHeading(ben.page)).toHaveText('Ava wins');

  // Ben heard only the result of Ava's call: the switch and the tip sent him nothing,
  // his screen did not change, and no frame he ever got carries a suggestion.
  const benHears = gameFrames(benHeard.slice(heardBefore));
  expect(benHears.length).toBe(1);
  expect(benHears[0]).toMatch(/^42\["state",/);
  for (const frame of benHeard.slice(heardBefore)) expect(frame).not.toMatch(/god/i);
  for (const frame of benHeard) expect(frame).not.toMatch(/suggest|"avoid"|"best"/i);
  expect(benBefore).not.toMatch(/suggest|try \d/i);
  await expect(tips(ben.page)).toHaveCount(0);
  await expect(gameOptions(ben.page)).toHaveCount(0);
  await expect(tips(ava.page)).toHaveCount(0);
});

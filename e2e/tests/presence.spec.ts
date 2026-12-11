import { expect, test } from '../support/fixtures';
import type { Player } from '../support/fixtures';
import {
  arrange,
  calledOnBoard,
  callNumber,
  gameBoard,
  gatherParty,
  latestCall,
  markReady,
  openRoomMenu,
  overHeading,
  rigFrom,
  setupBoard,
  startGame,
  stripEntry,
  toast,
  turnBanner,
  turnHolder,
} from '../support/game';

/*
 * The server's presence timings are constants, not read from env, so these
 * tests run on the real ones: 30 s disconnect grace, 30 s turn, 1.5 s before
 * an away player's turn is auto-called.
 */
const GRACE = 30_000;
const PAST_GRACE = GRACE + 20_000;

/** Closes the app in this tab (the socket drops), as if the phone went to sleep. */
async function drop(p: Player): Promise<void> {
  await p.page.goto('about:blank');
}

async function comeBack(p: Player, code: string): Promise<void> {
  await p.page.goto(`room/${code}`);
  await expect(gameBoard(p.page).or(overHeading(p.page))).toBeVisible();
}

test('a dropped player goes away, their turns are auto-called, and they can still win on return', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  const code = await gatherParty(ava, [ben]);
  const rig = rigFrom(await setupBoard(ava.page));
  await markReady(ava.page);
  await arrange(ben.page, rig.blocked);
  await markReady(ben.page);
  await startGame(ava, all);

  const toCall = [...rig.calls];
  // Play until Ava has just called, so Ben holds the turn when she drops.
  for (;;) {
    const holder = await turnHolder(all);
    await callNumber(holder, toCall.shift()!, all);
    if (holder === ava) break;
  }

  await drop(ava);
  await expect(stripEntry(ben.page, 'Ava')).toHaveAccessibleName(/\. Reconnecting\./);

  // Ben calls; Ava's turn runs out only after her grace period ends, so she is away by then.
  await callNumber(ben, toCall.shift()!, [ben]);
  await expect(latestCall(ben.page)).toHaveText(/^\d+ auto-called for Ava$/, { timeout: PAST_GRACE });
  await expect(toast(ben.page, /^Auto-called \d+ for Ava\s*Ava is away\. Their turn was called for them\./)).toBeVisible();
  await expect(stripEntry(ben.page, 'Ava')).toHaveAccessibleName(/\. Away · auto-calling\./);

  // Ben's turn again; once he calls, Ava's next turn is auto-called within a couple of seconds.
  const afterFirst = await turnHolder([ben]).then(() => calledOnBoard(ben.page));
  await callNumber(ben, rig.calls.find((n) => !afterFirst.includes(n))!, [ben]);
  await expect
    .poll(async () => (await calledOnBoard(ben.page)).length, { timeout: 10_000 })
    .toBe(afterFirst.length + 2);

  // Ava comes back: she is online again and plays on to win. Ben has at most 4 lines
  // (at most two spare numbers were auto-called), so Ava wins alone.
  await comeBack(ava, code);
  await expect(stripEntry(ben.page, 'Ava')).toHaveAccessibleName(/\. (Online|Calling now)\./);
  const called = await calledOnBoard(ben.page);
  await expect.poll(() => calledOnBoard(ava.page)).toEqual(called);

  for (const n of rig.calls.filter((c) => !called.includes(c))) {
    const holder = await turnHolder(all);
    await callNumber(holder, n, all);
  }
  await expect(overHeading(ava.page)).toHaveText('You win!');
  await expect(overHeading(ben.page)).toHaveText('Ava wins');
});

test('when the host goes away, the host role moves to a connected player', async ({ players }) => {
  const all = await players(3);
  const [ava, ben, cleo] = all;
  await gatherParty(ava, [ben, cleo]);
  for (const p of all) await markReady(p.page);
  await startGame(ava, all);
  await expect(stripEntry(ben.page, 'Ava')).toHaveAccessibleName(/^Ava, host\./);

  await drop(ava);
  // After the grace period the host role moves to a connected player: whoever gets the host buttons.
  let newHost: Player | undefined;
  await expect(async () => {
    const ends = await Promise.all([ben, cleo].map((p) => p.page.locator('.js-end').count()));
    expect(ends.filter(Boolean)).toHaveLength(1);
    newHost = ends[0] ? ben : cleo;
  }).toPass({ timeout: PAST_GRACE });
  const other = newHost === ben ? cleo : ben;

  await expect(toast(newHost!.page, "You're the host now")).toBeVisible();
  await expect(toast(other.page, `${newHost!.name} is the host now`)).toBeVisible();
  // Host controls (beside the board on wide screens, in the room menu on phones).
  await expect(newHost!.page.locator('.js-end')).toHaveCount(1);
  await expect(other.page.locator('.js-end')).toHaveCount(0);
  await openRoomMenu(newHost!.page);
  await expect(newHost!.page.getByRole('menuitem', { name: 'End game for everyone' })).toBeVisible();
  await expect(stripEntry(other.page, newHost!.name)).toHaveAccessibleName(new RegExp(`^${newHost!.name}, host\\.`));
  await expect(stripEntry(other.page, 'Ava')).toHaveAccessibleName(/^Ava\. Away · auto-calling\./);
});

test('with nobody online the game pauses: no turns are called until someone returns', async ({ players }) => {
  const all = await players(2);
  const code = await gatherParty(all[0], [all[1]]);
  for (const p of all) await markReady(p.page);
  await startGame(all[0], all);

  const p = await turnHolder(all);
  const q = all.find((x) => x !== p)!;
  await drop(q);
  await drop(p);

  // Nothing in any browser can watch a game that nobody is connected to, so
  // wait out the 30 s turn and the 30 s grace on the server's own clock.
  // Without the pause, p's turn would be auto-called in this time.
  await p.page.waitForTimeout(GRACE + 5_000);

  await comeBack(p, code);
  expect(await calledOnBoard(p.page)).toEqual([]);
  await expect(turnBanner(p.page).getByText('Your turn', { exact: true })).toBeVisible();
  await expect(stripEntry(p.page, q.name)).toHaveAccessibleName(/\. Away · auto-calling\./);

  // The game runs again: p calls, then q's turn is auto-called.
  const n = Number(await p.page.locator('.board .cell.is-open').first().innerText());
  await callNumber(p, n);
  await expect(latestCall(p.page)).toHaveText(new RegExp(`^\\d+ auto-called for ${q.name}$`), { timeout: 10_000 });
  await expect(toast(p.page, new RegExp(`^Auto-called \\d+ for ${q.name}`))).toBeVisible();
});

test.skip('a game with nobody online for 5 minutes is abandoned', () => {
  // ABANDONED_GAME_MS is a 5-minute constant on the server with no env or
  // test hook, so this is left out of the suite rather than slowing it down.
});

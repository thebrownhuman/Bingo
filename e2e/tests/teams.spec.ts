import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import {
  arrange,
  callNumber,
  gameBoard,
  gatherParty,
  markReady,
  openRoomMenu,
  overHeading,
  rigFrom,
  seatsPill,
  setupBoard,
  startGame,
  toast,
  turnHolder,
} from '../support/game';

/*
 * Teams: the host turns teams on in room settings and moves players between
 * Red and Blue. Everyone plays their own board; the first teammate to finish
 * wins for the whole team. Partners see each other's boards in game, and the
 * server never sends a player the other team's boards.
 */

const AUTH_KEY = 'bingo-party-auth';

/** The `state` payloads a page receives on sockets it opens from now on. */
function statesReceived(page: Page): string[] {
  const states: string[] = [];
  page.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.startsWith('42["state",')) states.push(payload);
    }),
  );
  return states;
}

/** userIds of every teammate board a page was sent. */
function teammateIdsSent(states: string[]): Set<string> {
  const ids = new Set<string>();
  for (const frame of states) {
    const [, state] = JSON.parse(frame.slice(2)) as [string, { yourTeammates?: Array<{ userId: string }> }];
    for (const mate of state.yourTeammates ?? []) ids.add(mate.userId);
  }
  return ids;
}

/** Reloads a lobby page so the frames of its new socket are seen. */
async function listen(page: Page): Promise<string[]> {
  const states = statesReceived(page);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  return states;
}

/** Whichever copy of a control is on screen (phones and desktops place the settings card differently). */
const onScreen = (page: Page, selector: string) => page.locator(selector).filter({ visible: true });

async function turnTeamsOn(host: Player, others: Player[]): Promise<void> {
  const on = onScreen(host.page, '.js-teams[data-teams="on"]');
  await on.click();
  await expect(on).toHaveAttribute('aria-pressed', 'true');
  for (const p of others) await expect(toast(p.page, `${host.name} turned teams on.`)).toBeVisible();
}

/** "Red team · 2" headings of the setup list on screen. */
const teamHeads = (page: Page) => onScreen(page, '.js-team-head');

/** The bot level dialog: picks `level` and adds the bot. */
async function addBot(page: Page, level: 'Easy' | 'Normal'): Promise<void> {
  const button = page.locator('.js-add-bot:visible');
  if (await button.count()) await button.first().click();
  else {
    await openRoomMenu(page);
    await page.getByRole('menuitem', { name: 'Add a bot…' }).click();
  }
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: new RegExp(`^${level}`) }).check();
  await dialog.getByRole('button', { name: 'Add bot', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** Opens the Team dialog from the players strip; returns it. */
async function openTeamBoards(page: Page) {
  await page.locator('app-players-strip .js-team-boards').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: /^(Red|Blue) team boards$/ })).toBeVisible();
  return dialog;
}

/** Calls the first open number whenever a human holds the turn, until the game is over. */
async function playToTheEnd(humans: Player[]): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (!(await overHeading(humans[0].page).isVisible())) {
    expect(Date.now(), 'the game ends').toBeLessThan(deadline);
    for (const me of humans) {
      const open = me.page.locator('.board .cell.is-open').first();
      if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    }
    await humans[0].page.waitForTimeout(200);
  }
}

test('2v2 with bots: the host sets the teams, partners see each other’s board and the game ends for a team', async ({ players }) => {
  const [ava, ben] = await players(2);
  const avaStates = await listen(ava.page);
  await gatherParty(ava, [ben]);

  // Teams on: Ava and Ben split by join order, Red first.
  await turnTeamsOn(ava, [ben]);
  await expect(onScreen(ben.page, '.js-teams-ro')).toHaveText('Red v Blue');
  await markReady(ava.page);
  await expect(teamHeads(ava.page)).toHaveText(['Red team · 1', 'Blue team · 1']);

  // The host moves Ben over to Red: Blue is empty, so nobody can start.
  await onScreen(ava.page, '.js-team-move[aria-label="Move Ben to the Red team"]').click();
  await expect(teamHeads(ava.page)).toHaveText(['Red team · 2', 'Blue team · 0']);
  await expect(toast(ben.page, 'Ava moved Ben to the Red team.')).toBeVisible();
  await markReady(ben.page);
  await expect(ben.page.locator('.js-wait-note')).toHaveText('Waiting for Ava to put someone on the Blue team.');
  const start = ava.page.locator('.js-start');
  await expect(start).toHaveText('Blue team needs a player');
  await expect(start).toBeDisabled();
  await expect(ava.page.locator('app-auto-start')).toHaveCount(0);
  // Ben can't move anyone.
  await expect(ben.page.locator('.js-team-move')).toHaveCount(0);

  // Bots join the smaller team: both go to Blue.
  await addBot(ava.page, 'Normal');
  await addBot(ava.page, 'Normal');
  await expect(seatsPill(ava.page)).toHaveAccessibleName('Players: 4 of 6 seats filled');
  await expect(teamHeads(ben.page)).toHaveText(['Red team · 2', 'Blue team · 2']);
  await expect(onScreen(ben.page, '.prow').filter({ hasText: 'Bot' }).locator('.js-team-chip')).toHaveText(['Blue', 'Blue']);
  await startGame(ava, [ava, ben]);

  // In game: Ava's Team button shows Ben's board, and only his.
  const dialog = await openTeamBoards(ava.page);
  await expect(dialog.getByRole('heading', { name: 'Red team boards' })).toBeVisible();
  await expect(dialog.locator('.js-team-board')).toHaveCount(1);
  await expect(dialog.locator('.js-team-board .tb__name')).toHaveText('Ben');
  await expect(dialog.locator('.tb__board i')).toHaveCount(25);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
  const benDialog = await openTeamBoards(ben.page);
  await expect(benDialog.locator('.js-team-board .tb__name')).toHaveText('Ava');
  await benDialog.getByRole('button', { name: 'Done' }).click();

  await playToTheEnd([ava, ben]);
  const heading = await overHeading(ava.page).textContent();
  expect(heading).toMatch(/^(Red team wins!|Blue team wins!|It's a draw!)$/);
  await expect(overHeading(ben.page)).toHaveText(heading!);
  if (heading === 'Red team wins!') {
    await expect(ava.page.locator('.over__sub')).toContainText(/got BINGO for the Red team\./);
    await expect(ava.page.locator('.js-stamp')).toHaveText('Bingo · Red team');
  }

  // On the wire: Ava was only ever sent Ben's board.
  expect([...teammateIdsSent(avaStates)]).toEqual([ben.user.id]);
});

test('2v2: turns alternate teams, a teammate finishing wins for both, and the other team never gets their boards', async ({ players }) => {
  const all = await players(4);
  const [ava, ben, cleo, dev] = all;
  const avaStates = await listen(ava.page);
  await gatherParty(ava, [ben, cleo, dev]);
  await turnTeamsOn(ava, [ben, cleo, dev]);
  const red = [ava, cleo];

  // Cleo alone can finish, on the last call; nobody else makes a line.
  const rig = rigFrom(await setupBoard(ava.page));
  await arrange(ava.page, rig.blocked);
  await markReady(ava.page);
  await Promise.all([
    arrange(ben.page, rig.blocked).then(() => markReady(ben.page)),
    arrange(cleo.page, rig.winner).then(() => markReady(cleo.page)),
    arrange(dev.page, rig.blocked).then(() => markReady(dev.page)),
  ]);
  await expect(teamHeads(dev.page)).toHaveText(['Red team · 2', 'Blue team · 2']);
  await startGame(ava, all);

  // Whoever holds the turn calls; Red and Blue take turns.
  const holders: Player[] = [];
  for (const n of rig.calls.slice(0, -1)) {
    const holder = await turnHolder(all);
    holders.push(holder);
    await callNumber(holder, n, all);
  }
  const teamOf = (p: Player) => (red.includes(p) ? 'red' : 'blue');
  for (let i = 1; i < holders.length; i++) expect(teamOf(holders[i]), `call ${i + 1}`).not.toBe(teamOf(holders[i - 1]));

  // Ava watches Cleo's board fill up: every call so far is marked on it.
  const dialog = await openTeamBoards(ava.page);
  await expect(dialog.locator('.js-team-board .tb__name')).toHaveText('Cleo');
  await expect(dialog.locator('.tb__board i.h')).toHaveCount(rig.calls.length - 1);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(gameBoard(ava.page)).toBeVisible();

  // The last call: Cleo gets BINGO, and the Red team wins.
  await callNumber(await turnHolder(all), rig.calls.at(-1)!, all);
  for (const p of all) {
    await expect(overHeading(p.page)).toHaveText('Red team wins!');
    await expect(p.page.locator('.js-stamp')).toHaveText('Bingo · Red team');
  }
  await expect(ava.page.locator('.over__sub')).toContainText('Cleo got BINGO for the Red team.');
  await expect(cleo.page.locator('.over__sub')).toContainText('You got BINGO for the Red team.');

  // Both Red players get the win; Blue gets none.
  const wins = async (p: Player) => {
    const token = await p.page.evaluate((key) => (JSON.parse(localStorage.getItem(key)!) as { token: string }).token, AUTH_KEY);
    const res = await p.page.request.get('api/profile/me', { headers: { Authorization: `Bearer ${token}` } });
    return ((await res.json()) as { stats: { wins: number; coWins: number } }).stats;
  };
  for (const p of red) await expect.poll(() => wins(p)).toMatchObject({ wins: 1, coWins: 0 });
  for (const p of [ben, dev]) await expect.poll(() => wins(p)).toMatchObject({ wins: 0 });

  // On the wire: Ava was sent Cleo's board, never Ben's or Dev's.
  expect([...teammateIdsSent(avaStates)]).toEqual([cleo.user.id]);
});

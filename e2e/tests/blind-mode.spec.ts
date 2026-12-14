import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import {
  arrange,
  callNumber,
  gatherParty,
  linesCount,
  markReady,
  overHeading,
  playCalls,
  rigFrom,
  setupBoard,
  startGame,
  stripEntry,
  toast,
  turnHolder,
} from '../support/game';

/*
 * Blind mode: the host turns it on in room settings. While the game runs,
 * each player is sent only their own line count (and their teammates' in
 * Teams); everyone else's arrives as null and shows as "?". When the game
 * ends every count is revealed. Called numbers stay public throughout.
 *
 * The checks below read the socket frames each page receives, so they prove
 * what reaches the browser, not only what the page draws.
 */

interface WirePlayer {
  userId: string;
  linesCompleted: number | null;
}
interface WireState {
  status: string;
  calledNumbers: number[];
  settings?: { blind?: true };
  players: WirePlayer[];
}

/** Every `state` payload a page receives on sockets it opens from now on. */
function statesReceived(page: Page): WireState[] {
  const states: WireState[] = [];
  page.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.startsWith('42["state",')) states.push((JSON.parse(payload.slice(2)) as [string, WireState])[1]);
    }),
  );
  return states;
}

/** Reloads a lobby page so the frames of its new socket are seen. */
async function listen(page: Page): Promise<WireState[]> {
  const states = statesReceived(page);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Ready for a game?' })).toBeVisible();
  return states;
}

/** Whichever copy of a control is on screen (phones and desktops place the settings card differently). */
const onScreen = (page: Page, selector: string) => page.locator(selector).filter({ visible: true });

/** A player's strip button in a Teams game, whose label carries the team ("Cleo, Red team. …"). */
const teamSeat = (page: Page, name: string) => page.locator('app-players-strip').getByRole('button', { name: new RegExp(`^${name}[ ,.]`) });

async function turnBlindOn(host: Player, others: Player[]): Promise<void> {
  const on = onScreen(host.page, '.js-blind[data-blind="on"]');
  await on.click();
  await expect(on).toHaveAttribute('aria-pressed', 'true');
  for (const p of others) {
    await expect(toast(p.page, `${host.name} turned Blind on.`)).toBeVisible();
    await expect(onScreen(p.page, '.js-blind-ro')).toHaveText('On');
  }
}

/**
 * What one viewer was sent during the game: every count of `hidden` players
 * is null, every count of `shown` players (itself, teammates) is a number.
 * Returns the highest count each shown player reached on the wire.
 */
function checkInGame(states: WireState[], shown: Player[], hidden: Player[]): Map<string, number> {
  const playing = states.filter((s) => s.status === 'in_progress');
  expect(playing.length, 'states received during the game').toBeGreaterThan(0);
  const best = new Map<string, number>();
  for (const s of playing) {
    expect(s.settings?.blind).toBe(true);
    for (const p of s.players) {
      if (hidden.some((h) => h.user.id === p.userId)) expect(p.linesCompleted, `hidden ${p.userId}`).toBeNull();
      else if (shown.some((h) => h.user.id === p.userId)) {
        expect(typeof p.linesCompleted, `shown ${p.userId}`).toBe('number');
        best.set(p.userId, Math.max(best.get(p.userId) ?? 0, p.linesCompleted!));
      }
    }
  }
  return best;
}

/** A player's own line count over their board, once it settles above zero (three or four before the last call). */
async function ownLines(page: Page): Promise<number> {
  await expect(linesCount(page)).toHaveText(/^[34]$/);
  return Number(await linesCount(page).textContent());
}

/** The finished game reveals every count: `expected` maps userId to lines. */
function checkRevealed(states: WireState[], expected: Record<string, number>): void {
  const done = states.filter((s) => s.status === 'finished').at(-1);
  expect(done, 'a finished state').toBeTruthy();
  for (const [id, lines] of Object.entries(expected)) expect(done!.players.find((p) => p.userId === id)?.linesCompleted, id).toBe(lines);
}

test('Blind mode: opponents show "?" and their counts never reach the browser until the game ends', async ({ players }) => {
  const [ava, ben] = await players(2);
  const avaStates = await listen(ava.page);
  const benStates = await listen(ben.page);
  await gatherParty(ava, [ben]);

  await turnBlindOn(ava, [ben]);
  for (const p of [ava, ben]) await expect(p.page.locator('.js-blind-badge')).toBeVisible();

  // With Speed on too, both badges sit in the bar and nothing spills out of it; then Speed goes off again.
  const speed = (o: 'on' | 'off') => onScreen(ava.page, `.js-speed[data-speed="${o}"]`);
  await speed('on').click();
  await expect(toast(ben.page, 'Ava turned Speed on.')).toBeVisible();
  for (const p of [ava, ben]) {
    await expect(p.page.locator('.js-speed-badge')).toBeVisible();
    await expect(p.page.locator('.js-blind-badge')).toBeVisible();
    const bar = await p.page.locator('header.topbar--room').first().evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(bar.scroll, 'the room bar does not overflow').toBeLessThanOrEqual(bar.client);
  }
  await speed('off').click();
  await expect(ben.page.locator('.js-speed-badge')).toHaveCount(0);

  // Ben's board builds lines as the numbers are called; Ava's never makes one.
  const rig = rigFrom(await setupBoard(ava.page));
  await arrange(ava.page, rig.blocked);
  await markReady(ava.page);
  await arrange(ben.page, rig.winner);
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);

  // Every call but the last: Ben has three or four lines (where the last number sits on his board decides).
  await playCalls([ava, ben], rig.calls.slice(0, -1));
  const benLines = await ownLines(ben.page);
  await expect(linesCount(ava.page)).toHaveText('0');
  for (const p of [ava, ben]) await expect(p.page.locator('.js-blind-badge')).toBeVisible();

  // On screen: each sees the other's count as "?", their own as a number.
  await expect(stripEntry(ava.page, 'Ben')).toHaveAccessibleName(/Lines hidden until the end\.$/);
  await expect(stripEntry(ava.page, 'Ben').locator('.pl__s')).toContainText('? of 5');
  await expect(stripEntry(ben.page, 'Ava')).toHaveAccessibleName(/Lines hidden until the end\.$/);
  await expect(stripEntry(ben.page, 'Ben')).toHaveAccessibleName(new RegExp(`${benLines} of 5 lines\\.$`));

  // On the wire, so far: nobody was sent the other's count, and Ben's own did climb.
  expect(checkInGame([...avaStates], [ava], [ben]).get(ava.user.id)).toBe(0);
  expect(checkInGame([...benStates], [ben], [ava]).get(ben.user.id)).toBe(benLines);
  // Called numbers stay public.
  expect(avaStates.at(-1)!.calledNumbers).toEqual(rig.calls.slice(0, -1));

  // The last call: Ben wins, and the results show every count.
  await callNumber(await turnHolder([ava, ben]), rig.calls.at(-1)!, [ava, ben]);
  await expect(overHeading(ava.page)).toHaveText('Ben wins');
  await expect(overHeading(ben.page)).toHaveText('You win!');
  await expect(ava.page.locator('.over__sub')).toContainText('You had 0 of 5 lines.');

  // The whole game on the wire: hidden until the end, all revealed in the finished state.
  checkInGame(avaStates, [ava], [ben]);
  checkInGame(benStates, [ben], [ava]);
  checkRevealed(avaStates, { [ava.user.id]: 0, [ben.user.id]: 5 });
  checkRevealed(benStates, { [ava.user.id]: 0, [ben.user.id]: 5 });

  // How it ended replays Ben's board to its five lines.
  await ben.page.getByRole('button', { name: 'How it ended' }).click();
  const dialog = ben.page.getByRole('dialog', { name: 'How it ended' });
  await dialog.locator('.js-scrub').focus();
  await ben.page.keyboard.press('End');
  await expect(dialog.locator('.js-lines')).toHaveText('5 of 5 lines');
});

test('Teams + Blind: partners see each other’s counts, the other team’s stay hidden until the end', async ({ players }) => {
  const all = await players(4);
  const [ava, ben, cleo, dev] = all;
  const avaStates = await listen(ava.page);
  const benStates = await listen(ben.page);
  await gatherParty(ava, [ben, cleo, dev]);

  const teamsOn = onScreen(ava.page, '.js-teams[data-teams="on"]');
  await teamsOn.click();
  await expect(teamsOn).toHaveAttribute('aria-pressed', 'true');
  await turnBlindOn(ava, [ben, cleo, dev]);
  // Join order splits them: Ava and Cleo Red, Ben and Dev Blue.
  const red = [ava, cleo];
  const blue = [ben, dev];

  // Cleo builds lines and finishes on the last call; nobody else makes a line.
  const rig = rigFrom(await setupBoard(ava.page));
  await arrange(ava.page, rig.blocked);
  await markReady(ava.page);
  await Promise.all([
    arrange(ben.page, rig.blocked).then(() => markReady(ben.page)),
    arrange(cleo.page, rig.winner).then(() => markReady(cleo.page)),
    arrange(dev.page, rig.blocked).then(() => markReady(dev.page)),
  ]);
  await startGame(ava, all);

  await playCalls(all, rig.calls.slice(0, -1));
  const cleoLines = await ownLines(cleo.page);

  // Ava sees her partner Cleo's count, and "?" for Ben and Dev.
  await expect(teamSeat(ava.page, 'Cleo')).toHaveAccessibleName(new RegExp(`${cleoLines} of 5 lines\\.$`));
  for (const name of ['Ben', 'Dev']) await expect(teamSeat(ava.page, name)).toHaveAccessibleName(/Lines hidden until the end\.$/);
  // Ben (Blue) sees Dev's count but not Cleo's three lines.
  await expect(teamSeat(ben.page, 'Dev')).toHaveAccessibleName(/0 of 5 lines\.$/);
  for (const name of ['Ava', 'Cleo']) await expect(teamSeat(ben.page, name)).toHaveAccessibleName(/Lines hidden until the end\.$/);

  expect(checkInGame([...avaStates], red, blue).get(cleo.user.id)).toBe(cleoLines);
  checkInGame([...benStates], blue, red);

  await callNumber(await turnHolder(all), rig.calls.at(-1)!, all);
  for (const p of all) await expect(overHeading(p.page)).toHaveText('Red team wins!');

  const final = { [ava.user.id]: 0, [ben.user.id]: 0, [cleo.user.id]: 5, [dev.user.id]: 0 };
  checkInGame(avaStates, red, blue);
  checkInGame(benStates, blue, red);
  checkRevealed(avaStates, final);
  checkRevealed(benStates, final);
});

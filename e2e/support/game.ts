import { expect, type Locator, type Page } from '@playwright/test';
import type { Player } from './fixtures';

/*
 * Helpers that play the game through the UI, the way a player would.
 *
 * The client drops board taps that land within ~450 ms after a dialog, menu
 * or toast closes (its mobile ghost-click guard), so every tap that matters
 * is retried with `toPass` until its effect shows up, rather than slept on.
 */

const TAP_RETRY = { timeout: 20_000, intervals: [250, 500, 750] };

// ---------------------------------------------------------------- lobby

/** Sets the seat count, creates a party and returns its room code. */
export async function createParty(page: Page, seats = 6): Promise<string> {
  const num = page.locator('.stepper .num');
  for (let i = 0; i < 8; i++) {
    const now = Number(await num.textContent());
    if (now === seats) break;
    await page.getByRole('button', { name: now < seats ? 'More seats' : 'Fewer seats' }).click();
    await expect(num).not.toHaveText(String(now));
  }
  await expect(num).toHaveText(String(seats));
  await page.getByRole('button', { name: 'Create party' }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  return page.url().split('/').pop()!;
}

export function roomCodeField(page: Page): Locator {
  return page.getByLabel('Room code');
}

/** Joins a party by code from the lobby. */
export async function joinParty(page: Page, code: string): Promise<void> {
  await roomCodeField(page).fill(code);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/room/${code}$`));
  await expect(page.getByRole('heading', { name: 'Arrange your board' })).toBeVisible();
}

/** Host creates a party and everyone else joins it. Returns the room code. */
export async function gatherParty(host: Player, others: Player[], seats = 6): Promise<string> {
  const code = await createParty(host.page, seats);
  for (const p of others) await joinParty(p.page, code);
  await expect(seatsPill(host.page)).toHaveAccessibleName(`Players: ${others.length + 1} of ${seats} seats filled`);
  return code;
}

export function seatsPill(page: Page): Locator {
  return page.getByRole('button', { name: /^Players: \d+ of \d+ seats filled$/ });
}

// ---------------------------------------------------------------- board setup

/** The 25 numbers on the setup board (36 on a 6x6 board), by cell index (row by row). */
export async function setupBoard(page: Page, size: 5 | 6 = 5): Promise<number[]> {
  const cells = page.locator('.board--setup [data-index]');
  await expect(cells).toHaveCount(size * size);
  return cells.evaluateAll((els) =>
    els
      .map((el) => [Number(el.getAttribute('data-index')), Number(el.textContent!.trim())] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([, n]) => n),
  );
}

function setupCell(page: Page, index: number): Locator {
  return page.locator(`.board--setup [data-index="${index}"]`);
}

/** Puts `value` on cell `target` with tap-to-swap: tap one cell, then the other. */
export async function placeNumber(page: Page, target: number, value: number, size: 5 | 6 = 5): Promise<void> {
  await expect(async () => {
    const board = await setupBoard(page, size);
    if (board[target] === value) return;
    const from = board.indexOf(value);
    const pressed = page.locator('.board--setup [data-index][aria-pressed="true"]');
    const selected = (await pressed.count()) ? Number(await pressed.first().getAttribute('data-index')) : null;
    if (selected !== null && selected !== target && selected !== from) {
      await setupCell(page, selected).click(); // tapping the selected cell again clears it
      await expect(setupCell(page, selected)).toHaveAttribute('aria-pressed', 'false', { timeout: 1000 });
    }
    if (selected !== target && selected !== from) {
      await setupCell(page, target).click();
      await expect(setupCell(page, target)).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
      // The swap bar names the picked number: "Swap N with…".
      await expect(page.locator('.swapbar__n')).toHaveText(String(board[target]), { timeout: 1000 });
    }
    await setupCell(page, selected === from ? target : from).click();
    await expect(setupCell(page, target)).toHaveText(String(value), { timeout: 1000 });
  }).toPass(TAP_RETRY);
  await expect(page.locator('.board--setup [aria-pressed="true"]')).toHaveCount(0);
}

/** Moves numbers so that `layout[index] === value` for every entry given. */
export async function arrange(page: Page, wanted: ReadonlyArray<readonly [index: number, value: number]>, size: 5 | 6 = 5): Promise<void> {
  for (const [index, value] of wanted) await placeNumber(page, index, value, size);
  const board = await setupBoard(page, size);
  for (const [index, value] of wanted) expect(board[index], `cell ${index}`).toBe(value);
}

/** Taps "I'm ready" and waits for the room view (the arrange board goes away). */
export async function markReady(page: Page): Promise<void> {
  await page.getByRole('button', { name: "I'm ready" }).click();
  await expect(page.locator('main.room')).toBeVisible();
  await expect(page.locator('.board--setup')).toHaveCount(0);
}

/**
 * Host starts the game once everyone is ready; waits until every player sees a board.
 * With everyone ready the auto-start countdown runs, so the host presses its
 * "Start now" (the same start as the Start button) instead of waiting it out;
 * after the host pressed Wait, the Start button is back and is pressed.
 */
export async function startGame(host: Player, everyone: Player[]): Promise<void> {
  const startNow = host.page.locator('.js-start-now');
  const start = host.page.locator('.js-start');
  await expect(startNow.or(start)).toBeVisible();
  if (await startNow.isVisible()) {
    // The countdown may reach zero first: then the game started by itself, which is just as good.
    await startNow.click({ timeout: 3_000 }).catch(() => undefined);
  } else {
    await expect(start).toHaveText(/Start game/);
    await expect(start).toBeEnabled();
    await start.click();
  }
  await Promise.all(everyone.map((p) => expect(gameBoard(p.page)).toBeVisible()));
}

/** The auto-start countdown on a player's setup screen. */
export const autoStart = (page: Page) => page.locator('app-auto-start');

// ---------------------------------------------------------------- board rigging
//
// Bingo needs 5 complete lines (rows, columns, diagonals). Lines W = rows 0
// and 4 plus columns 0, 2 and 4 cover the 19 cells in WIN_CELLS. A board
// whose numbers on the six OTHER_CELLS are the "M" set completes exactly
// those 5 lines at the moment the last of the other 19 numbers (the "S" set)
// is called, and no line earlier than that: every other line holds an OTHER
// cell. A board with the M numbers on BLOCK_CELLS has an M number in every
// one of the 12 lines, so it has no line at all while only S is called.

export const WIN_CELLS = [0, 1, 2, 3, 4, 5, 7, 9, 10, 12, 14, 15, 17, 19, 20, 21, 22, 23, 24];
export const OTHER_CELLS = [6, 8, 11, 13, 16, 18];
export const BLOCK_CELLS = [0, 6, 12, 18, 24, 4];

/** The plan for one game, read from a reference board. */
export interface Rig {
  /** Numbers to call, in order; the last one completes everyone's 5 lines. */
  calls: number[];
  /** The six numbers that must not be called. */
  spare: number[];
  /** Layout entries that make a board win exactly on the last call. */
  winner: Array<[number, number]>;
  /** Layout entries that keep a board at 0 lines throughout. */
  blocked: Array<[number, number]>;
}

export function rigFrom(reference: number[]): Rig {
  const spare = OTHER_CELLS.map((i) => reference[i]);
  return {
    calls: WIN_CELLS.map((i) => reference[i]),
    spare,
    winner: OTHER_CELLS.map((i, k) => [i, spare[k]]),
    blocked: BLOCK_CELLS.map((i, k) => [i, spare[k]]),
  };
}

// ---------------------------------------------------------------- playing

export function gameBoard(page: Page): Locator {
  return page.locator('.board[role="grid"]');
}

export function overHeading(page: Page): Locator {
  return page.locator('#over-heading');
}

/** "N of 5 lines" over the board. */
export function linesCount(page: Page): Locator {
  return page.locator('.board-head b');
}

function calledCell(page: Page, n: number): Locator {
  // A pattern game adds ", in the pattern" to the pattern's cells.
  return page.getByRole('button', { name: new RegExp(`^${n}, called(, in the pattern)?$`) });
}

/** The player whose board currently offers numbers to call. */
export async function turnHolder(players: Player[], timeout = 15_000): Promise<Player> {
  let holder: Player | undefined;
  await expect(async () => {
    const open = await Promise.all(players.map((p) => p.page.locator('.board .cell.is-open').count()));
    const at = open.findIndex((n) => n > 0);
    expect(at, 'one player can call').toBeGreaterThanOrEqual(0);
    holder = players[at];
  }).toPass({ timeout, intervals: [100, 250, 500] });
  return holder!;
}

/** Waits until a page shows `n` as called, or the game-over screen. */
export async function expectCalled(page: Page, n: number, timeout = 10_000): Promise<void> {
  await expect(calledCell(page, n).or(overHeading(page))).toBeVisible({ timeout });
}

/** `caller` taps "Call n" (retried past dropped taps); waits for every watcher to see it. */
export async function callNumber(caller: Player, n: number, watchers: Player[] = [caller]): Promise<void> {
  await expect(async () => {
    const cell = caller.page.getByRole('button', { name: new RegExp(`^Call ${n}(, in the pattern)?$`) });
    if (await cell.count()) await cell.click({ timeout: 2000 });
    await expectCalled(caller.page, n, 2000);
  }).toPass(TAP_RETRY);
  await Promise.all(watchers.map((w) => expectCalled(w.page, n)));
}

/** Calls each number in turn order: whoever holds the turn calls the next one. */
export async function playCalls(players: Player[], numbers: number[], watchers: Player[] = players): Promise<void> {
  for (const n of numbers) {
    const holder = await turnHolder(players);
    await callNumber(holder, n, watchers);
  }
}

/** Numbers called so far, as one page shows them on its own board. */
export async function calledOnBoard(page: Page): Promise<number[]> {
  const labels = await gameBoard(page).getByRole('button', { name: /^\d+, called$/ }).evaluateAll((els) =>
    els.map((el) => Number.parseInt(el.getAttribute('aria-label')!, 10)),
  );
  return labels.sort((a, b) => a - b);
}

// ---------------------------------------------------------------- room menu & dialogs

export async function openRoomMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Room menu' }).click();
}

/** Width at which the game shows the host buttons beside the board (`@container app (min-width:880px)` in app.css). */
const WIDE_LAYOUT_PX = 880;
/** Landscape phones (this tall or less) keep the phone controls even when wide. */
const SHORT_LAYOUT_PX = 560;

/**
 * A host control in game. Wide screens show "Remove a player" and "End game"
 * buttons beside the board; phones (and landscape phones) keep them in the room menu. The layout is
 * picked from the viewport, not from whether the button is on screen yet.
 */
export async function hostAction(page: Page, action: 'end' | 'remove'): Promise<void> {
  const size = page.viewportSize();
  if (size && size.width >= WIDE_LAYOUT_PX && size.height > SHORT_LAYOUT_PX) {
    const button = action === 'end' ? page.locator('.js-end') : page.getByRole('button', { name: 'Remove a player', exact: true });
    return button.click();
  }
  await openRoomMenu(page);
  await page.getByRole('menuitem', { name: action === 'end' ? 'End game for everyone' : 'Remove a player…' }).click();
}

export function confirmButton(page: Page): Locator {
  return page.locator('.js-confirm');
}

/** The question on a destructive confirm (remove, end game, leave), which opens as an alertdialog. */
export function confirmDialog(page: Page, text: string): Locator {
  return page.getByRole('alertdialog').getByText(text, { exact: true });
}

/** The in-game turn banner ("Your turn", "Ben's turn", "Ava is away", "Game paused"). */
export function turnBanner(page: Page): Locator {
  return page.getByRole('region', { name: 'Turn' });
}

/** The latest-call line over the called numbers, e.g. "16 auto-called for Ava". */
export function latestCall(page: Page): Locator {
  return page.getByRole('region', { name: 'Called numbers' }).locator('p').first();
}

/** The players' strip button for one player (in game). */
export function stripEntry(page: Page, name: string): Locator {
  return page.locator('app-players-strip').getByRole('button', { name: new RegExp(`^${name}( \\(you\\))?(, host)?\\.`) });
}

/** A toast whose title (and detail, which shares its paragraph) contains `text`. */
export function toast(page: Page, text: string | RegExp): Locator {
  return page.getByRole('region', { name: 'Notifications' }).locator('.toast__t').filter({ hasText: text });
}

/** A toast as it came on screen: its text, where its stack sat, and where the top bar ended. */
export interface SeenToast {
  text: string;
  /** Top of the toast stack (not the toast, which slides in), in CSS px from the top of the window. */
  top: number;
  /** Bottom of the page's top bar, 0 when there is none. */
  barBottom: number;
  innerHeight: number;
  /** Size of the toast's × (Dismiss) button, 0 by 0 when it has none. */
  closeWidth: number;
  closeHeight: number;
}

/**
 * Starts writing down every toast that comes on screen from now on. Toasts
 * close by themselves after 2 s, so a check that comes later (after other
 * steps) asks this record instead of the screen. Returns a reader.
 */
export async function watchToasts(page: Page): Promise<() => Promise<SeenToast[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __seenToasts?: unknown[] };
    if (w.__seenToasts) return;
    const seen: unknown[] = (w.__seenToasts = []);
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (!(node instanceof HTMLElement) || !node.classList.contains('toast')) continue;
          const stack = node.closest('.toasts')?.getBoundingClientRect();
          const bar = document.querySelector('header.topbar')?.getBoundingClientRect();
          const close = node.querySelector('button[aria-label="Dismiss"]')?.getBoundingClientRect();
          seen.push({
            text: node.querySelector('.toast__t')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
            top: stack?.top ?? 0,
            barBottom: bar?.bottom ?? 0,
            innerHeight: window.innerHeight,
            closeWidth: close?.width ?? 0,
            closeHeight: close?.height ?? 0,
          });
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { __seenToasts: SeenToast[] }).__seenToasts);
}

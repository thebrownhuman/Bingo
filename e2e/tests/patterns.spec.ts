import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import { arrange, gameBoard, gatherParty, linesCount, markReady, overHeading, playCalls, callNumber, setupBoard, startGame, stripEntry, toast, turnHolder } from '../support/game';

/*
 * Patterns: the host picks the winning shape in setup. Four corners is won
 * by marking the four corner cells; a full row is no win. The pattern shows
 * in the room notice, as a faint outline on the board, in the progress
 * ("3 of 4 cells") and on the result screen.
 */

/** A toast by its text, whatever language the page reads (the Notifications region's name is translated too). */
const toastIn = (page: Page, text: string) => page.locator('.toast__t').filter({ hasText: text });

/** Whichever copy of a control is on screen (phones and desktops place the settings card differently). */
const onScreen = (page: Page, selector: string) => page.locator(selector).filter({ visible: true });

const CORNERS = [0, 4, 20, 24];
/** Inner cells away from every corner's row and column... and from row 2, which Ava fills. */
const PARKING = [6, 8, 16, 18];

/** Sums layout shifts not caused by input, into window.__cls (runs before the page's own scripts). */
function clsObserver(): void {
  const w = window as unknown as { __cls: number };
  w.__cls = 0;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) w.__cls += e.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

async function pickPattern(host: Player, others: Player[], pattern: string, name: string): Promise<void> {
  const button = onScreen(host.page, `.js-pattern[data-pattern="${pattern}"]`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  for (const p of others) {
    await expect(toast(p.page, `${host.name} set the pattern to ${name}.`)).toBeVisible();
    await expect(onScreen(p.page, '.js-pattern-ro')).toHaveText(name);
  }
}

test('Four corners: a full row is no win, the four corners are', async ({ players }) => {
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);

  // The picker: five shapes, each with a preview; Four corners lights 4 of 25.
  const pats = onScreen(ava.page, '.js-pattern');
  await expect(pats).toHaveCount(5);
  await expect(onScreen(ava.page, '.js-pattern[data-pattern="classic"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(onScreen(ava.page, '.js-pattern[data-pattern="corners"] .pp i.on')).toHaveCount(4);
  // Ben is ready for Classic: the new shape brings his board back, unchanged, to arrange again.
  const early = await setupBoard(ben.page);
  await markReady(ben.page);
  await pickPattern(ava, [ben], 'corners', 'Four corners');
  expect(await setupBoard(ben.page)).toEqual(early);
  await expect(onScreen(ava.page, '.js-pattern-note')).toHaveText('Mark all 4 cells of the shape to win.');

  // The arrange board outlines the corners.
  const ref = await setupBoard(ava.page);
  await expect(ava.page.locator('.board--setup .is-pat')).toHaveCount(4);
  await expect(ava.page.locator('.js-setup-pattern')).toContainText('Pattern: Four corners');
  // Moving onto a corner with the keyboard shows the solid focus ring, not just the pattern's dashes.
  const corner = ava.page.locator('.board--setup [data-index="0"]');
  await ava.page.locator('.board--setup [data-index="1"]').focus();
  await expect(corner).toHaveCSS('outline-style', 'dashed');
  await ava.page.keyboard.press('ArrowLeft');
  await expect(corner).toBeFocused();
  await expect(corner).toHaveCSS('outline-style', 'solid');

  // Ben's corners hold the four winning numbers; Ava parks them inside her board.
  const win = CORNERS.map((i) => ref[i]);
  await arrange(ava.page, PARKING.map((i, k) => [i, win[k]] as [number, number]));
  const avaBoard = await setupBoard(ava.page);
  const row = [10, 11, 12, 13, 14].map((i) => avaBoard[i]);
  await markReady(ava.page);
  await setupBoard(ben.page);
  await arrange(ben.page, CORNERS.map((i, k) => [i, win[k]] as [number, number]));
  await markReady(ben.page);
  await startGame(ava, [ava, ben]);

  for (const p of [ava, ben]) {
    await expect(gameBoard(p.page).locator('.cell.is-pat')).toHaveCount(4);
    await expect(p.page.locator('.board-head')).toContainText('of 4 cells');
  }

  // Ava's middle row: a line in Classic, nothing in Four corners.
  await playCalls([ava, ben], row);
  await expect(linesCount(ava.page)).toHaveText('0');
  await expect(overHeading(ava.page)).toHaveCount(0);

  // Three corners: Ben has 3 of 4, and the strip says so.
  await playCalls([ava, ben], win.slice(0, 3));
  await expect(linesCount(ben.page)).toHaveText('3');
  await expect(stripEntry(ava.page, 'Ben')).toHaveAccessibleName(/3 of 4 cells\.$/);

  // The last corner wins.
  await callNumber(await turnHolder([ava, ben]), win[3], [ava, ben]);
  await expect(overHeading(ava.page)).toHaveText('Ben wins');
  await expect(overHeading(ben.page)).toHaveText('You win!');
  for (const p of [ava, ben]) await expect(p.page.locator('.js-over-pattern')).toHaveText('Pattern: Four corners');
  await expect(ava.page.locator('.over__sub')).toContainText('You had 0 of 4 pattern cells.');

  // How it ended counts Ben's corners, not lines.
  await ben.page.getByRole('button', { name: 'How it ended' }).click();
  const dialog = ben.page.getByRole('dialog', { name: 'How it ended' });
  await dialog.locator('.js-scrub').focus();
  await ben.page.keyboard.press('End');
  await expect(dialog.locator('.js-lines')).toHaveText('4 of 4 cells');
  await expect(dialog.locator('.cell.is-pat')).toHaveCount(4);
});

test('the pattern stays for the next round, reads in Hindi, and fits the screen', async ({ players }) => {
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);
  // Ben reads Hindi: the choice kept on the device, then the room again.
  // Layout shifts are summed from the first paint of the reloaded room (Web Vitals CLS: at most 0.1).
  for (const p of [ava, ben]) await p.page.addInitScript(clsObserver);
  await ben.page.evaluate(() => localStorage.setItem('bingo-party-lang', 'hi'));
  await ben.page.reload();
  await ava.page.reload();
  await expect(ben.page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(ben.page.locator('.board--setup')).toBeVisible();
  await expect(onScreen(ava.page, '.js-pattern')).toHaveCount(5);
  await ben.page.waitForTimeout(1500);
  for (const p of [ava, ben]) expect(await p.page.evaluate(() => (window as unknown as { __cls: number }).__cls), `${p.name}: room CLS`).toBeLessThanOrEqual(0.1);

  const x = onScreen(ava.page, '.js-pattern[data-pattern="x"]');
  await x.click();
  await expect(x).toHaveAttribute('aria-pressed', 'true');
  await expect(toastIn(ben.page, 'Ava ने पैटर्न X सेट किया।')).toBeVisible();
  await expect(onScreen(ben.page, '.js-pattern-ro')).toHaveText('X');

  const frame = onScreen(ava.page, '.js-pattern[data-pattern="frame"]');
  await frame.click();
  await expect(toastIn(ben.page, 'Ava ने पैटर्न फ़्रेम सेट किया।')).toBeVisible();
  await expect(onScreen(ben.page, '.js-pattern-ro')).toHaveText('फ़्रेम');

  // Nothing spills sideways (phones too), and the picker stays put while it loads.
  for (const p of [ava, ben]) {
    const fits = await p.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    expect(fits, `${p.name}: no sideways scroll`).toBe(true);
  }
  await expect(ben.page.locator('.board--setup .is-pat')).toHaveCount(16);

  // Back to Classic: the outline goes.
  await onScreen(ava.page, '.js-pattern[data-pattern="classic"]').click();
  await expect(toastIn(ben.page, 'Ava ने पैटर्न क्लासिक सेट किया।')).toBeVisible();
  await expect(ben.page.locator('.board--setup .is-pat')).toHaveCount(0);

  // The host's picker in Hindi on the narrowest phone: every label wraps inside its button, none cut off.
  await ava.page.setViewportSize({ width: 320, height: 568 });
  await ava.page.evaluate(() => localStorage.setItem('bingo-party-lang', 'hi'));
  await ava.page.reload();
  await expect(ava.page.locator('html')).toHaveAttribute('lang', 'hi');
  await expect(onScreen(ava.page, '.js-pattern[data-pattern="corners"] .rs__pat-t')).toHaveText('चारों कोने');
  const labels = await ava.page.locator('.js-pattern:visible .rs__pat-t').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const b = el.closest('.js-pattern')!.getBoundingClientRect();
      const inside = r.left >= b.left - 0.5 && r.right <= b.right + 0.5 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5;
      return { text: el.textContent, ok: inside && el.scrollWidth <= el.clientWidth + 1 && r.right <= window.innerWidth + 0.5 };
    }),
  );
  expect(labels).toHaveLength(5);
  for (const l of labels) expect(l.ok, `${l.text} fits its button at 320 px`).toBe(true);
  expect(await ava.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'Hindi picker: no sideways scroll').toBe(true);
});

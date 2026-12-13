import type { Page } from '@playwright/test';
import { expect, test, type Player } from '../support/fixtures';
import { markReady, overHeading, startGame } from '../support/game';

/*
 * Fair hints: on your own turn, the Hint button asks the server for a number
 * worked out from your own board and what everyone can see. The number gets a
 * soft highlight until you call; calling it uses one hint, and game over says
 * who used how many. Practice against a bot starts with 3 hints per game.
 */

/** Calls the first open number whenever it is `me`'s turn, until the game is over. Never asks for a hint. */
async function playToTheEnd(me: Player): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (!(await overHeading(me.page).isVisible())) {
    expect(Date.now(), 'the practice game ends').toBeLessThan(deadline);
    const open = me.page.locator('.board .cell.is-open').first();
    if (await open.count()) await open.click({ timeout: 2000 }).catch(() => undefined);
    await me.page.waitForTimeout(200);
  }
}

/** At a small phone size: nothing scrolls sideways, the button, the note and every cell are on screen and uncovered. */
async function expectHintFits(page: Page, width: number, height: number): Promise<void> {
  const at = `${width}x${height}`;
  await page.setViewportSize({ width, height });
  await expect(async () => {
    const fit = await page.evaluate(() => {
      const box = (sel: string) => {
        const r = document.querySelector(sel)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const covered = Array.from(document.querySelectorAll('.board[role="grid"] .cell')).filter((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !hit || !el.contains(hit);
      }).length;
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        docW: document.scrollingElement!.scrollWidth,
        docH: document.scrollingElement!.scrollHeight,
        head: box('.board-head'),
        button: box('.js-hint'),
        note: box('.js-hint-note'),
        board: box('.board[role="grid"]'),
        covered,
      };
    });
    expect(fit.docW, `${at}: page scrolls sideways`).toBeLessThanOrEqual(fit.innerW);
    expect(fit.docH, `${at}: page scrolls down`).toBeLessThanOrEqual(fit.innerH);
    for (const [name, r] of Object.entries({ button: fit.button, note: fit.note, board: fit.board })) {
      expect(r.left >= -0.5 && r.right <= fit.innerW + 0.5 && r.top >= -0.5 && r.bottom <= fit.innerH + 0.5, `${at}: ${name} on screen`).toBe(true);
    }
    expect(fit.button.right, `${at}: button inside the board's header`).toBeLessThanOrEqual(fit.head.right + 0.5);
    expect(fit.note.right, `${at}: note left of the button`).toBeLessThanOrEqual(fit.button.left + 0.5);
    expect(fit.covered, `${at}: cells covered`).toBe(0);
  }).toPass({ timeout: 5000, intervals: [100, 250, 500] });
}

test('a hint highlights a number, calling it uses one, and game over says so', async ({ players }) => {
  const [ava] = await players(1);
  const page = ava.page;
  await page.getByRole('button', { name: 'Practice vs bot' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /^Easy/ }).check();
  await dialog.getByRole('button', { name: 'Start practice', exact: true }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z0-9]{4}$/);
  await markReady(page);
  await startGame(ava, [ava]);

  // The button shows on my turn only, with 3 left.
  const hint = page.locator('.js-hint');
  await expect(page.locator('.board .cell.is-open').first()).toBeVisible({ timeout: 15_000 });
  await expect(hint).toBeVisible();
  await expect(hint).toHaveAccessibleName('Get a hint, 3 left');
  await expect(page.locator('.board .cell.is-hint')).toHaveCount(0);

  await hint.click();
  const hinted = page.locator('.board .cell.is-hint');
  await expect(hinted).toHaveCount(1);
  const number = Number((await hinted.textContent())!.trim());
  await expect(hinted).toHaveAccessibleName(`Call ${number}, the hint`);
  await expect(page.locator('.js-hint-note')).toContainText(`Try ${number}`);
  await expect(page.locator('.js-hint-sr')).toHaveText(new RegExp(`^Hint: call ${number}\\. It .+\\.$`));
  await expect(hint).toHaveAccessibleName('Get a hint, 2 left');

  // It fits the smallest phones, button, note and board together.
  const size = page.viewportSize()!;
  await expectHintFits(page, 320, 568);
  await expectHintFits(page, 390, 664);
  await page.setViewportSize(size);

  // Calling it clears the highlight; the turn passes to the bot.
  await hinted.click();
  await expect(page.locator('.board .cell.is-hint')).toHaveCount(0);
  await expect(page.getByRole('gridcell').getByRole('button', { name: `${number}, called` })).toBeVisible();

  await playToTheEnd(ava);
  await expect(page.locator('.stand li.me small')).toContainText('used 1 hint');
  await expect(page.locator('.stand li:not(.me) small')).not.toContainText('hint');
});

import type { BrowserContext, Page } from '@playwright/test';
import { cspViolations, enforceProductionCsp } from '../support/csp';
import { expect, test } from '../support/fixtures';
import { callNumber, gatherParty, markReady, openRoomMenu, playCalls, rigFrom, arrange, setupBoard, startGame, turnHolder } from '../support/game';

/** Set to a folder to save the TV's screens at each stage (for checking the 10-foot layout by eye). */
const SHOTS = process.env.E2E_TV_SHOTS;

async function shot(tv: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  // Let the last call's entrance animation finish.
  await tv.waitForTimeout(1500);
  const { width, height } = tv.viewportSize()!;
  await tv.screenshot({ path: `${SHOTS}/tv-${width}x${height}-${name}.png` });
}

for (const size of [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
]) {
  test(`a TV at ${size.width}x${size.height} pairs with the host and shows the game to the winner, read only`, async ({ browser, baseURL, players }, testInfo) => {
    // One run per screen size is enough: the TV is its own context, whatever the host uses.
    test.skip(testInfo.project.name === 'phone' && size.width === 1280, 'phone host runs the 1080p TV only');
    const [ava, ben] = await players(2);
    const tvContext: BrowserContext = await browser.newContext({ baseURL, viewport: size });
    try {
      await enforceProductionCsp(tvContext);
      const tv = await tvContext.newPage();
      const violations = cspViolations(tv);
      await tv.goto('tv');

      // Not signed in: the TV shows a code to pair with.
      const codeEl = tv.locator('.js-tv-code');
      await expect(codeEl).toHaveAttribute('data-code', /^[A-Z2-9]{8}$/);
      const code = (await codeEl.getAttribute('data-code'))!;
      await expect(tv.locator('.js-tv-pair-qr svg')).toBeVisible();
      await shot(tv, '1-pair');

      const roomCode = await gatherParty(ava, [ben]);

      // Only the host is offered "Show on TV".
      await openRoomMenu(ben.page);
      await expect(ben.page.getByRole('menuitem', { name: /Leave party/ })).toBeVisible();
      await expect(ben.page.locator('.js-menu-tv')).toHaveCount(0);
      await ben.page.keyboard.press('Escape');

      await openRoomMenu(ava.page);
      await ava.page.locator('.js-menu-tv').click();
      await ava.page.locator('.js-tv-code-input').fill(code.toLowerCase());
      await ava.page.locator('.js-tv-pair').click();
      await expect(ava.page.locator('.js-tv-chip')).toBeVisible();

      // The TV follows the room's setup: room code, who is there.
      const setup = tv.locator('.js-tv-setup');
      await expect(setup).toContainText(roomCode);
      await expect(setup).toContainText('Ava');
      await expect(setup).toContainText('Ben');
      await expect(tv.locator('.js-tv-join-qr svg')).toBeVisible();
      await shot(tv, '2-setup');

      const rig = rigFrom(await setupBoard(ava.page));
      await markReady(ava.page);
      await arrange(ben.page, rig.blocked);
      await markReady(ben.page);
      await startGame(ava, [ava, ben]);

      await expect(tv.locator('.js-tv-game')).toBeVisible();
      const calls = rig.calls.slice(0, -1);
      await playCalls([ava, ben], calls.slice(0, 6));
      await expect(tv.locator('.js-tv-last')).toHaveAttribute('data-number', String(calls[5]));
      await expect(tv.locator('.js-tv-grid .is-called')).toHaveCount(6);
      await expect(tv.locator('.js-tv-turn')).toBeVisible();
      await shot(tv, '3-game');

      await playCalls([ava, ben], calls.slice(6));
      await expect(tv.locator('.js-tv-near')).toHaveCount(0);
      await callNumber(await turnHolder([ava, ben]), rig.calls.at(-1)!, [ava, ben]);

      await expect(tv.locator('.js-tv-win')).toBeVisible();
      await expect(tv.locator('.js-tv-winner > span')).toHaveText(['Ava']);
      await expect(tv.locator('.js-tv-grid .is-called')).toHaveCount(rig.calls.length);
      await shot(tv, '4-win');

      // Ben never saw the TV as a player.
      await expect(ben.page.getByText(/TV/)).toHaveCount(0);

      // The host stops showing it: the TV goes back to a fresh code.
      await openRoomMenu(ava.page);
      await ava.page.locator('.js-menu-tv').click();
      await ava.page.locator('.js-tv-stop').click();
      await expect(tv.locator('.js-tv-ended')).toContainText('stopped showing');
      await expect(codeEl).toHaveAttribute('data-code', /^[A-Z2-9]{8}$/);
      expect(await codeEl.getAttribute('data-code')).not.toBe(code);
      await expect(ava.page.locator('.js-tv-chip')).toHaveCount(0);
      expect(violations).toEqual([]);
    } finally {
      await tvContext.close();
    }
  });
}

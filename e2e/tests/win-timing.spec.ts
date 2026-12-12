import { expect, test } from '../support/fixtures';
import { gatherParty, latestCall, markReady, startGame, toast, turnHolder } from '../support/game';

/*
 * "I tapped my number but the game called a different one for me": a tap
 * made as the turn ring hits zero reaches the server a moment after the
 * deadline. It must still count, instead of the server auto-calling a random
 * number for that player at the same instant.
 */

/** How long after the deadline the player's own client sees, the tap is made. */
const LATE_MS = 400;

test('a tap made just after the turn ring runs out still counts as the player’s own call', async ({ players }) => {
  const all = await players(2);
  const [ava, ben] = all;
  await gatherParty(ava, [ben]);

  // The shortest turn limit, so the test waits 15 s rather than 30.
  const turnTime = ava.page.getByRole('group', { name: 'Turn time' }).filter({ visible: true });
  await turnTime.getByRole('button', { name: '15 seconds' }).click();
  await expect(toast(ben.page, 'Ava set the turn limit to 15 seconds.')).toBeVisible();
  await markReady(ava.page);
  await markReady(ben.page);
  await startGame(ava, all);

  const holder = await turnHolder(all);
  const watcher = holder === ava ? ben : ava;
  const name = holder === ava ? 'Ava' : 'Ben';
  const label = await holder.page.locator('.board .cell.is-open').first().getAttribute('aria-label');
  const number = Number(/^Call (\d+)$/.exec(label ?? '')![1]);

  // Wait for this client's own turn deadline (it already allows for the
  // server's clock), then tap the cell like a player would.
  const result = await holder.page.evaluate(
    async ({ n, lateMs }) => {
      const ng = (window as unknown as { ng: { getComponent: (el: Element) => Record<string, () => number | null> } }).ng;
      const room = ng.getComponent(document.querySelector('app-game-room')!);
      const deadline = room['localTurnDeadline']();
      if (deadline === null) return { clicked: false, late: NaN };
      await new Promise((resolve) => setTimeout(resolve, deadline + lateMs - Date.now()));
      const cell = document.querySelector<HTMLButtonElement>(`.board button[aria-label="Call ${n}"]`);
      cell?.click();
      return { clicked: !!cell, late: Date.now() - deadline };
    },
    { n: number, lateMs: LATE_MS },
  );
  expect(result.late).toBeGreaterThanOrEqual(LATE_MS);
  expect(result.clicked, 'the cell was still open to tap').toBe(true);

  // The tapped number went in as the player's own call, not an auto-call.
  await expect(latestCall(watcher.page)).toHaveText(`${number} called by ${name}`);
  await expect(latestCall(holder.page)).toHaveText(`${number} called by you`);
  await expect(toast(holder.page, 'Your 15 seconds ran out.')).toHaveCount(0);
});

import { expect, test } from '../support/fixtures';
import { createParty, openRoomMenu } from '../support/game';

/*
 * Push alerts are off until the server has VAPID keys (README "Push alerts").
 * The e2e server has none, so the room menu must not offer the switch.
 */
test('without VAPID keys the room menu hides Turn alerts', async ({ players }) => {
  const [ava] = await players(1);
  const { page } = ava;
  const keyReply = page.waitForResponse((r) => r.url().endsWith('/api/push/key'));
  await createParty(page, 2);
  await openRoomMenu(page);
  const reply = await keyReply;
  expect(await reply.json()).toEqual({ enabled: false });
  await expect(page.getByRole('menuitemcheckbox', { name: /Dark mode/ })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: /Turn alerts/ })).toHaveCount(0);
});

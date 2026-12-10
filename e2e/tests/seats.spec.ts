import { expect, test } from '../support/fixtures';
import { gatherParty, roomCodeField } from '../support/game';

test('a party holds at most 8 players and refuses a 9th', async ({ players }) => {
  const all = await players(9);
  const [host, ...rest] = all;
  const ninth = rest.pop()!;

  // The seat stepper stops at 8. Step by the value shown, not by the button's
  // enabled state: that can lag a click on a slow machine.
  const more = ninth.page.getByRole('button', { name: 'More seats' });
  const num = ninth.page.locator('.stepper .num');
  for (let n = Number(await num.innerText()); n < 8; n++) {
    await more.click();
    await expect(num).toHaveText(String(n + 1));
  }
  await expect(more).toBeDisabled();
  await expect(num).toHaveText('8');

  await gatherParty(host, rest, 8); // asserts "8 of 8 seats filled"

  await roomCodeField(ninth.page).fill(await host.page.locator('.room-id b').innerText());
  await ninth.page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(ninth.page.getByText('Room not found or not joinable.')).toBeVisible();
  await expect(ninth.page).toHaveURL(/\/lobby$/);
});

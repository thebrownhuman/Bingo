import { expect, test } from '../support/fixtures';

test('the dark theme toggle sticks across a reload', async ({ players }) => {
  const [ava] = await players(1);
  const { page } = ava;
  const html = page.locator('html');
  const toggle = page.getByRole('button', { name: 'Switch light or dark theme' });

  // Start from light, whatever the system prefers.
  if ((await html.getAttribute('data-theme')) === 'dark') await toggle.click();
  await expect(html).toHaveAttribute('data-theme', 'light');

  await toggle.click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Switch light or dark theme' })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Switch light or dark theme' }).click();
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');
});

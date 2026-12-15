import { test as base, expect, type BrowserContext, type BrowserContextOptions, type Page } from '@playwright/test';
import { createPlayer, type TestUser } from './api';

/** One signed-in player: their own browser context, so each has its own storage and socket. */
export interface Player {
  name: string;
  user: TestUser;
  context: BrowserContext;
  page: Page;
}

const NAMES = ['Ava', 'Ben', 'Cleo', 'Dev', 'Eli', 'Fay', 'Gus', 'Hana', 'Ivo'];

/** Signs in through the login page and waits for the lobby. */
export async function signIn(page: Page, user: Pick<TestUser, 'username' | 'password'>): Promise<void> {
  await page.getByLabel('Username', { exact: true }).fill(user.username);
  await page.getByLabel('Password', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

interface Fixtures {
  /** Options for a context that matches the current project (desktop or phone). */
  playerContext: BrowserContextOptions;
  /** A fresh browser context that is not signed in. Closed after the test. */
  newGuest: () => Promise<{ context: BrowserContext; page: Page }>;
  /**
   * Creates `count` accounts, each signed in on its own context and sitting in the lobby. Closed after the test.
   * Display names come from a short list unless `names` gives them.
   */
  players: (count: number, names?: string[]) => Promise<Player[]>;
}

export const test = base.extend<Fixtures>({
  playerContext: async ({ baseURL, viewport, isMobile, hasTouch, deviceScaleFactor, userAgent, colorScheme }, use) => {
    await use({ baseURL, viewport, isMobile, hasTouch, deviceScaleFactor, userAgent, colorScheme });
  },

  newGuest: async ({ browser, playerContext }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext(playerContext);
      contexts.push(context);
      return { context, page: await context.newPage() };
    });
    await Promise.all(contexts.map((c) => c.close().catch(() => undefined)));
  },

  players: async ({ browser, playerContext }, use) => {
    const contexts: BrowserContext[] = [];
    let used = 0;
    await use(async (count, given) => {
      const names = given?.slice(0, count) ?? NAMES.slice(used, used + count);
      used += count;
      return Promise.all(
        names.map(async (name) => {
          const user = await createPlayer(name);
          const context = await browser.newContext(playerContext);
          contexts.push(context);
          const page = await context.newPage();
          await page.goto('login');
          await signIn(page, user);
          await expect(page).toHaveURL(/\/lobby$/);
          return { name, user, context, page };
        }),
      );
    });
    await Promise.all(contexts.map((c) => c.close().catch(() => undefined)));
  },
});

export { expect };

import { defineConfig } from '@playwright/test';
import {
  ADMIN_FOR_PROJECT,
  API_PORT,
  API_URL,
  BASE_URL,
  CONTROL_PORT,
  DATA_DIR,
  E2E_JWT_SECRET,
  SEED_ADMIN_PASSWORD,
  SEED_PLAYER_PASSWORD,
  WEB_PORT,
} from './support/env';

const CI = !!process.env.CI;
const RESTART_SPEC = /restart\.spec\.ts$/;
const INVITE_ONLINE_SPEC = /invite-online\.spec\.ts$/;

/** The installed Google Chrome locally; on CI the Chromium from `npx playwright install chromium`. */
const channel = CI ? undefined : (process.env.E2E_CHANNEL ?? 'chrome');

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  // Every test drives several browser contexts (one per player).
  workers: Number(process.env.E2E_WORKERS ?? (CI ? 2 : 4)),
  // Presence tests wait out the server's real 30 s disconnect grace.
  timeout: 150_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  globalSetup: './support/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    channel,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: [RESTART_SPEC, INVITE_ONLINE_SPEC],
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'phone',
      testIgnore: [RESTART_SPEC, INVITE_ONLINE_SPEC],
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      },
    },
    {
      // Invites every signed-in player online, so it runs on its own after the parallel tests.
      name: 'invite-online',
      testMatch: INVITE_ONLINE_SPEC,
      dependencies: ['desktop', 'phone'],
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      // Restarts the shared server, so it runs on its own once every other test is done.
      name: 'restart',
      testMatch: RESTART_SPEC,
      dependencies: ['desktop', 'phone', 'invite-online'],
      use: { viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: [
    {
      // The real server, seeded into a throwaway data folder (see scripts/start-server.cjs).
      command: 'node scripts/start-server.cjs',
      url: `${API_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        PORT: String(API_PORT),
        E2E_DATA_DIR: DATA_DIR,
        E2E_CONTROL_PORT: String(CONTROL_PORT),
        JWT_SECRET: E2E_JWT_SECRET,
        SEED_ADMIN_PASSWORD,
        SEED_PLAYER_PASSWORD,
        E2E_EXTRA_ADMINS: Object.values(ADMIN_FOR_PROJECT).filter((u) => u !== 'admin').join(','),
        NODE_ENV: 'test',
        // Passkeys belong to the page's origin: the dev server below, not the API port.
        PUBLIC_URL: BASE_URL.replace(/\/$/, ''),
      },
    },
    {
      // The Angular dev server under /bingo/, proxying /bingo/api and /bingo/socket.io to the server above.
      command: `npx ng serve --port ${WEB_PORT} --proxy-config ../e2e/proxy.conf.mjs --no-hmr`,
      cwd: '../client',
      url: BASE_URL,
      reuseExistingServer: !CI,
      timeout: 240_000,
      env: {
        E2E_API_PORT: String(API_PORT),
        NG_CLI_ANALYTICS: 'false',
      },
    },
  ],
});

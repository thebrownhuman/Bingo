import path from 'node:path';

/**
 * Ports and test-only credentials for the e2e run. The ports stay clear of
 * the ones used by dev servers and the compose stack (3000, 3200, 4200, 4011).
 */
export const API_PORT = Number(process.env.E2E_API_PORT ?? 3100);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 4300);
/** Test-only restart hook of the e2e server (scripts/start-server.cjs), on localhost. */
export const CONTROL_PORT = Number(process.env.E2E_CONTROL_PORT ?? 3101);

/** The Angular dev server, served under /bingo/ like production. */
export const BASE_URL = `http://localhost:${WEB_PORT}/bingo/`;
/** The API server itself; tests call it directly for setup only. */
export const API_URL = `http://localhost:${API_PORT}`;

/** Everything the e2e server writes (player and room files) lives here and is wiped on each start. */
export const DATA_DIR = path.join(__dirname, '..', '.data');
/** Written by global setup: the seed admin's working password and token. */
export const ADMIN_STATE_FILE = path.join(DATA_DIR, 'admin.json');

/** Test-only values: this server only ever runs on localhost with a throwaway data folder. */
export const SEED_ADMIN_USERNAME = 'admin';
/** One admin account per Playwright project: the server allows one live session per account. */
export const ADMIN_FOR_PROJECT: Record<string, string> = { desktop: 'admin', phone: 'admin-phone' };
export const SEED_ADMIN_PASSWORD = 'e2e-seed-admin-pass';
/** Used if the server forces the seed admin to change its password on first sign-in. */
export const ADMIN_NEW_PASSWORD = 'e2e-admin-pass-changed';
export const SEED_PLAYER_PASSWORD = 'e2e-seed-player-pass';
export const E2E_JWT_SECRET = 'e2e-only-jwt-secret-0123456789-abcdefghijklmnop';

/** Passwords for the players each test creates. */
export const PLAYER_TEMP_PASSWORD = 'e2e-temp-player-pass';
export const PLAYER_PASSWORD = 'e2e-player-pass-final';

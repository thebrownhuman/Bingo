import bcrypt from 'bcryptjs';
import { randomBytes, randomUUID } from 'crypto';
import { userStore } from './userStore';
import { Role, User } from '../types';
import { newPasswordError } from '../auth/passwordRules';

/**
 * Run with `npm run seed`. Creates the starter accounts below; re-running
 * leaves existing usernames untouched.
 *
 * Passwords come from SEED_ADMIN_PASSWORD (the admin account) and
 * SEED_PLAYER_PASSWORD (every player account). Any that is unset gets a
 * random password, printed once below. There are no built-in defaults.
 *
 * Refuses to run with NODE_ENV=production unless `--force` is passed, so a
 * stray seed can't add known accounts to a live deploy.
 *
 * Every seeded account must change its password at first sign-in: a
 * generated one has been printed to a console, and an env one is shared
 * (SEED_PLAYER_PASSWORD is the same for every player).
 */
const ACCOUNTS: Array<{ username: string; displayName: string; role: Role }> = [
  { username: 'admin', displayName: 'Shivansh', role: 'super_admin' },
  { username: 'player1', displayName: 'Player One', role: 'player' },
  { username: 'player2', displayName: 'Player Two', role: 'player' },
  { username: 'player3', displayName: 'Player Three', role: 'player' },
  { username: 'player4', displayName: 'Player Four', role: 'player' },
];

export interface SeedEnv {
  NODE_ENV?: string;
  SEED_ADMIN_PASSWORD?: string;
  SEED_PLAYER_PASSWORD?: string;
}

export interface SeedStore {
  byUsername(username: string): User | undefined;
  upsert(user: User): Promise<unknown>;
}

/** 18 random bytes → 24 URL-safe characters. */
function randomPassword(): string {
  return randomBytes(18).toString('base64url');
}

function passwordFor(role: Role, env: SeedEnv): { password: string; generated: boolean } {
  const fromEnv = role === 'player' ? env.SEED_PLAYER_PASSWORD : env.SEED_ADMIN_PASSWORD;
  if (fromEnv) return { password: fromEnv, generated: false };
  return { password: randomPassword(), generated: true };
}

export async function runSeed(
  argv: readonly string[],
  env: SeedEnv,
  store: SeedStore = userStore,
  log: (line: string) => void = console.log
): Promise<void> {
  if (env.NODE_ENV === 'production' && !argv.includes('--force')) {
    throw new Error('Refusing to seed with NODE_ENV=production. Pass --force if you really mean it.');
  }
  for (const name of ['SEED_ADMIN_PASSWORD', 'SEED_PLAYER_PASSWORD'] as const) {
    const value = env[name];
    const problem = value ? newPasswordError(value) : null;
    if (problem) throw new Error(`${name}: ${problem}`);
  }
  for (const account of ACCOUNTS) {
    if (store.byUsername(account.username)) {
      log(`Skipping existing user: ${account.username}`);
      continue;
    }
    const { password, generated } = passwordFor(account.role, env);
    const user: User = {
      id: randomUUID(),
      username: account.username,
      // Sync is fine in a one-off CLI script.
      passwordHash: bcrypt.hashSync(password, 10),
      displayName: account.displayName,
      role: account.role,
      tokenVersion: 0,
      mustChangePassword: true,
      games: [],
    };
    await store.upsert(user);
    log(
      generated
        ? `Created user: ${account.username} (${account.role}), generated password: ${password}  <- shown once, save it now`
        : `Created user: ${account.username} (${account.role}), password from env`
    );
  }
}

if (require.main === module) {
  runSeed(process.argv.slice(2), process.env).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

#!/usr/bin/env node
/**
 * Runs Lighthouse CI against the docker compose stack on http://localhost:4011
 * (config: lighthouserc.json at the repo root). Used by
 * .github/workflows/lighthouse.yml and for local runs; see the README.
 *
 * 1. Refuses to go on unless the stack answers and holds no accounts yet, so
 *    it never adds accounts to a real deploy.
 * 2. Seeds the starter accounts inside the server container with random,
 *    throwaway passwords, then takes player1 through the forced password
 *    change with the same API calls the app makes.
 * 3. Runs `lhci autorun`, passing player1's credentials to sign-in.cjs in
 *    LHCI_USERNAME / LHCI_PASSWORD. Extra arguments go to `lhci autorun`.
 *
 * docker compose needs JWT_SECRET (from the environment or a .env file) and
 * honours COMPOSE_PROJECT_NAME, like any other compose command.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORIGIN = 'http://localhost:4011';
const USERNAME = 'player1';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const lhciCli = createRequire(import.meta.url).resolve('@lhci/cli/src/cli.js');

function fail(message) {
  console.error(`Lighthouse CI: ${message}`);
  process.exit(1);
}

function secret() {
  const value = randomBytes(18).toString('base64url');
  // Keep the throwaway passwords out of the Actions log.
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::add-mask::${value}`);
  return value;
}

function compose(args, env = {}) {
  const result = spawnSync('docker', ['compose', ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  if (result.error) fail(`could not run docker compose: ${result.error.message}`);
  if (result.status !== 0) fail(`docker compose ${args.join(' ')} failed:\n${result.stderr || result.stdout}`);
  return result.stdout;
}

async function api(route, body, token) {
  const res = await fetch(`${ORIGIN}/bingo/api${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) fail(`POST ${route} answered ${res.status}: ${json?.error?.message ?? 'no message'}`);
  return json;
}

// 1. A running, empty stack.
const health = await fetch(`${ORIGIN}/bingo/api/health`).catch((err) => fail(`${ORIGIN} is not answering (${err.message}). Start the stack first: docker compose up -d --build`));
if (!health.ok) fail(`${ORIGIN}/bingo/api/health answered ${health.status}`);

const existing = compose(['exec', '-T', 'server', 'ls', '-A', '/app/data/players']).trim();
if (existing) {
  fail(
    'this stack already has accounts, and Lighthouse CI only seeds a throwaway one.\n' +
      'Run it against a fresh stack, e.g. docker compose -p bingo-lhci down -v, then up -d --build with the same -p.'
  );
}

// 2. Seed with throwaway passwords (passed by name, so they never appear in a
//    command line), then do player1's forced password change.
const seedPassword = secret();
const password = secret();
compose(['exec', '-T', '-e', 'SEED_ADMIN_PASSWORD', '-e', 'SEED_PLAYER_PASSWORD', 'server', 'node', 'dist/server/src/db/seed.js', '--force'], {
  SEED_ADMIN_PASSWORD: secret(),
  SEED_PLAYER_PASSWORD: seedPassword,
});

const login = await api('/auth/login', { username: USERNAME, password: seedPassword });
if (login?.user?.mustChangePassword !== true) fail(`expected the seeded ${USERNAME} to need a password change`);
const changed = await api('/auth/change-password', { currentPassword: seedPassword, newPassword: password }, login.token);
if (!changed?.ok || changed?.user?.mustChangePassword !== false) fail(`the password change for ${USERNAME} did not clear the flag`);
console.log(`Lighthouse CI: seeded ${USERNAME} and completed its forced password change.`);

// 3. Lighthouse CI. Old HTML/JSON reports go first so only this run's are left
//    (collect itself clears the raw results).
const resultsDir = path.join(repoRoot, '.lighthouseci');
rmSync(path.join(resultsDir, 'reports'), { recursive: true, force: true });
const lhci = spawnSync(process.execPath, [lhciCli, 'autorun', ...process.argv.slice(2)], {
  cwd: repoRoot,
  env: { ...process.env, LHCI_USERNAME: USERNAME, LHCI_PASSWORD: password },
  stdio: 'inherit',
});

// 4. A lobby run that ended on another page (say the session was refused and
//    the app went back to /login) would be grouped under that page's URL, so
//    no lobby assertion would ever see it. Fail instead of passing quietly.
const strays = (existsSync(resultsDir) ? readdirSync(resultsDir) : [])
  .filter((name) => /^lhr-.*\.json$/.test(name))
  .map((name) => JSON.parse(readFileSync(path.join(resultsDir, name), 'utf8')))
  .filter((lhr) => new URL(lhr.requestedUrl).pathname !== new URL(lhr.finalDisplayedUrl).pathname);
for (const lhr of strays) console.error(`Lighthouse CI: ${lhr.requestedUrl} ended on ${lhr.finalDisplayedUrl}`);
if (strays.length) fail('some runs did not stay on the page they audit, so their assertions did not run.');

process.exit(lhci.status ?? 1);

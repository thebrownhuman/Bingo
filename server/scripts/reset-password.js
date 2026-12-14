#!/usr/bin/env node
'use strict';
/**
 * Offline account tool behind scripts/reset-password.sh. It runs inside a
 * one-off `docker run` container of the live server's image, mounted on its
 * data volume, with no network, a read-only root and no capabilities (see
 * scripts/reset-password-remote.sh). The server must be stopped
 * for `reset`: it loads every account once at start and would later write its
 * own, stale copy back over this one.
 *
 *   node reset-password.js list
 *   node reset-password.js check <username>
 *   node reset-password.js reset <username> [--dry-run]
 *
 * `reset` reads the new password from stdin: one line, a single trailing
 * newline is dropped. It checks the password with the app's own rule, hashes it
 * with the app's own bcrypt and rounds (from the compiled app in BINGO_APP_DIR,
 * default /app), then writes passwordHash, mustChangePassword = false and
 * tokenVersion + 1 (signs out every session) with an atomic rename.
 * `--dry-run` does all of that except the write.
 *
 * Nothing here ever prints the password or a hash.
 *
 * Env: BINGO_PLAYERS_DIR (default /app/data/players, the server's own setting),
 *      BINGO_APP_DIR (default /app).
 * Exit: 0 done, 1 refused (unknown account, bad password, write failed), 2 usage.
 */
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

/** Same rule as server/src/db/username.ts: usernames double as file names. */
const USERNAME_PATTERN = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{2,31}$/;
/** More than any password the app accepts (72 bytes) plus a newline. */
const MAX_STDIN_BYTES = 4096;

/** A refusal with a message meant for the person running the tool. */
class Refusal extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'Refusal';
    this.exitCode = exitCode;
  }
}

/** Every readable account file in `dir`: [{ file, user }]. Unreadable files are reported and skipped. */
function loadAccounts(dir, warn = () => undefined) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    throw new Refusal(`Cannot read the players directory ${dir}: ${err.code || err.message}`);
  }
  const accounts = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    let user;
    try {
      user = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      warn(`skipping unreadable player file ${name}`);
      continue;
    }
    if (!user || typeof user !== 'object' || typeof user.username !== 'string') {
      warn(`skipping player file without a username: ${name}`);
      continue;
    }
    accounts.push({ file, user });
  }
  return accounts;
}

/** Usernames, roles and display names only, sorted by username. */
function listAccounts(dir, warn) {
  return loadAccounts(dir, warn)
    .map(({ user }) => ({
      username: user.username,
      role: typeof user.role === 'string' ? user.role : '?',
      displayName: typeof user.displayName === 'string' ? user.displayName : '',
    }))
    .sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
}

/** The one account whose username matches, ignoring case. Refuses when there is none (or, oddly, two). */
function findAccount(dir, username, warn) {
  if (typeof username !== 'string' || !USERNAME_PATTERN.test(username)) {
    throw new Refusal(`"${username}" is not a valid username.`);
  }
  const wanted = username.toLowerCase();
  const matches = loadAccounts(dir, warn).filter(({ user }) => user.username.toLowerCase() === wanted);
  if (matches.length === 0) throw new Refusal(`No account named "${username}". Run with --list to see them.`);
  if (matches.length > 1) {
    throw new Refusal(`More than one file holds "${username}": ${matches.map((m) => path.basename(m.file)).join(', ')}. Fix that by hand first.`);
  }
  return matches[0];
}

/** stdin text -> the password: drops one trailing newline (\n or \r\n), refuses anything else multi-line. */
function passwordFromInput(text) {
  const password = text.replace(/\r?\n$/, '');
  if (password === '') throw new Refusal('No password on stdin.');
  if (/[\r\n]/.test(password)) throw new Refusal('The password must be a single line.');
  return password;
}

/**
 * Writes `data` to `file` so a reader sees either the old file or the new
 * one, never half of each: temp file in the same directory, fsync, rename.
 * The temp name ends in .tmp, which the server never loads, and the new
 * file keeps the old one's permission bits.
 */
function writeFileAtomic(file, data) {
  const mode = fs.statSync(file).mode & 0o777;
  const tmp = `${file}.${process.pid}.reset.tmp`;
  let fd;
  let created = false;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    created = true;
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.chmodSync(tmp, mode); // the umask may have narrowed it
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== undefined) fs.closeSync(fd);
    if (created) fs.rmSync(tmp, { force: true });
    throw new Refusal(`Could not write ${path.basename(file)}: ${err.code || err.message}. Nothing was changed.`);
  }
  // Make the rename itself durable. Linux only; elsewhere a directory can't be opened this way.
  try {
    const dirFd = fs.openSync(path.dirname(file), 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Best effort.
  }
}

/**
 * Sets a new password on one account.
 *   validate(password) -> error message or null (the app's newPasswordError)
 *   hash(password)     -> Promise<bcrypt hash> (the app's bcrypt and rounds)
 * Returns { username, file, tokenVersion, written }.
 */
async function resetPassword({ playersDir, username, password, validate, hash, dryRun = false, warn }) {
  const { file, user } = findAccount(playersDir, username, warn);
  const problem = validate(password);
  if (problem) throw new Refusal(problem);
  const passwordHash = await hash(password);
  if (typeof passwordHash !== 'string' || !passwordHash.startsWith('$2')) {
    throw new Refusal('Hashing failed. Nothing was changed.');
  }
  const tokenVersion = (Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0) + 1;
  const updated = { ...user, passwordHash, mustChangePassword: false, tokenVersion };
  if (!dryRun) writeFileAtomic(file, JSON.stringify(updated, null, 2));
  return { username: user.username, file, tokenVersion, written: !dryRun };
}

/**
 * Where the compiled auth code is in appDir: dist/server/src/auth since the
 * build also compiles ../shared, dist/auth in images built before that (a
 * rolled-back version).
 */
function appAuthDir(appDir) {
  const current = './dist/server/src/auth';
  return fs.existsSync(path.join(appDir, current, 'passwordRules.js')) ? current : './dist/auth';
}

/** The app's own password rule and hashing, from its compiled code in appDir. */
function appPasswordTools(appDir) {
  const appRequire = createRequire(path.join(path.resolve(appDir), 'package.json'));
  const authDir = appAuthDir(path.resolve(appDir));
  let rules;
  let hasher;
  let bcrypt;
  try {
    rules = appRequire(`${authDir}/passwordRules.js`);
    hasher = appRequire(`${authDir}/passwordHasher.js`);
    bcrypt = appRequire('bcryptjs');
  } catch (err) {
    throw new Refusal(`Cannot load the app's password code from ${appDir}: ${err.message}`);
  }
  if (typeof rules.newPasswordError !== 'function' || !Number.isInteger(hasher.BCRYPT_ROUNDS)) {
    throw new Refusal(`The app in ${appDir} has no newPasswordError / BCRYPT_ROUNDS; is it up to date?`);
  }
  return {
    validate: rules.newPasswordError,
    hash: (password) => bcrypt.hash(password, hasher.BCRYPT_ROUNDS),
  };
}

function readStdin(stdin) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    stdin.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_STDIN_BYTES) {
        stdin.destroy();
        reject(new Refusal('Too much input on stdin for a password.'));
        return;
      }
      chunks.push(chunk);
    });
    stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stdin.on('error', reject);
  });
}

const USAGE = 'usage: reset-password.js list | check <username> | reset <username> [--dry-run]';

/** The command line. Returns the exit code; writes only to `out` and `err`. */
async function main(argv, io = {}) {
  const env = io.env || process.env;
  const out = io.out || ((line) => process.stdout.write(`${line}\n`));
  const err = io.err || ((line) => process.stderr.write(`${line}\n`));
  const stdin = io.stdin || process.stdin;
  const playersDir = env.BINGO_PLAYERS_DIR || '/app/data/players';
  const appDir = env.BINGO_APP_DIR || '/app';
  const warn = (line) => err(`warning: ${line}`);
  const flags = argv.filter((a) => a.startsWith('--'));
  const [command, username, ...extra] = argv.filter((a) => !a.startsWith('--'));
  const dryRun = flags.includes('--dry-run');

  try {
    const unknown = flags.filter((f) => f !== '--dry-run');
    if (unknown.length > 0 || extra.length > 0 || (dryRun && command !== 'reset')) throw new Refusal(USAGE, 2);
    if (command === 'list' && username === undefined) {
      const rows = listAccounts(playersDir, warn);
      const width = Math.max(8, ...rows.map((r) => r.username.length));
      const roleWidth = Math.max(4, ...rows.map((r) => r.role.length));
      out(`${'username'.padEnd(width)}  ${'role'.padEnd(roleWidth)}  display name`);
      for (const r of rows) out(`${r.username.padEnd(width)}  ${r.role.padEnd(roleWidth)}  ${r.displayName}`);
      return 0;
    }
    if (command === 'check' && username !== undefined) {
      out(findAccount(playersDir, username, warn).user.username);
      return 0;
    }
    if (command === 'reset' && username !== undefined) {
      // Find the account before waiting on stdin, so a typo fails at once.
      findAccount(playersDir, username, warn);
      const password = passwordFromInput(await readStdin(stdin));
      const tools = io.tools || appPasswordTools(appDir);
      const result = await resetPassword({ playersDir, username, password, ...tools, dryRun, warn });
      out(result.written ? `updated ${result.username}` : `dry run: ${result.username} checked, password accepted; nothing written`);
      return 0;
    }
    throw new Refusal(USAGE, 2);
  } catch (e) {
    if (e instanceof Refusal) {
      err(e.message);
      return e.exitCode;
    }
    err(`error: ${e && e.message ? e.message : e}`);
    return 1;
  }
}

module.exports = { Refusal, loadAccounts, listAccounts, findAccount, passwordFromInput, writeFileAtomic, resetPassword, appPasswordTools, main };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

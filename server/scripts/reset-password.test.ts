import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { createRequire } from 'module';
import ts from 'typescript';
import { BCRYPT_ROUNDS } from '../src/auth/passwordHasher';
import { PASSWORD_TOO_LONG_MESSAGE, PASSWORD_TOO_SHORT_MESSAGE, newPasswordError } from '../src/auth/passwordRules';

// The tool is plain CommonJS (it runs in the production image, which has no
// TypeScript), so load it with Node's own require.
const tool = createRequire(__filename)('./reset-password.js');
const SCRIPT = path.join(__dirname, 'reset-password.js');

/** The app's own rule and hashing, as the CLI gets them from /app/dist. */
const tools = { validate: newPasswordError, hash: (pw: string) => bcrypt.hash(pw, BCRYPT_ROUNDS) };

const OLD_HASH = bcrypt.hashSync('old-password-123', 4);
const NEW_PASSWORD = 'correct horse battery';

let dir: string;

function player(username: string, extra: Record<string, unknown> = {}) {
  return {
    id: `id-${username}`,
    username,
    passwordHash: OLD_HASH,
    displayName: `${username} the player`,
    role: 'player',
    tokenVersion: 3,
    mustChangePassword: true,
    games: [{ id: 'g1', won: true }],
    gamesPlayed: 7,
    gamesWon: 2,
    ...extra,
  };
}

function writePlayer(user: ReturnType<typeof player>, file = `${user.username.toLowerCase()}.json`): string {
  const full = path.join(dir, file);
  fs.writeFileSync(full, JSON.stringify(user, null, 2));
  return full;
}

const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-reset-'));
  writePlayer(player('admin', { role: 'super_admin', displayName: 'Admin' }));
  writePlayer(player('Alka', { displayName: 'Alka M' }));
  writePlayer(player('shuvam', { tokenVersion: undefined, mustChangePassword: undefined }));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('finding accounts', () => {
  it('matches the username ignoring case and returns the stored spelling', () => {
    expect(tool.findAccount(dir, 'ALKA').user.username).toBe('Alka');
    expect(tool.findAccount(dir, 'alka').file).toBe(path.join(dir, 'alka.json'));
  });

  it('refuses an unknown username', () => {
    expect(() => tool.findAccount(dir, 'nobody')).toThrow(/No account named "nobody"/);
  });

  it('refuses names that are not valid usernames, so nothing odd reaches the file system', () => {
    for (const bad of ['../admin', 'a', 'x/y', '.hidden', '', 'admin;rm']) {
      expect(() => tool.findAccount(dir, bad)).toThrow(/not a valid username/);
    }
  });

  it('refuses when two files claim the same username', () => {
    writePlayer(player('alka'), 'alka-copy.json');
    expect(() => tool.findAccount(dir, 'alka')).toThrow(/More than one file/);
  });

  it('skips unreadable files with a warning instead of failing', () => {
    fs.writeFileSync(path.join(dir, 'broken.json'), '{not json');
    const warn = vi.fn();
    expect(tool.findAccount(dir, 'admin', warn).user.username).toBe('admin');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('broken.json'));
  });

  it('lists usernames, roles and display names, never hashes', () => {
    const rows = tool.listAccounts(dir);
    expect(rows).toEqual([
      { username: 'admin', role: 'super_admin', displayName: 'Admin' },
      { username: 'Alka', role: 'player', displayName: 'Alka M' },
      { username: 'shuvam', role: 'player', displayName: 'shuvam the player' },
    ]);
    expect(JSON.stringify(rows)).not.toContain('$2');
  });
});

describe('resetPassword', () => {
  it('updates only the matching account: new hash, no forced change, tokenVersion + 1', async () => {
    const before = read('alka.json');
    const result = await tool.resetPassword({ playersDir: dir, username: 'ALKA', password: NEW_PASSWORD, ...tools });

    expect(result).toMatchObject({ username: 'Alka', tokenVersion: 4, written: true });
    const after = read('alka.json');
    expect(await bcrypt.compare(NEW_PASSWORD, after.passwordHash)).toBe(true);
    expect(await bcrypt.compare('old-password-123', after.passwordHash)).toBe(false);
    expect(after.passwordHash).toMatch(new RegExp(`^\\$2[ab]\\$${BCRYPT_ROUNDS}\\$`));
    expect(after.mustChangePassword).toBe(false);
    expect(after.tokenVersion).toBe(4);
    // Everything else is kept as it was.
    const { passwordHash: _a, mustChangePassword: _b, tokenVersion: _c, ...restBefore } = before;
    const { passwordHash: _d, mustChangePassword: _e, tokenVersion: _f, ...restAfter } = after;
    expect(restAfter).toEqual(restBefore);
  });

  it('starts tokenVersion at 1 for an old file without one', async () => {
    await tool.resetPassword({ playersDir: dir, username: 'shuvam', password: NEW_PASSWORD, ...tools });
    expect(read('shuvam.json')).toMatchObject({ tokenVersion: 1, mustChangePassword: false });
  });

  it('leaves every other file byte for byte as it was', async () => {
    const others = ['admin.json', 'shuvam.json'];
    const snapshot = others.map((f) => fs.readFileSync(path.join(dir, f)));
    await tool.resetPassword({ playersDir: dir, username: 'alka', password: NEW_PASSWORD, ...tools });
    others.forEach((f, i) => expect(fs.readFileSync(path.join(dir, f)).equals(snapshot[i])).toBe(true));
    expect(fs.readdirSync(dir).sort()).toEqual(['admin.json', 'alka.json', 'shuvam.json']);
  });

  it('refuses an unknown user and writes nothing', async () => {
    const snapshot = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
    await expect(tool.resetPassword({ playersDir: dir, username: 'nobody', password: NEW_PASSWORD, ...tools })).rejects.toThrow(/No account named/);
    expect(fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))).toEqual(snapshot);
  });

  it.each([
    ['9 characters', 'a'.repeat(9), PASSWORD_TOO_SHORT_MESSAGE],
    ['73 bytes', 'a'.repeat(73), PASSWORD_TOO_LONG_MESSAGE],
    ['37 two-byte characters (74 bytes)', 'é'.repeat(37), PASSWORD_TOO_LONG_MESSAGE],
  ])('applies the app length rule: refuses %s with its message', async (_label, password, message) => {
    const before = fs.readFileSync(path.join(dir, 'alka.json'), 'utf8');
    await expect(tool.resetPassword({ playersDir: dir, username: 'alka', password, ...tools })).rejects.toThrow(message);
    expect(fs.readFileSync(path.join(dir, 'alka.json'), 'utf8')).toBe(before);
  });

  it.each([
    ['exactly 10 characters', 'a'.repeat(10)],
    ['exactly 72 bytes', 'a'.repeat(72)],
  ])('accepts %s', async (_label, password) => {
    await tool.resetPassword({ playersDir: dir, username: 'alka', password, ...tools });
    expect(await bcrypt.compare(password, read('alka.json').passwordHash)).toBe(true);
  });

  it('dry run checks everything but writes nothing', async () => {
    const before = fs.readFileSync(path.join(dir, 'alka.json'), 'utf8');
    const result = await tool.resetPassword({ playersDir: dir, username: 'alka', password: NEW_PASSWORD, ...tools, dryRun: true });
    expect(result).toMatchObject({ written: false, tokenVersion: 4 });
    expect(fs.readFileSync(path.join(dir, 'alka.json'), 'utf8')).toBe(before);
  });
});

describe('atomic write', () => {
  it('writes the whole new file under a temp name, then renames it over the old one', async () => {
    const target = path.join(dir, 'alka.json');
    const before = fs.readFileSync(target, 'utf8');
    const realRename = fs.renameSync;
    const seen: { from: string; to: string; targetAtRename: string; tmpAtRename: string }[] = [];
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      seen.push({ from: String(from), to: String(to), targetAtRename: fs.readFileSync(to, 'utf8'), tmpAtRename: fs.readFileSync(from, 'utf8') });
      return realRename(from, to);
    });

    await tool.resetPassword({ playersDir: dir, username: 'alka', password: NEW_PASSWORD, ...tools });

    expect(seen).toHaveLength(1);
    expect(seen[0].to).toBe(target);
    expect(path.dirname(seen[0].from)).toBe(dir); // same directory, so the rename is atomic
    expect(seen[0].from).toMatch(/\.tmp$/); // a name the server never loads
    expect(seen[0].targetAtRename).toBe(before); // the old file was untouched until the rename
    expect(JSON.parse(seen[0].tmpAtRename).tokenVersion).toBe(4); // the temp file was complete
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps the old file and leaves no temp file when the write fails', async () => {
    const target = path.join(dir, 'alka.json');
    const before = fs.readFileSync(target, 'utf8');
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('disk on fire'), { code: 'EIO' });
    });
    await expect(tool.resetPassword({ playersDir: dir, username: 'alka', password: NEW_PASSWORD, ...tools })).rejects.toThrow(
      /Could not write alka\.json: EIO\. Nothing was changed\./,
    );
    expect(fs.readFileSync(target, 'utf8')).toBe(before);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('never deletes a temp file it did not create', () => {
    const target = path.join(dir, 'alka.json');
    const foreign = `${target}.${process.pid}.reset.tmp`;
    fs.writeFileSync(foreign, 'someone else');
    expect(() => tool.writeFileAtomic(target, '{}')).toThrow(/EEXIST/);
    expect(fs.readFileSync(foreign, 'utf8')).toBe('someone else');
  });

  it.skipIf(process.platform === 'win32')('keeps the file permission bits', async () => {
    const target = path.join(dir, 'alka.json');
    fs.chmodSync(target, 0o640);
    await tool.resetPassword({ playersDir: dir, username: 'alka', password: NEW_PASSWORD, ...tools });
    expect(fs.statSync(target).mode & 0o777).toBe(0o640);
  });
});

describe('password input', () => {
  it('drops one trailing newline (LF or CRLF) and nothing else', () => {
    expect(tool.passwordFromInput('  spaced pass  \n')).toBe('  spaced pass  ');
    expect(tool.passwordFromInput('abcdefghij\r\n')).toBe('abcdefghij');
    expect(tool.passwordFromInput('abcdefghij')).toBe('abcdefghij');
  });

  it('refuses empty or multi-line input', () => {
    expect(() => tool.passwordFromInput('\n')).toThrow(/No password/);
    expect(() => tool.passwordFromInput('')).toThrow(/No password/);
    expect(() => tool.passwordFromInput('line one\nline two\n')).toThrow(/single line/);
  });
});

describe('command line (main)', () => {
  function run(argv: string[], stdinText = '') {
    const out: string[] = [];
    const err: string[] = [];
    const stdin = Readable.from([Buffer.from(stdinText)]);
    const readSpy = vi.fn();
    stdin.on('data', readSpy);
    return tool
      .main(argv, { env: { BINGO_PLAYERS_DIR: dir }, out: (l: string) => out.push(l), err: (l: string) => err.push(l), stdin, tools })
      .then((code: number) => ({ code, out, err, stdinRead: readSpy.mock.calls.length > 0 }));
  }

  it('list prints a table without hashes', async () => {
    const { code, out } = await run(['list']);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^username\s+role\s+display name$/);
    expect(out.slice(1).map((l: string) => l.split(/\s{2,}/))).toEqual([
      ['admin', 'super_admin', 'Admin'],
      ['Alka', 'player', 'Alka M'],
      ['shuvam', 'player', 'shuvam the player'],
    ]);
    expect(out.join('\n')).not.toContain('$2');
  });

  it('check prints the stored spelling, or refuses with exit 1', async () => {
    expect(await run(['check', 'alka'])).toMatchObject({ code: 0, out: ['Alka'] });
    expect(await run(['check', 'nobody'])).toMatchObject({ code: 1, out: [], err: [expect.stringMatching(/No account named "nobody"/)] });
  });

  it('reset reads the password from stdin, writes, and never prints it or the hash', async () => {
    const { code, out, err } = await run(['reset', 'alka'], `${NEW_PASSWORD}\n`);
    expect(code).toBe(0);
    expect(out).toEqual(['updated Alka']);
    const printed = [...out, ...err].join('\n');
    expect(printed).not.toContain(NEW_PASSWORD);
    expect(printed).not.toContain('$2');
    expect(await bcrypt.compare(NEW_PASSWORD, read('alka.json').passwordHash)).toBe(true);
  });

  it('reset --dry-run writes nothing', async () => {
    const before = fs.readFileSync(path.join(dir, 'alka.json'), 'utf8');
    const { code, out } = await run(['reset', 'alka', '--dry-run'], `${NEW_PASSWORD}\n`);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^dry run: Alka checked/);
    expect(fs.readFileSync(path.join(dir, 'alka.json'), 'utf8')).toBe(before);
  });

  it('reset of an unknown user fails before reading stdin', async () => {
    const result = await run(['reset', 'nobody'], `${NEW_PASSWORD}\n`);
    expect(result).toMatchObject({ code: 1, stdinRead: false });
  });

  it('reset with a short password exits 1 with the app message', async () => {
    const { code, err } = await run(['reset', 'alka'], 'short\n');
    expect(code).toBe(1);
    expect(err).toEqual([PASSWORD_TOO_SHORT_MESSAGE]);
  });

  it.each([[[]], [['reset']], [['list', 'x']], [['check', 'a', 'b']], [['list', '--dry-run']], [['reset', 'alka', '--force']], [['delete', 'alka']]])(
    'usage error (exit 2) for %j',
    async (argv) => {
      const { code, err } = await run(argv as string[]);
      expect(code).toBe(2);
      expect(err[0]).toMatch(/^usage:/);
    },
  );
});

describe('as a process, with the compiled app code', () => {
  // A stand-in for /app: the auth code compiled from the real sources where
  // the build puts it (dist/server/src/auth, since the build also compiles
  // ../shared), and the server's node_modules (bcryptjs), so
  // appPasswordTools loads exactly what the production image has.
  let appDir: string;
  const apps: string[] = [];

  function makeApp(authDir: string): string {
    const app = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-reset-app-'));
    apps.push(app);
    const authOut = path.join(app, authDir);
    fs.mkdirSync(authOut, { recursive: true });
    for (const name of ['passwordRules', 'passwordHasher']) {
      const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'auth', `${name}.ts`), 'utf8');
      const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
      fs.writeFileSync(path.join(authOut, `${name}.js`), js);
    }
    fs.writeFileSync(path.join(app, 'package.json'), '{"name":"app","private":true}');
    fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(app, 'node_modules'), 'junction');
    return app;
  }

  beforeAll(() => {
    appDir = makeApp(path.join('dist', 'server', 'src', 'auth'));
  });

  afterAll(() => {
    for (const app of apps) {
      fs.unlinkSync(path.join(app, 'node_modules'));
      fs.rmSync(app, { recursive: true, force: true });
    }
  });

  const node = (args: string[], input: string) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      input,
      encoding: 'utf8',
      env: { ...process.env, BINGO_PLAYERS_DIR: dir, BINGO_APP_DIR: appDir },
    });

  it('resets with the password piped on stdin', async () => {
    const result = node(['reset', 'Alka'], `${NEW_PASSWORD}\n`);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('updated Alka');
    expect(result.stdout + result.stderr).not.toContain(NEW_PASSWORD);
    const after = read('alka.json');
    expect(await bcrypt.compare(NEW_PASSWORD, after.passwordHash)).toBe(true);
    expect(after).toMatchObject({ tokenVersion: 4, mustChangePassword: false });
  });

  it('refuses a short password with the app wording and exit 1', () => {
    const result = node(['reset', 'alka'], 'too short\n');
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(PASSWORD_TOO_SHORT_MESSAGE);
  });

  it('still works against an image built before shared/ (dist/auth), e.g. after a rollback', () => {
    const oldApp = makeApp(path.join('dist', 'auth'));
    const result = spawnSync(process.execPath, [SCRIPT, 'reset', 'alka'], {
      input: 'too short\n',
      encoding: 'utf8',
      env: { ...process.env, BINGO_PLAYERS_DIR: dir, BINGO_APP_DIR: oldApp },
    });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(PASSWORD_TOO_SHORT_MESSAGE);
  });

  it('says clearly when the app code is missing', () => {
    const result = spawnSync(process.execPath, [SCRIPT, 'reset', 'alka'], {
      input: `${NEW_PASSWORD}\n`,
      encoding: 'utf8',
      env: { ...process.env, BINGO_PLAYERS_DIR: dir, BINGO_APP_DIR: dir },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Cannot load the app's password code/);
  });
});

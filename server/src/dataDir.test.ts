import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { DATA_DIR, serverRoot } from './dataDir';

// The build compiles ../shared too, so it lands in dist/server/src/… instead
// of dist/…: a path counted up from a compiled file's folder would miss the
// data volume (/app/data). The data folder is found from package.json instead.

let tmp: string | null = null;

afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = null;
});

describe('serverRoot', () => {
  it('is the server folder when running from src/', () => {
    expect(serverRoot()).toBe(path.resolve(__dirname, '..'));
  });

  it('is the app folder when running from the build (dist/server/src/…)', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-root-'));
    const app = path.join(tmp, 'app');
    const compiled = path.join(app, 'dist', 'server', 'src', 'db');
    fs.mkdirSync(compiled, { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), '{}');
    expect(serverRoot(compiled)).toBe(app);
  });

  it('says so when there is no package.json above', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-root-'));
    expect(() => serverRoot(path.parse(tmp!).root)).toThrow(/package\.json/);
  });
});

describe('DATA_DIR', () => {
  it('is data/ in the server folder', () => {
    expect(DATA_DIR).toBe(path.resolve(__dirname, '..', 'data'));
  });
});

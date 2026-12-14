import fs from 'fs';
import path from 'path';

/**
 * The server folder: the nearest folder at or above `from` that holds a
 * package.json (server/ in a checkout, /app in the image). Found by walking
 * up, so it is the same from src/ (ts-node, vitest) and from the build, which
 * sits deeper (dist/server/src/…) because it also compiles ../shared.
 */
export function serverRoot(from: string = __dirname): string {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    if (path.dirname(dir) === dir) throw new Error(`No package.json at or above ${from}`);
  }
}

/**
 * Where players, live rooms, avatars, push subscriptions and the daily file
 * are kept unless their own env variable says otherwise. In the image this
 * is /app/data, the `bingo-data` volume.
 */
export const DATA_DIR = path.join(serverRoot(), 'data');

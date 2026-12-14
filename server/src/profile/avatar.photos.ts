import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../dataDir';
import { randomBytes } from 'crypto';
import { PHOTO_TOKEN, SAFE_USER_ID } from './avatar';

/**
 * Uploaded avatar photos live in the data volume next to the player files
 * (data/avatars, or BINGO_AVATARS_DIR), never in the image. Each upload gets
 * a fresh random token that names the file and is part of its URL, so a new
 * photo shows at once everywhere and old URLs simply stop working.
 *
 * The client crops to a square, resizes to 256x256 and encodes WebP (JPEG
 * where it can't), aiming for about 100 KB. The server trusts none of that:
 * it checks the bytes themselves and caps the size.
 */
export const MAX_PHOTO_BYTES = 200 * 1024;

/** Per account: this many uploads in PHOTO_UPLOAD_WINDOW_MS, then 429 until the oldest ages out. */
export const PHOTO_UPLOADS_PER_WINDOW = 10;
export const PHOTO_UPLOAD_WINDOW_MS = 60 * 60 * 1000;

export type PhotoType = 'image/webp' | 'image/jpeg' | 'image/png';

const EXTENSION: Record<PhotoType, string> = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

function avatarsDir(): string {
  return process.env.BINGO_AVATARS_DIR || path.join(DATA_DIR, 'avatars');
}

/** The image type the bytes really are (by their magic numbers), whatever name or header came with them. */
export function sniffPhotoType(bytes: Buffer): PhotoType | null {
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= png.length && png.every((b, i) => bytes[i] === b)) return 'image/png';
  return null;
}

/** The file for this account's photo token, or null when either part could reach outside the folder. */
function fileFor(userId: string, token: string, type: PhotoType): string | null {
  if (!SAFE_USER_ID.test(userId) || !PHOTO_TOKEN.test(token)) return null;
  const dir = path.resolve(avatarsDir());
  const file = path.resolve(dir, `${userId}.${token}.${EXTENSION[type]}`);
  return path.dirname(file) === dir ? file : null;
}

const uploads = new Map<string, number[]>();

export const avatarPhotos = {
  /** Counts an upload try for this account; false once it is over the limit. */
  allowUpload(userId: string, now = Date.now()): boolean {
    const recent = (uploads.get(userId) ?? []).filter((at) => now - at < PHOTO_UPLOAD_WINDOW_MS);
    if (recent.length >= PHOTO_UPLOADS_PER_WINDOW) {
      uploads.set(userId, recent);
      return false;
    }
    recent.push(now);
    uploads.set(userId, recent);
    return true;
  },

  /** Writes a checked photo under a new token and resolves to the token. */
  async save(userId: string, bytes: Buffer, type: PhotoType): Promise<string> {
    const token = randomBytes(16).toString('hex');
    const file = fileFor(userId, token, type);
    if (!file) throw new Error('Invalid avatar owner id.');
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, bytes);
    await fs.promises.rename(tmp, file);
    return token;
  },

  /** The stored photo and its type, or null when there is no such file. */
  async read(userId: string, token: string): Promise<{ bytes: Buffer; type: PhotoType } | null> {
    for (const type of Object.keys(EXTENSION) as PhotoType[]) {
      const file = fileFor(userId, token, type);
      if (!file) return null;
      try {
        const bytes = await fs.promises.readFile(file);
        // Checked again on the way out: only a real image is ever served.
        return sniffPhotoType(bytes) === type ? { bytes, type } : null;
      } catch {
        // Not this type; try the next.
      }
    }
    return null;
  },

  /** Deletes a photo file in the background; a missing file is fine. */
  remove(userId: string, token: string): void {
    for (const type of Object.keys(EXTENSION) as PhotoType[]) {
      const file = fileFor(userId, token, type);
      if (file) void fs.promises.rm(file, { force: true }).catch(() => undefined);
    }
  },

  /** For tests. */
  resetLimits(): void {
    uploads.clear();
  },
};

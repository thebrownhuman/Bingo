import { AvatarChoice, PublicAvatar } from '../types';

/**
 * Avatars: an emoji on a background colour from a curated palette, or an
 * uploaded photo (see avatar.photos.ts). Both lists are closed sets, so a
 * name or colour can never carry markup or an arbitrary string to other
 * players; the client keeps the same lists (client/src/app/core/avatars.ts).
 */
export const AVATAR_EMOJIS: readonly string[] = [
  '🦊', '🐼', '🐯', '🦁', '🐸', '🐵', '🐨', '🐙',
  '🦄', '🐧', '🦉', '🐳', '🦖', '🐝', '🦋', '🐢',
  '🐶', '🐱', '🐰', '🐻', '🦔', '🦦', '🐬', '🦩',
  '🌵', '🌻', '🍄', '🍉', '🍩', '🍕', '🌮', '🧁',
  '⚡', '🔥', '🌈', '⭐', '🌙', '☄️', '🪐', '🎲',
  '🎯', '🎸', '🎨', '🚀', '👑', '💎', '🎈', '🍀',
];

/** Background colour keys; the client maps each to its swatch. */
export const AVATAR_COLORS: readonly string[] = [
  'coral', 'tangerine', 'sunflower', 'lime', 'mint', 'teal',
  'sky', 'indigo', 'grape', 'rose', 'slate', 'sand',
];

export function isAvatarEmoji(value: unknown): value is string {
  return typeof value === 'string' && AVATAR_EMOJIS.includes(value);
}

export function isAvatarColor(value: unknown): value is string {
  return typeof value === 'string' && AVATAR_COLORS.includes(value);
}

/** The emoji avatar in a request body, or null when either part is missing or not on the lists. */
export function parseAvatarChoice(body: unknown): { emoji: string; color: string } | null {
  if (!body || typeof body !== 'object') return null;
  const { emoji, color } = body as { emoji?: unknown; color?: unknown };
  return isAvatarEmoji(emoji) && isAvatarColor(color) ? { emoji, color } : null;
}

/** Photo tokens are 32 hex characters (see avatar.photos.ts); user ids are UUIDs or simple ids. */
export const PHOTO_TOKEN = /^[a-f0-9]{32}$/;
export const SAFE_USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The URL a photo is served at. No file extension: nginx serves `.webp`/`.jpg` paths as static files. */
export function photoUrl(userId: string, token: string): string {
  return `/api/avatars/${encodeURIComponent(userId)}/${token}`;
}

export function publicAvatar(userId: string, choice: AvatarChoice | undefined | null): PublicAvatar | null {
  if (!choice || !isAvatarEmoji(choice.emoji) || !isAvatarColor(choice.color)) {
    // A photo with no valid emoji behind it still shows, on the default look.
    if (choice?.photo && PHOTO_TOKEN.test(choice.photo)) return { emoji: '', color: '', photoUrl: photoUrl(userId, choice.photo) };
    return null;
  }
  const photo = choice.photo && PHOTO_TOKEN.test(choice.photo) ? photoUrl(userId, choice.photo) : null;
  return { emoji: choice.emoji, color: choice.color, photoUrl: photo };
}

/**
 * Guests pick an emoji for their session only: kept in memory by guest id,
 * never written anywhere, and forgotten oldest first past the cap.
 */
const MAX_GUEST_AVATARS = 5_000;
const guestAvatars = new Map<string, { emoji: string; color: string }>();

export const guestAvatarStore = {
  set(guestId: string, choice: { emoji: string; color: string }): void {
    guestAvatars.delete(guestId);
    guestAvatars.set(guestId, choice);
    while (guestAvatars.size > MAX_GUEST_AVATARS) guestAvatars.delete(guestAvatars.keys().next().value as string);
  },
  get(guestId: string): PublicAvatar | null {
    const choice = guestAvatars.get(guestId);
    return choice ? { ...choice, photoUrl: null } : null;
  },
  clear(): void {
    guestAvatars.clear();
  },
};

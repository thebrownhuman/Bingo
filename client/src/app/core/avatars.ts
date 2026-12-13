import { serverUrl } from './server.config';

/** A player's avatar as the server sends it: emoji on a palette colour, and/or a photo. Null means the default initials disc. */
export interface PublicAvatar {
  emoji: string;
  color: string;
  /** Relative to the API origin (`/api/avatars/<id>/<token>`), or null. */
  photoUrl: string | null;
}

/** The same closed lists as the server (server/src/profile/avatar.ts). */
export const AVATAR_EMOJIS: readonly string[] = [
  '🦊', '🐼', '🐯', '🦁', '🐸', '🐵', '🐨', '🐙',
  '🦄', '🐧', '🦉', '🐳', '🦖', '🐝', '🦋', '🐢',
  '🐶', '🐱', '🐰', '🐻', '🦔', '🦦', '🐬', '🦩',
  '🌵', '🌻', '🍄', '🍉', '🍩', '🍕', '🌮', '🧁',
  '⚡', '🔥', '🌈', '⭐', '🌙', '☄️', '🪐', '🎲',
  '🎯', '🎸', '🎨', '🚀', '👑', '💎', '🎈', '🍀',
];

/** Palette key -> swatch. Soft, light tones so every emoji reads on them, in both themes. */
export const AVATAR_COLORS: Readonly<Record<string, string>> = {
  coral: '#F6A08C',
  tangerine: '#F7B267',
  sunflower: '#F5D06A',
  lime: '#C3DE7C',
  mint: '#9CDCC0',
  teal: '#7CC6C2',
  sky: '#94C6EE',
  indigo: '#A9AEEA',
  grape: '#C7A3E2',
  rose: '#F2A9C8',
  slate: '#B3BCC6',
  sand: '#E8D5B0',
};

export const AVATAR_COLOR_KEYS = Object.keys(AVATAR_COLORS);

export function avatarSwatch(color: string | null | undefined): string | null {
  return color && Object.prototype.hasOwnProperty.call(AVATAR_COLORS, color) ? AVATAR_COLORS[color] : null;
}

/** The full URL of an avatar photo, or null. Only same-origin API paths are ever used. */
export function avatarPhotoSrc(avatar: PublicAvatar | null | undefined): string | null {
  const url = avatar?.photoUrl;
  return url && /^\/api\/avatars\/[A-Za-z0-9_%-]+\/[a-f0-9]{32}$/.test(url) ? `${serverUrl()}${url}` : null;
}

/** A random emoji avatar, e.g. a guest's starting pick. */
export function randomAvatar(rand: () => number = Math.random): { emoji: string; color: string } {
  const emoji = AVATAR_EMOJIS[Math.floor(rand() * AVATAR_EMOJIS.length) % AVATAR_EMOJIS.length];
  const color = AVATAR_COLOR_KEYS[Math.floor(rand() * AVATAR_COLOR_KEYS.length) % AVATAR_COLOR_KEYS.length];
  return { emoji, color };
}

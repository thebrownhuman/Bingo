import { randomBytes, randomInt } from 'crypto';

/**
 * Pairing codes and resume tokens for TV screens, in memory only. A server
 * restart forgets them both: a TV that was showing a room asks to be paired
 * again.
 *
 * A pairing code is what the TV shows (as text and in its QR): 8 characters
 * from an alphabet without look-alikes, about 2^39 possibilities. It lives a
 * few minutes, names one waiting TV socket and works once. Guessing is also
 * held back by the per-host rate limit on `tv:pair`.
 *
 * A resume token is handed to a TV once paired, so a dropped connection or a
 * reload finds its room again. It names the room by code and creation time,
 * so a new room that reuses the code is never shown.
 */
export const TV_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const TV_CODE_LENGTH = 8;
export const TV_CODE_TTL_MS = 5 * 60_000;
/** Codes waiting at once, across every TV: a cap on what anonymous sockets can make the server hold. */
export const MAX_PENDING_CODES = 5_000;
/** Codes waiting at once from one IP, so one client can't fill {@link MAX_PENDING_CODES} for everyone. */
export const MAX_CODES_PER_IP = 10;

export interface TvRoomRef {
  roomCode: string;
  createdAt: number;
}

interface PendingCode {
  socketId: string;
  ip: string;
  expiresAt: number;
}

export function normalizeTvCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.replace(/[\s-]/g, '').toUpperCase();
  if (code.length !== TV_CODE_LENGTH) return null;
  for (const ch of code) if (!TV_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

export class TvPairings {
  private readonly codes = new Map<string, PendingCode>();
  /** socket id → its waiting code, so each TV holds at most one. */
  private readonly codeOfSocket = new Map<string, string>();
  /** IP → codes it has waiting. */
  private readonly codesOfIp = new Map<string, number>();
  private readonly resumes = new Map<string, TvRoomRef>();

  constructor(
    private readonly ttlMs = TV_CODE_TTL_MS,
    private readonly now: () => number = Date.now,
    private readonly maxPerIp = MAX_CODES_PER_IP,
  ) {}

  /**
   * A fresh code for this TV socket (its previous one, if any, stops working).
   * Null when too many are waiting, in all or from this IP.
   */
  issue(socketId: string, ip = ''): { code: string; expiresAt: number } | null {
    this.dropSocket(socketId);
    this.sweep();
    if (this.codes.size >= MAX_PENDING_CODES) return null;
    if ((this.codesOfIp.get(ip) ?? 0) >= this.maxPerIp) return null;
    let code = '';
    do {
      code = '';
      for (let i = 0; i < TV_CODE_LENGTH; i++) code += TV_CODE_ALPHABET[randomInt(TV_CODE_ALPHABET.length)];
    } while (this.codes.has(code));
    const expiresAt = this.now() + this.ttlMs;
    this.codes.set(code, { socketId, ip, expiresAt });
    this.codeOfSocket.set(socketId, code);
    this.codesOfIp.set(ip, (this.codesOfIp.get(ip) ?? 0) + 1);
    return { code, expiresAt };
  }

  /** The TV socket a code names, once: the code is gone afterwards. Null if unknown or expired. */
  consume(raw: unknown): string | null {
    const code = normalizeTvCode(raw);
    if (!code) return null;
    const pending = this.codes.get(code);
    if (!pending) return null;
    this.remove(code, pending);
    return pending.expiresAt > this.now() ? pending.socketId : null;
  }

  /** The TV socket went away, or was paired: its waiting code stops working. */
  dropSocket(socketId: string): void {
    const code = this.codeOfSocket.get(socketId);
    const pending = code === undefined ? undefined : this.codes.get(code);
    if (code === undefined || !pending) return;
    this.remove(code, pending);
  }

  pendingCount(ip?: string): number {
    return ip === undefined ? this.codes.size : (this.codesOfIp.get(ip) ?? 0);
  }

  /** A token that brings a TV back to this room after a dropped connection. */
  issueResume(room: TvRoomRef): string {
    const token = randomBytes(24).toString('base64url');
    this.resumes.set(token, { roomCode: room.roomCode, createdAt: room.createdAt });
    return token;
  }

  resume(raw: unknown): TvRoomRef | null {
    if (typeof raw !== 'string' || raw.length > 64) return null;
    return this.resumes.get(raw) ?? null;
  }

  forgetResume(raw: unknown): void {
    if (typeof raw === 'string') this.resumes.delete(raw);
  }

  /** Unpaired or closed: no TV may come back to this room on an old token. */
  forgetRoom(roomCode: string): void {
    for (const [token, room] of this.resumes) if (room.roomCode === roomCode) this.resumes.delete(token);
  }

  private sweep(): void {
    const at = this.now();
    for (const [code, pending] of this.codes) {
      if (pending.expiresAt <= at) this.remove(code, pending);
    }
  }

  private remove(code: string, pending: PendingCode): void {
    this.codes.delete(code);
    this.codeOfSocket.delete(pending.socketId);
    const left = (this.codesOfIp.get(pending.ip) ?? 1) - 1;
    if (left > 0) this.codesOfIp.set(pending.ip, left);
    else this.codesOfIp.delete(pending.ip);
  }
}

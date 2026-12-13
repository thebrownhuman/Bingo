import { Injectable, OnDestroy, signal } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { isReactionId } from '../../core/reactions';
import { SOCKET_IO_PATH } from '../../core/server.config';
import { TV_NAMESPACE, TvEndReason, TvReaction, TvState } from '../../core/tv';

const RESUME_KEY = 'bingo-tv-resume';
/** How long a reaction floats on screen. */
const REACTION_MS = 3_200;
/** Most reactions on screen at once; older ones go first. */
const MAX_REACTIONS = 24;
/** Ask for a new code this long before the old one runs out. */
const CODE_REFRESH_EARLY_MS = 5_000;
/** Wait before reconnecting after the server ended the pairing. */
const RECONNECT_AFTER_END_MS = 400;

function readResume(): string | null {
  try {
    return localStorage.getItem(RESUME_KEY);
  } catch {
    return null;
  }
}

function writeResume(token: string | null): void {
  try {
    if (token) localStorage.setItem(RESUME_KEY, token);
    else localStorage.removeItem(RESUME_KEY);
  } catch {
    /* storage off: a reload will need pairing again */
  }
}

/**
 * The TV page's own connection, to the read-only `/tv` namespace: no
 * account, no game events. Shows a pairing code until the host pairs, then
 * follows that room. Provided by the TV page, so it ends with it.
 */
@Injectable()
export class TvSocketService implements OnDestroy {
  /** The pairing code on screen, while not paired. */
  readonly code = signal<string | null>(null);
  /** The room followed, once paired. */
  readonly state = signal<TvState | null>(null);
  /** Why the last pairing ended, shown over the next code; cleared on pairing. */
  readonly ended = signal<TvEndReason | null>(null);
  readonly connected = signal(false);
  /** Server clock minus ours, from the last message that carried the server time. */
  readonly clockOffset = signal(0);
  /** Reactions floating up right now. */
  readonly reactions = signal<TvReaction[]>([]);
  /** Too many TVs waiting on the server: try again shortly. */
  readonly busy = signal(false);

  private socket: Socket | null = null;
  private codeTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reactionSeq = 0;
  private destroyed = false;

  connect(): void {
    if (this.socket || this.destroyed) return;
    const socket = io(`${window.location.origin}${TV_NAMESPACE}`, {
      path: SOCKET_IO_PATH,
      auth: (cb) => {
        const resume = readResume();
        cb(resume ? { resume } : {});
      },
    });
    this.socket = socket;
    socket.on('connect', () => this.connected.set(true));
    socket.on('disconnect', (reason) => {
      this.connected.set(false);
      // The server ended the pairing (unpaired or room closed): start over with a new code.
      if (reason === 'io server disconnect') this.restartSoon();
    });
    // Refused before connecting (too many TV screens from this network): the
    // client won't retry by itself after a middleware error, so try again later.
    socket.on('connect_error', () => {
      if (socket.active) return;
      this.busy.set(true);
      if (this.destroyed || this.reconnectTimer) return;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.destroyed) socket.connect();
      }, 30_000);
    });
    socket.on('tv:code', (event: { code?: unknown; expiresAt?: unknown; serverNow?: unknown }) => {
      if (typeof event?.code !== 'string') return;
      this.busy.set(false);
      this.state.set(null);
      this.code.set(event.code);
      if (typeof event.serverNow === 'number') this.clockOffset.set(event.serverNow - Date.now());
      if (typeof event.expiresAt === 'number' && typeof event.serverNow === 'number') {
        this.scheduleNewCode(event.expiresAt - event.serverNow - CODE_REFRESH_EARLY_MS);
      }
    });
    socket.on('tv:busy', () => {
      this.busy.set(true);
      this.scheduleNewCode(30_000);
    });
    socket.on('tv:paired', (event: { resume?: unknown }) => {
      if (typeof event?.resume === 'string') writeResume(event.resume);
      this.clearCodeTimer();
      this.code.set(null);
      this.ended.set(null);
    });
    socket.on('tv:state', (state: TvState) => {
      if (!state || typeof state.roomCode !== 'string') return;
      if (typeof state.serverNow === 'number') this.clockOffset.set(state.serverNow - Date.now());
      this.state.set(state);
    });
    socket.on('tv:reaction', (event: { userId?: unknown; displayName?: unknown; emoji?: unknown }) => {
      if (typeof event?.userId !== 'string' || typeof event.displayName !== 'string' || !isReactionId(event.emoji)) return;
      const reaction: TvReaction = { id: ++this.reactionSeq, userId: event.userId, displayName: event.displayName, emoji: event.emoji };
      this.reactions.update((list) => [...list, reaction].slice(-MAX_REACTIONS));
      setTimeout(() => this.reactions.update((list) => list.filter((r) => r.id !== reaction.id)), REACTION_MS);
    });
    socket.on('tv:ended', (event: { reason?: unknown }) => {
      const reason = event?.reason;
      if (reason !== 'unpaired' && reason !== 'closed' && reason !== 'expired') return;
      writeResume(null);
      this.state.set(null);
      this.ended.set(reason);
    });
  }

  /** "Show a new code" on the TV, or the old one ran out. */
  newCode(): void {
    this.socket?.emit('tv:newCode', {}, (ack?: { ok?: boolean }) => {
      // Refused (asked too often): try again in a little while.
      if (!ack?.ok && !this.state()) this.scheduleNewCode(15_000);
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.clearCodeTimer();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.socket?.disconnect();
    this.socket = null;
  }

  private restartSoon(): void {
    if (this.destroyed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.socket?.connect();
    }, RECONNECT_AFTER_END_MS);
  }

  private scheduleNewCode(inMs: number): void {
    this.clearCodeTimer();
    this.codeTimer = setTimeout(() => {
      this.codeTimer = null;
      if (!this.state()) this.newCode();
    }, Math.max(1_000, inMs));
  }

  private clearCodeTimer(): void {
    if (this.codeTimer) clearTimeout(this.codeTimer);
    this.codeTimer = null;
  }
}

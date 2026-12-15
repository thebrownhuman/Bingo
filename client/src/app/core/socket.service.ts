import { Injectable, signal } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { AuthService } from './auth.service';
import type { GameTransport } from './game-transport';
import { SOCKET_IO_PATH } from './server.config';
import { BotLevel, PublicPartyState, SocketAck } from './models';
import {
  ACK_TIMEOUT_MS,
  NOT_CONNECTED_MESSAGE,
  ackFromError,
  backoffDelayMs,
  clockOffsetMs,
  getOrCreateDeviceId,
  isAuthConnectError,
  isPasswordChangeConnectError,
  RemovalReason,
  safeLocalStorage,
  shouldAcceptState,
  toRemovalReason,
} from './socket-utils';

/** How often to tell the server we're still here. Server marks a player away after 6s of silence (HEARTBEAT_TIMEOUT_MS), so this still leaves room for a couple of missed beats before that happens. */
const HEARTBEAT_INTERVAL_MS = 2_000;

export interface PartyRemoval {
  roomCode: string | null;
  /** Null for older servers' `party:closed` / `party:kicked` without a known reason. */
  reason: RemovalReason | null;
  /** The room's host when we were removed, from the last state we saw; null if unknown. */
  hostName: string | null;
}

/** A short message from the server about our room (`party:notice`), e.g. we were renamed or the idle bots left. */
export interface PartyNotice {
  roomCode: string;
  message: string;
}

/** The host ended the game in progress (`game:ended`): the room is back in setup. */
export interface GameEnded {
  roomCode: string;
  byUserId: string;
}

@Injectable({ providedIn: 'root' })
export class SocketService implements GameTransport {
  private socket: Socket | null = null;
  private connectedToken: string | null = null;
  readonly deviceId = getOrCreateDeviceId(safeLocalStorage());
  readonly state = signal<PublicPartyState | null>(null);
  readonly connected = signal(false);
  /** True while a socket exists but has lost (or not yet regained) its connection after an error — drives the global "Reconnecting…" banner. */
  readonly reconnecting = signal(false);
  /** The server refused our token (expired / invalid / revoked). The app shell signs out and goes to login. */
  readonly authRejected = signal(false);
  /** The server refuses this account until it changes its password (socket or REST). The app shell sends it to the change screen. */
  readonly passwordChangeRequired = signal(false);
  /** Server clock minus local clock, from the last state push carrying `serverNow`; null with an older server. */
  readonly clockOffset = signal<number | null>(null);
  /** Another active session exists for this account — needs a user decision. */
  readonly sessionConflict = signal(false);
  /** This session got kicked because the account logged in elsewhere. */
  readonly sessionKicked = signal(false);
  /** This account was removed from a party (kicked, timed out, restarted without us, party closed). */
  readonly removed = signal<PartyRemoval | null>(null);
  /** Last `game:ended` for the room on screen; the room page announces it, then acknowledges. */
  readonly gameEnded = signal<GameEnded | null>(null);
  /** The latest `party:notice` for the room on screen, until acknowledged. */
  readonly notice = signal<PartyNotice | null>(null);
  /** Set when the server tells us this account is still a live participant in a party that hasn't finished — lets the app jump straight back into that room instead of the lobby. */
  readonly resumeRoomCode = signal<string | null>(null);
  /**
   * The party this account is a live participant in right now (not quit,
   * game not finished), or null. Unlike `resumeRoomCode` this is never
   * "acknowledged" away — the lobby uses it to offer a way back in.
   */
  readonly liveRoomCode = signal<string | null>(null);
  /** Badges the game that just ended earned you (`profile:badges`), until acknowledged. */
  readonly badgesEarned = signal<BadgesEarned | null>(null);
  /** The latest `invite:received` payload, unchecked; the app shell hands it to the lazy invite pop-up. */
  readonly invite = signal<unknown>(null);
  /** The latest `gamenight:changed` payload, unchecked; the lobby's game night card narrows it (`toGameNightEvent`). */
  readonly gameNightEvent = signal<unknown>(null);

  /** The room whose state we want (joined, created or resumed). See `shouldAcceptState`. */
  private activeRoomCode: string | null = null;
  /** The room we last left or were removed from — its late pushes are dropped. */
  private departedRoomCode: string | null = null;
  /** Successful connects on the current socket; 1 = first connect, more = reconnects. */
  private connectCount = 0;
  private retryAttempt = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;

  private heartbeatTimer?: ReturnType<typeof setInterval>;
  // Pings on both edges: coming back says "I'm here", going hidden lets the
  // server send push alerts (opt-in) while nobody is looking at the page.
  private handleVisibilityChange = () => this.sendHeartbeat();
  private handleFocus = () => this.sendHeartbeat();

  constructor(private auth: AuthService) {}

  /**
   * Re-authenticates with the socket server whenever the logged-in user
   * changes. Without this, a socket that connected as user A stays
   * authenticated as A even after logging out and back in as user B in the
   * same tab — every subsequent action would silently act on A's account.
   */
  connect(): void {
    if (this.socket && this.connectedToken === this.auth.token) return;
    this.disconnect();
    this.connectedToken = this.auth.token;
    this.connectCount = 0;
    this.retryAttempt = 0;
    const socket = io(window.location.origin, {
      path: SOCKET_IO_PATH,
      auth: { token: this.auth.token, deviceId: this.deviceId },
      transports: ['websocket'],
    });
    this.socket = socket;
    this.listen(socket);
    this.startHeartbeat();
  }

  /** Wires every server event for this socket (kept apart from `connect` so tests can drive it with a fake socket). */
  private listen(socket: Socket): void {
    socket.on('connect', () => {
      this.connectCount++;
      this.retryAttempt = 0;
      this.clearRetry();
      this.connected.set(true);
      this.reconnecting.set(false);
    });
    socket.on('disconnect', (reason) => {
      this.connected.set(false);
      // A client-side disconnect is deliberate (logout); anything else is a drop socket.io will retry.
      this.reconnecting.set(reason !== 'io client disconnect');
    });
    socket.on('connect_error', (err) => this.handleConnectError(socket, err));
    socket.on('state', (state: PublicPartyState) => {
      if (!shouldAcceptState(state.roomCode, this.activeRoomCode, this.departedRoomCode)) return;
      this.clockOffset.set(clockOffsetMs(state.serverNow, Date.now()));
      this.state.set(state);
      const me = state.players.find((p) => p.userId === this.auth.user?.userId);
      this.liveRoomCode.set(me && !me.quit && state.status !== 'finished' ? state.roomCode : null);
    });
    socket.on('session:conflict', () => this.sessionConflict.set(true));
    socket.on('session:ready', () => {
      // The other session is gone: drop the prompt and resume — a presence
      // ping makes the server re-join us to our live party and push state.
      this.sessionConflict.set(false);
      this.sendHeartbeat();
      // Back after a dropped connection (or a server restart): make sure the
      // room on screen still has us, rather than showing a frozen board.
      if (this.connectCount > 1) void this.rejoinActiveRoom();
    });
    socket.on('session:kicked', () => this.sessionKicked.set(true));
    // Password changed/reset elsewhere or account deleted: this token is dead.
    socket.on('session:revoked', () => this.rejectAuth());
    // `party:removed` is the current contract; `party:closed` / `party:kicked`
    // are what older servers send. All three end up as one removal notice.
    socket.on('party:removed', (payload?: { roomCode?: string; reason?: string }) =>
      this.markRemoved(payload?.roomCode ?? null, toRemovalReason(payload?.reason)),
    );
    // `by` is the host's name when they closed it ("Close party"); null when the room closed by itself.
    socket.on('party:closed', (payload?: { roomCode?: string; by?: string | null }) =>
      this.markRemoved(payload?.roomCode ?? null, payload?.by ? 'hostClosed' : 'closed', payload?.by),
    );
    socket.on('party:kicked', (payload?: { roomCode?: string }) => this.markRemoved(payload?.roomCode ?? null, 'kicked'));
    socket.on('game:ended', (payload?: { roomCode?: string; byUserId?: string }) => {
      if (typeof payload?.roomCode !== 'string' || typeof payload.byUserId !== 'string') return;
      if (!shouldAcceptState(payload.roomCode, this.activeRoomCode, this.departedRoomCode)) return;
      this.gameEnded.set({ roomCode: payload.roomCode.toUpperCase(), byUserId: payload.byUserId });
    });
    socket.on('party:notice', (payload?: { roomCode?: string; message?: string }) => {
      if (typeof payload?.roomCode !== 'string' || typeof payload.message !== 'string') return;
      if (!shouldAcceptState(payload.roomCode, this.activeRoomCode, this.departedRoomCode)) return;
      this.notice.set({ roomCode: payload.roomCode.toUpperCase(), message: payload.message });
    });
    socket.on('invite:received', (payload: unknown) => this.invite.set(payload ?? null));
    socket.on('gamenight:changed', (payload: unknown) => this.gameNightEvent.set(payload ?? null));
    socket.on('profile:badges', (payload: unknown) => {
      const earned = toBadgesEarned(payload);
      if (earned) this.badgesEarned.set(earned);
    });
    socket.on('party:resume', (payload: { roomCode: string }) => {
      this.liveRoomCode.set(payload.roomCode);
      // Auto-navigate rule: only the resume that follows the *first* connect
      // of this socket (fresh login / page load) pulls the user into the
      // room. Resumes after a reconnect just refresh `liveRoomCode`, so a
      // user who chose to step back to the lobby stays there (the lobby
      // offers "Return"), and a user already in the room stays put.
      if (this.connectCount <= 1) {
        if (!this.activeRoomCode) this.setActiveRoom(payload.roomCode);
        this.resumeRoomCode.set(payload.roomCode);
      }
    });
  }

  private handleConnectError(socket: Socket, err: unknown): void {
    if (socket !== this.socket) return;
    this.connected.set(false);
    if (isPasswordChangeConnectError(err)) {
      this.passwordChangeRequired.set(true);
      this.disconnect();
      return;
    }
    if (isAuthConnectError(err) || !this.auth.token) {
      this.authRejected.set(true);
      this.disconnect();
      return;
    }
    this.reconnecting.set(true);
    // socket.io retries transport failures itself (`socket.active`); a
    // rejection from server middleware is not retried, so back off manually.
    if (socket.active) return;
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      if (socket === this.socket && !socket.connected) socket.connect();
    }, backoffDelayMs(this.retryAttempt++));
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private markRemoved(roomCode: string | null, reason: RemovalReason | null, by?: string | null): void {
    const code = roomCode ?? this.activeRoomCode ?? this.state()?.roomCode ?? null;
    // Read the host before the room's state is dropped, so the notice can say who ended it.
    const state = this.state();
    const sameRoom = !!state && !!code && state.roomCode.toUpperCase() === code.toUpperCase();
    const hostName = sameRoom ? (state!.players.find((p) => p.userId === state!.adminUserId)?.displayName ?? null) : null;
    // One event can arrive twice (`party:removed` with `party:kicked` or
    // `party:closed`): keep the first, richer notice.
    const current = this.removed();
    if (current && reason && current.reason === reason && (!roomCode || current.roomCode === code)) return;
    this.leaveRoomLocally(code);
    this.removed.set({ roomCode: code, reason, hostName: by || hostName || current?.hostName || null });
  }

  /**
   * Asks the server whether we still have a seat in the room we were in. If
   * so it puts this socket back in the room and pushes its state; if not
   * (closed while we were offline, expired across a server restart, removed
   * while we were away), the room is dropped with a 'gone' notice, which
   * sends the app to the lobby. A room the host closed answers `closed: true`
   * and the host's name (`by`): that gets the same notice as players who saw
   * it close. A failed ack (old server, timeout) changes
   * nothing: presence pings keep trying to bring the room back.
   */
  private async rejoinActiveRoom(): Promise<void> {
    const code = this.activeRoomCode;
    if (!code) return;
    const ack = await this.emitWithAck('party:rejoin', { roomCode: code });
    if (!ack.ok || ack['present'] !== false) return;
    if (this.activeRoomCode !== code) return; // moved on while we were asking
    const by = ack['by'];
    this.markRemoved(code, ack['closed'] === true ? 'hostClosed' : 'gone', typeof by === 'string' ? by : null);
  }

  /** The room screen calls this on entry so only that room's state is accepted from now on. */
  enterRoom(roomCode: string): void {
    this.setActiveRoom(roomCode);
  }

  /** Point state filtering at a room; drops any state from a different room. */
  private setActiveRoom(roomCode: string): void {
    const code = roomCode.toUpperCase();
    this.activeRoomCode = code;
    if (this.departedRoomCode === code) this.departedRoomCode = null;
    if (this.state() && this.state()!.roomCode.toUpperCase() !== code) this.state.set(null);
  }

  /** Forget a room client-side and ignore its late pushes (also after the host closes their own party). */
  leaveRoomLocally(roomCode: string | null): void {
    const code = roomCode?.toUpperCase() ?? null;
    if (code && this.activeRoomCode && this.activeRoomCode !== code) {
      // Not the room on screen: just stop treating it as ours.
      this.departedRoomCode = code;
      if (this.liveRoomCode()?.toUpperCase() === code) this.liveRoomCode.set(null);
      return;
    }
    this.departedRoomCode = code ?? this.activeRoomCode;
    this.activeRoomCode = null;
    this.state.set(null);
    this.liveRoomCode.set(null);
    this.resumeRoomCode.set(null);
  }

  /**
   * Presence belongs to the logged-in account, not to the game-room screen:
   * pings go out from every page for as long as this socket exists, so
   * stepping back to the lobby mid-game doesn't get you marked away and
   * quit. Also pings immediately when the tab comes back to the foreground
   * or the window regains focus — the screen was off (or the tab
   * backgrounded) for a while, and the server should see we're back right
   * away instead of waiting for the next tick.
   */
  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('focus', this.handleFocus);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('focus', this.handleFocus);
  }

  /** Call once the resume redirect has been acted on, so it doesn't fire again for the same room. */
  acknowledgeResume(): void {
    this.resumeRoomCode.set(null);
  }

  /** Call after showing the removal notice so it only shows once. */
  acknowledgeRemoved(): void {
    this.removed.set(null);
  }

  /** Call after announcing `game:ended` so it only shows once. */
  acknowledgeGameEnded(): void {
    this.gameEnded.set(null);
  }

  acknowledgeNotice(): void {
    this.notice.set(null);
  }

  acknowledgeBadges(): void {
    this.badgesEarned.set(null);
  }

  /** This tab's live socket id, if connected (lets a password change keep this socket). */
  get socketId(): string | undefined {
    return this.socket?.connected ? this.socket.id : undefined;
  }

  /**
   * Switches to a fresh token for the same account (after a password change)
   * without dropping the live socket: later reconnects send the new token.
   */
  adoptToken(token: string): void {
    if (!this.socket) return;
    this.connectedToken = token;
    this.socket.auth = { token, deviceId: this.deviceId };
  }

  /** The server says our token is no longer valid (socket or REST); the app shell signs out. */
  rejectAuth(): void {
    this.authRejected.set(true);
  }

  acknowledgeAuthRejected(): void {
    this.authRejected.set(false);
  }

  /** The server said "Password change required." (socket or REST); the app shell routes to the change screen. */
  requirePasswordChange(): void {
    this.passwordChangeRequired.set(true);
  }

  acknowledgePasswordChangeRequired(): void {
    this.passwordChangeRequired.set(false);
  }

  /** Kicks the other active session for this account and takes over as the active one. */
  takeOverSession(): void {
    this.socket?.emit('session:force_login');
  }

  disconnect(): void {
    this.stopHeartbeat();
    this.clearRetry();
    const socket = this.socket;
    this.socket = null;
    socket?.disconnect();
    this.connectedToken = null;
    this.activeRoomCode = null;
    this.departedRoomCode = null;
    this.state.set(null);
    this.clockOffset.set(null);
    this.connected.set(false);
    this.reconnecting.set(false);
    // Otherwise these dialogs (rendered globally in app root) keep blocking
    // the screen forever after logout/login, since nothing else clears them.
    this.sessionConflict.set(false);
    this.sessionKicked.set(false);
    this.removed.set(null);
    this.gameEnded.set(null);
    this.resumeRoomCode.set(null);
    this.liveRoomCode.set(null);
    this.invite.set(null);
  }

  /**
   * Never rejects and never hangs: a missing socket, a lost connection or no
   * ack within ACK_TIMEOUT_MS all resolve to `{ ok: false, error }`, so the
   * caller's busy state always clears.
   *
   * Public so features in lazy chunks can send their own events without
   * growing this service, which ships in the initial bundle.
   */
  async emitWithAck<T extends Record<string, unknown>>(event: string, payload: T): Promise<SocketAck> {
    if (!this.socket) return { ok: false, error: NOT_CONNECTED_MESSAGE };
    try {
      const ack = (await this.socket.timeout(ACK_TIMEOUT_MS).emitWithAck(event, payload)) as SocketAck | undefined;
      return ack ?? { ok: false, error: 'Unexpected reply from the server.' };
    } catch (err) {
      return ackFromError(err);
    }
  }

  /** `maxPlayers` is this room's seat cap (2..8); the server clamps it and defaults to 8. */
  async createParty(maxPlayers?: number) {
    const ack = await this.emitWithAck('party:create', { maxPlayers });
    if (ack.ok && typeof ack['roomCode'] === 'string') this.setActiveRoom(ack['roomCode']);
    return ack;
  }

  /** A new room you host with one practice bot in it, left in setup. Nothing is recorded. */
  async startPractice(level: BotLevel) {
    const ack = await this.emitWithAck('party:practice', { level });
    if (ack.ok && typeof ack['roomCode'] === 'string') this.setActiveRoom(ack['roomCode']);
    return ack;
  }

  /** Today's daily challenge: a new room with the day's three bots, left in setup. Ranked on your first one of the day. */
  async startDaily() {
    const ack = await this.emitWithAck('party:daily', {});
    if (ack.ok && typeof ack['roomCode'] === 'string') this.setActiveRoom(ack['roomCode']);
    return ack;
  }

  /** A game night's host opening its room at the start time: a new room with the night's saved settings, Yes and Maybe invited. */
  async openGameNight(id: string) {
    const ack = await this.emitWithAck('gamenight:open', { id });
    if (ack.ok && typeof ack['roomCode'] === 'string') this.setActiveRoom(ack['roomCode']);
    return ack;
  }

  /** Host only, in setup. Remove a bot with `kickPlayer`. */
  addBot(roomCode: string, level: BotLevel) {
    return this.emitWithAck('party:addBot', { roomCode, level });
  }

  async joinParty(roomCode: string) {
    const code = roomCode.toUpperCase();
    const previous = this.activeRoomCode;
    // Set before emitting: the server pushes state for the new room before the ack arrives.
    this.setActiveRoom(code);
    const ack = await this.emitWithAck('party:join', { roomCode: code });
    if (!ack.ok && this.activeRoomCode === code) this.activeRoomCode = previous;
    return ack;
  }

  setBoard(roomCode: string, layout: (number | null)[]) {
    return this.emitWithAck('board:set', { roomCode, layout });
  }

  setReady(roomCode: string) {
    return this.emitWithAck('board:ready', { roomCode });
  }

  setNotReady(roomCode: string) {
    return this.emitWithAck('board:unready', { roomCode });
  }

  startGame(roomCode: string) {
    return this.emitWithAck('game:start', { roomCode });
  }

  /** Host only: stop the auto-start countdown for this setup round. */
  holdAutoStart(roomCode: string) {
    return this.emitWithAck('game:holdAutoStart', { roomCode });
  }

  callNumber(roomCode: string, number: number) {
    return this.emitWithAck('game:call', { roomCode, number });
  }

  restartGame(roomCode: string) {
    return this.emitWithAck('game:restart', { roomCode });
  }

  /** Host only, game in progress: back to setup for everyone, no winner, nothing saved. */
  endGame(roomCode: string) {
    return this.emitWithAck('game:end', { roomCode });
  }

  async quitGame(roomCode: string) {
    const ack = await this.emitWithAck('game:quit', { roomCode });
    if (ack.ok) this.leaveRoomLocally(roomCode);
    return ack;
  }

  /** Leaves a party that hasn't started (or a finished one). Mid-game, use `quitGame`. */
  async leaveParty(roomCode: string) {
    const ack = await this.emitWithAck('party:leave', { roomCode });
    if (ack.ok) this.leaveRoomLocally(roomCode);
    return ack;
  }

  kickPlayer(roomCode: string, targetUserId: string) {
    return this.emitWithAck('party:kick', { roomCode, targetUserId });
  }

  /**
   * The live connection, or null. For lazy room features (reactions) that
   * own their events, so this service (initial bundle) stays small. It is
   * replaced on re-auth; `connected` changes each time it is.
   */
  raw(): Socket | null {
    return this.socket;
  }

  /**
   * No ack needed — this is fire-and-forget presence signalling, not a game
   * action. No room code: the server applies it to this account's live
   * party, whichever screen we're on. Buffered by socket.io until the
   * transport is actually connected, so it's safe to call right after a
   * screen-off/on cycle before the underlying socket has finished
   * reconnecting.
   */
  private sendHeartbeat(): void {
    this.socket?.emit('presence:ping', { hidden: document.visibilityState === 'hidden' });
  }
}

/** One badge in a `profile:badges` event. */
export interface EarnedBadge {
  id: string;
  name: string;
  icon: string;
}

export interface BadgesEarned {
  roomCode: string;
  badges: EarnedBadge[];
}

/** A checked `profile:badges` payload, or null. Names and icons are shown as text only. */
export function toBadgesEarned(payload: unknown): BadgesEarned | null {
  const p = payload as { roomCode?: unknown; badges?: unknown } | null;
  if (!p || typeof p.roomCode !== 'string' || !Array.isArray(p.badges)) return null;
  const badges = p.badges.filter(
    (b): b is EarnedBadge => !!b && typeof b.id === 'string' && typeof b.name === 'string' && typeof b.icon === 'string',
  );
  return badges.length ? { roomCode: p.roomCode.toUpperCase(), badges: badges.slice(0, 20) } : null;
}

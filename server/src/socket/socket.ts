import { onBadgesEarned } from '../profile/game.result';
import { badgeById } from '../profile/badges';
import { wireSeriesWins } from '../profile/series';
import { userStore } from '../db/userStore';
import { Server, Socket } from 'socket.io';
import { authService, TokenPayload } from '../auth/auth.service';
import { PASSWORD_CHANGE_REQUIRED_CODE, PASSWORD_CHANGE_REQUIRED_MESSAGE } from '../auth/auth.middleware';
import { onSessionsRevoked } from '../auth/sessionRevocation';
import { gameEngine, MAX_PLAYERS, missingRoomError, RemovalReason } from '../game/game.engine';
import { PARTY_CLOSED_ERROR } from '../party/host.controls';
import { partyStore } from '../party/party.store';
import { sessionRegistry } from '../session/session.registry';
import { AckFn, safeHandler, whenActiveSession } from '../session/session.guard';
import { BadgesEarnedEvent, PartyState } from '../types';
import { RATE_LIMIT_ERROR, newEventBucket, tryTakeBotAction, tryTakeHostAction, tryTakeJoin } from './rateLimiter';
import { guestTokens, GuestPass } from '../guest/guest.token';
import { deviceKey, GUEST_CREATE_ERROR, GUEST_HOST_ONLY_ERROR, GUEST_OTHER_ROOM_ERROR } from '../guest/guest.identity';
import { BOT_LEVEL_ERROR, GUEST_BOT_ERROR, isBotId, isBotLevel } from '../bot/bot.identity';
import { PushAlerts } from '../push/push.alerts';
import { PushAlert, pushService } from '../push/push.service';
import { startPresenceWatchdog } from './presenceWatchdog';
import { registerReactionHandlers } from './reactions';
import { TvHub, TvHubOptions, registerTvHostHandlers } from '../tv/tv.hub';
import { refreshGodModeGrant, registerGodModeHandlers } from '../godmode/godMode';
import { closeSearchWorkers, setSuggestionReadyListener } from '../godmode/godSuggest';
import { registerHintHandlers } from '../hints/hints';
import { startDaily } from '../daily/daily.service';
import { onGodModeGranted } from '../godmode/godModeGrants';
import { pushStore } from '../push/push.store';
import { gameNightService, silentNotifier } from '../gamenight/gamenight.service';
import { createGameNightRoom } from '../gamenight/gamenight.room';
import { GameNightError } from '../gamenight/gamenight.types';
import { INVITE_RATE_ERROR, INVITE_TTL_MS, InviteLimiter, InviteReceivedEvent, inviteAlert, inviteBlock, pickInviteRecipients } from '../invite/invite.online';

/** How often to scan every party for players whose heartbeat has gone stale. Kept well under the heartbeat timeout so "away" shows up within about a second of actually going stale. */
const PRESENCE_WATCHDOG_INTERVAL_MS = 1_000;

export interface SocketOptions {
  /** TV mode: pairing store and rate limits (tests shorten them). */
  tv?: TvHubOptions;
  /** Defaults to PRESENCE_WATCHDOG_INTERVAL_MS; tests run it faster alongside shortened timeouts. */
  presenceWatchdogIntervalMs?: number;
  /** Where push alerts go; defaults to pushService (a no-op while push is off). Tests pass a spy. */
  pushSend?: (userId: string, alert: PushAlert) => void;
  /** Whether the account has a device to push to; defaults to the push store (false while push is off). Tests pass a stub. */
  pushHasDevice?: (userId: string) => boolean;
  /** Rate limits for "Invite everyone online"; tests pass one with short windows. */
  inviteLimiter?: InviteLimiter;
}

interface AuthedSocket extends Socket {
  user?: TokenPayload;
  /** Stable per-browser id from the handshake; a reconnect from the same browser takes over its own session silently. */
  deviceId?: string;
  /** Set just before the server drops this socket because its token was revoked. */
  revoked?: boolean;
  /** Set when this socket signed in with a guest pass: the one room it may be in. */
  guestPass?: GuestPass;
  /** The page reported itself hidden (tab in the background, screen off) in its last presence ping. */
  pageHidden?: boolean;
}

/** Message and `data.code` on a refused handshake for a guest pass whose room is gone (closed, or a new room reused the code). */
export const GUEST_PASS_ENDED_MESSAGE = 'This guest pass has ended: its room is gone.';
export const GUEST_PASS_ENDED_CODE = 'guest_pass_ended';

/** Whether a guest pass is for this very room: same code and same room instance (createdAt). */
function passFitsParty(pass: GuestPass, party: PartyState | undefined): party is PartyState {
  return !!party && party.roomCode === pass.roomCode && party.createdAt === pass.roomCreatedAt;
}

/** Sent to a socket right before it is dropped because its account's tokens were revoked. */
export const SESSION_REVOKED_EVENT = 'session:revoked';

/** Payload shape of `party:removed`, shared with the client. */
export interface PartyRemovedEvent {
  roomCode: string;
  reason: RemovalReason;
}

/**
 * Payload shape of `party:closed`, sent to everyone in a room as it closes.
 * `by` / `byUserId` name the host who pressed Close party; both are null
 * when the room closed by itself (emptied, abandoned, expired).
 */
export interface PartyClosedEvent {
  roomCode: string;
  by: string | null;
  byUserId: string | null;
}

/** Payload shape of `party:notice`: a line for the people in a room (a name change, bots sent away). */
export interface PartyNoticeEvent {
  roomCode: string;
  message: string;
}

/** Payload shape of `game:ended`: sent to the whole room after the host ends a game in progress (see the contract in types.ts). */
export interface GameEndedEvent {
  roomCode: string;
  byUserId: string;
}

const MAX_DEVICE_ID_LENGTH = 128;

function parseDeviceId(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_DEVICE_ID_LENGTH ? raw : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function roomOf(roomCode: string) {
  return `party:${String(roomCode).toUpperCase()}`;
}

/** Room codes of every party room this socket is currently in. */
function partyRoomsOf(socket: Socket): string[] {
  return [...socket.rooms].filter((room) => room.startsWith('party:')).map((room) => room.slice('party:'.length));
}

function broadcastState(io: Server, party: PartyState) {
  const room = roomOf(party.roomCode);
  for (const [userId] of party.players) {
    const socketsInRoom = io.sockets.adapter.rooms.get(room);
    if (!socketsInRoom) continue;
    for (const socketId of socketsInRoom) {
      const socket = io.sockets.sockets.get(socketId) as AuthedSocket | undefined;
      if (socket?.user?.userId === userId) {
        socket.emit('state', gameEngine.toPublicState(party, userId));
      }
    }
  }
}

/**
 * Lets a client that just (re)connected — fresh login, page reload, whatever
 * — find out it's still a live participant in a party that hasn't finished,
 * so it can jump straight back into that room instead of landing on the
 * lobby. "Live" means still in `players` and not `quit` (kicked-during-setup
 * players are removed from `players` entirely, so they naturally don't
 * qualify).
 */
function notifyIfResumable(socket: AuthedSocket, userId: string): void {
  const activeParty = gameEngine.findLiveParty(userId);
  if (activeParty) {
    socket.emit('party:resume', { roomCode: activeParty.roomCode });
  }
}

function socketsForUserInRoom(io: Server, room: string, userId: string): AuthedSocket[] {
  const socketsInRoom = io.sockets.adapter.rooms.get(room);
  if (!socketsInRoom) return [];
  const matches: AuthedSocket[] = [];
  for (const socketId of socketsInRoom) {
    const socket = io.sockets.sockets.get(socketId) as AuthedSocket | undefined;
    if (socket?.user?.userId === userId) matches.push(socket);
  }
  return matches;
}

/** Tells a removed player's sockets why, and stops them receiving that room's traffic. */
function removeFromRoom(io: Server, roomCode: string, userId: string, reason: RemovalReason): void {
  const room = roomOf(roomCode);
  const event: PartyRemovedEvent = { roomCode: roomCode.toUpperCase(), reason };
  for (const socket of socketsForUserInRoom(io, room, userId)) {
    socket.emit('party:removed', event);
    socket.leave(room);
  }
}

/** Every socket of this account, other than `exceptSocketId`, oldest first. */
function socketsOfUser(io: Server, userId: string, exceptSocketId: string): AuthedSocket[] {
  const matches: AuthedSocket[] = [];
  for (const socket of io.sockets.sockets.values() as Iterable<AuthedSocket>) {
    if (socket.id !== exceptSocketId && socket.user?.userId === userId && socket.connected && !socket.revoked) {
      matches.push(socket);
    }
  }
  return matches;
}

/** Wires every socket event. Returns a function that stops the background presence watchdog. */
export function registerSocketHandlers(io: Server, options: SocketOptions = {}): () => void {
  const stopWatchdog = startPresenceWatchdog(options.presenceWatchdogIntervalMs ?? PRESENCE_WATCHDOG_INTERVAL_MS);
  // TV screens: their own read-only namespace (see tv/tv.hub.ts).
  const tv = new TvHub(io, options.tv);
  // Every change goes out through the engine (publishStateChange), which
  // calls this first and then its observers, the practice bots.
  gameEngine.onStateChange((party) => broadcastState(io, party));

  // Push alerts for players who aren't looking: the account's active socket
  // is gone or its page said it is hidden.
  const pushSend = options.pushSend ?? ((userId: string, alert: PushAlert) => pushService.sendToUser(userId, alert));
  const pushAlerts = new PushAlerts({
    send: (userId, alert) => {
      try {
        pushSend(userId, alert);
      } catch (err) {
        console.error('[push] alert failed:', err);
      }
    },
    isLooking: (userId) => {
      const socket = activeSocketOf(userId);
      return !!socket && !socket.pageHidden;
    },
  });
  const pushHasDevice = options.pushHasDevice ?? ((userId: string) => pushService.enabled && pushStore.list(userId).length > 0);
  const inviteLimiter = options.inviteLimiter ?? new InviteLimiter();
  /** The account's active socket, if it is still connected. */
  const activeSocketOf = (userId: string): AuthedSocket | undefined => {
    const socketId = sessionRegistry.activeSocketId(userId);
    const socket = socketId ? (io.sockets.sockets.get(socketId) as AuthedSocket | undefined) : undefined;
    return socket && socket.connected && !socket.revoked ? socket : undefined;
  };
  const stopPushAlerts = gameEngine.subscribe({
    stateChange: (party) => pushAlerts.onStateChange(party),
    partyClosed: (roomCode) => pushAlerts.forget(roomCode),
  });
  // Game nights: the scheduler tells people through here. A connected player gets
  // `gamenight:changed`; one who isn't looking (no socket, or page hidden) and has
  // a push device also gets the alert. See docs/game-night.md.
  gameNightService.setNotifier({
    event: (userId, event, alert) => {
      const target = activeSocketOf(userId);
      if (target && !target.guestPass) target.emit('gamenight:changed', event);
      if (alert && (!target || target.pageHidden) && pushHasDevice(userId)) {
        try {
          pushSend(userId, alert);
        } catch (err) {
          console.error('[push] game night alert failed:', err);
        }
      }
    },
    roomInvite: (userId, host, roomCode) => {
      const party = partyStore.get(roomCode);
      // Same rule as "invite online": not someone already in a room of their own.
      if (!party || pickInviteRecipients([userId], party, host.userId, partyStore.all()).length === 0) return;
      const target = activeSocketOf(userId);
      if (target && !target.guestPass) {
        const serverNow = Date.now();
        const invite: InviteReceivedEvent = {
          roomCode: party.roomCode,
          fromName: host.name,
          fromAvatar: userStore.avatarOf?.(host.userId) ?? null,
          expiresAt: serverNow + INVITE_TTL_MS,
          serverNow,
        };
        target.emit('invite:received', invite);
      }
      // The invite popup lasts a minute, so someone whose app is closed or hidden gets the push too.
      if ((!target || target.pageHidden) && pushHasDevice(userId)) {
        try {
          pushSend(userId, inviteAlert(host.name, party.roomCode));
        } catch (err) {
          console.error('[push] game night invite alert failed:', err);
        }
      }
    },
  });
  // Only reachable once nobody is left to take over as host, but a player
  // still inside their disconnect grace may be listening.
  // Close party (the host's button) says who closed it, and its removal
  // reason is 'hostClosed' so clients can tell it from a room that emptied.
  gameEngine.onPartyClosed((roomCode, closedBy) => {
    const room = roomOf(roomCode);
    const code = roomCode.toUpperCase();
    const closed: PartyClosedEvent = { roomCode: code, by: closedBy?.displayName ?? null, byUserId: closedBy?.userId ?? null };
    const event: PartyRemovedEvent = { roomCode: code, reason: closedBy ? 'hostClosed' : 'closed' };
    io.to(room).emit('party:closed', closed);
    io.to(room).emit('party:removed', event);
    io.in(room).socketsLeave(room);
  });
  gameEngine.onPlayerRemoved((roomCode, userId, reason) => removeFromRoom(io, roomCode, userId, reason));
  gameEngine.onNotice((roomCode, message, userIds) => {
    const room = roomOf(roomCode);
    const event: PartyNoticeEvent = { roomCode: roomCode.toUpperCase(), message };
    if (userIds === null) {
      io.to(room).emit('party:notice', event);
      return;
    }
    for (const userId of userIds) for (const socket of socketsForUserInRoom(io, room, userId)) socket.emit('party:notice', event);
  });

  // Password changed/reset or account deleted: drop every live socket of that
  // account (except the caller's own, on a self password change). The client
  // hears session:revoked first so it can sign out instead of reconnecting.
  const stopRevocations = onSessionsRevoked((userId, exceptSocketId) => {
    const doomed = socketsOfUser(io, userId, exceptSocketId ?? '');
    for (const socket of doomed) socket.revoked = true;
    for (const socket of doomed) {
      socket.emit(SESSION_REVOKED_EVENT);
      socket.disconnect(true);
    }
  });

  // A game just earned someone badges: tell only their own sockets in that room.
  const stopBadges = onBadgesEarned((userId, roomCode, badgeIds) => {
    const badges = badgeIds.flatMap((id) => {
      const badge = badgeById(id);
      return badge ? [{ id, name: badge.name, icon: badge.icon }] : [];
    });
    const event: BadgesEarnedEvent = { roomCode: roomCode.toUpperCase(), badges };
    for (const own of socketsForUserInRoom(io, roomOf(roomCode), userId)) own.emit('profile:badges', event);
  });

  // Series wins count toward the Series champion badge (see profile/series.ts).
  const stopSeriesWins = wireSeriesWins(gameEngine);

  // An admin granted or revoked God mode: refresh that player's own state in
  // any game they are playing, so the menu shows or goes. Only their sockets.
  const stopGodModeGrants = onGodModeGranted((userId, on) =>
    refreshGodModeGrant(userId, on, (party) => {
      const state = gameEngine.toPublicState(party, userId);
      for (const own of socketsForUserInRoom(io, roomOf(party.roomCode), userId)) own.emit('state', state);
    })
  );

  // A God mode search finished (godSuggest.ts): the holder's own state again,
  // now with the suggestion in it. Only their sockets.
  setSuggestionReadyListener((party, holderId) => {
    const state = gameEngine.toPublicState(party, holderId);
    for (const own of socketsForUserInRoom(io, roomOf(party.roomCode), holderId)) own.emit('state', state);
  });

  io.use((socket: AuthedSocket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    if (!token) return next(new Error('Missing auth token.'));
    const result = authService.authenticate(token);
    // Not an account token: maybe a guest pass. It only gets in while the
    // room it was minted for still exists (a restored room counts).
    const pass = result.ok ? null : guestTokens.verify(token);
    if (pass) {
      if (!passFitsParty(pass, partyStore.get(pass.roomCode))) {
        const refused = new Error(GUEST_PASS_ENDED_MESSAGE) as Error & { data?: unknown };
        refused.data = { code: GUEST_PASS_ENDED_CODE };
        return next(refused);
      }
      socket.user = { userId: pass.guestId, username: '', displayName: pass.displayName, role: 'player', mustChangePassword: false };
      socket.guestPass = pass;
      socket.deviceId = parseDeviceId(socket.handshake.auth?.deviceId);
      return next();
    }
    if (!result.ok) {
      return next(new Error(result.reason === 'revoked' ? 'Session revoked. Sign in again.' : 'Invalid or expired token.'));
    }
    // Same rule as requireAuth: no playing until the password is changed.
    // `data.code` lets the client tell this apart from a dead token.
    if (result.user.mustChangePassword) {
      const refused = new Error(PASSWORD_CHANGE_REQUIRED_MESSAGE) as Error & { data?: unknown };
      refused.data = { code: PASSWORD_CHANGE_REQUIRED_CODE };
      return next(refused);
    }
    // Bot ids are never accounts; a token naming one is not honoured.
    if (isBotId(result.user.userId)) return next(new Error('Invalid or expired token.'));
    // Role and display name come from the store, not the token.
    socket.user = result.user;
    socket.deviceId = parseDeviceId(socket.handshake.auth?.deviceId);
    next();
  });

  io.on('connection', (socket: AuthedSocket) => {
    const user = socket.user!;
    const guestPass = socket.guestPass;
    const events = newEventBucket();

    /**
     * Guests may only act inside the room their pass names, and never as
     * host. These checks sit in front of the engine, which enforces the same
     * rules again (a guest can't create a room or be handed the host role).
     */
    const guestMayUse = (roomCode: unknown): boolean => !guestPass || passFitsParty(guestPass, partyStore.get(roomCode));
    const refuseGuestHostAction = (ack: AckFn): boolean => {
      if (!guestPass) return false;
      ack({ ok: false, error: GUEST_HOST_ONLY_ERROR });
      return true;
    };

    /** Claims the account's session for this socket and tells it so. */
    const becomeActive = (target: AuthedSocket) => {
      sessionRegistry.claim(user.userId, target.id);
      target.emit('session:ready');
      notifyIfResumable(target, user.userId);
    };

    // Session takeover: if this account is already connected from another
    // tab/device, don't silently displace it — ask the new connection to
    // confirm before kicking the old one. The same browser coming back
    // (matching deviceId, e.g. a reload whose old socket hasn't dropped yet)
    // takes over without asking.
    const existingSocketId = sessionRegistry.activeSocketId(user.userId);
    const existingSocket = existingSocketId ? (io.sockets.sockets.get(existingSocketId) as AuthedSocket | undefined) : undefined;
    if (existingSocket && existingSocket.id !== socket.id) {
      if (socket.deviceId && existingSocket.deviceId === socket.deviceId) {
        becomeActive(socket);
        existingSocket.disconnect(true);
      } else {
        socket.emit('session:conflict');
      }
    } else {
      becomeActive(socket);
    }

    /** Per-connection token bucket shared by every event this socket sends. */
    const withinRateLimit = (ack: AckFn): boolean => {
      if (events.tryTake()) return true;
      ack({ ok: false, error: RATE_LIMIT_ERROR });
      return false;
    };

    // Every party/board/game action only runs on the account's active socket,
    // so a connection still sitting on a session:conflict can't play. The
    // wrapper also sanitises the payload and ack and catches anything thrown.
    const onActiveSession = (event: string, handler: (payload: any, ack: AckFn) => void) =>
      socket.on(
        event,
        whenActiveSession(
          user.userId,
          socket.id,
          (payload, ack) => {
            if (!withinRateLimit(ack)) return;
            handler(payload, ack);
          },
          event
        )
      );

    registerReactionHandlers({
      io,
      onActiveSession,
      userId: user.userId,
      mayUseRoom: guestMayUse,
      roomOf,
      onReaction: (event) => tv.reaction(event.roomCode, event),
    });
    registerTvHostHandlers({ onActiveSession, userId: user.userId, tv });
    registerHintHandlers({ onActiveSession, userId: user.userId });
    registerGodModeHandlers({
      onActiveSession,
      userId: user.userId,
      isGuest: !!guestPass,
      sendOwnState: (party) => {
        const state = gameEngine.toPublicState(party, user.userId);
        for (const own of socketsForUserInRoom(io, roomOf(party.roomCode), user.userId)) own.emit('state', state);
      },
    });

    /**
     * Pulls this socket out of every party room except `keepRoomCode`, and
     * refreshes whoever is still in those parties. Used after creating or
     * joining a room, so a socket never keeps listening to a finished party
     * (or one it quit) after moving on.
     */
    const leaveOtherPartyRooms = (keepRoomCode: string) => {
      for (const roomCode of partyRoomsOf(socket)) {
        if (roomCode === keepRoomCode.toUpperCase()) continue;
        socket.leave(roomOf(roomCode));
        const other = partyStore.get(roomCode);
        if (other) gameEngine.publishStateChange(other);
      }
    };

    /**
     * Leaves the socket.io rooms of finished parties before the engine leaves
     * them, so the user doesn't hear `party:closed` for a room they're walking
     * away from. Returns a function that undoes it if the create/join fails.
     */
    const detachFromFinishedParties = (exceptRoomCode?: string): (() => void) => {
      const detached: string[] = [];
      for (const roomCode of partyRoomsOf(socket)) {
        if (roomCode === exceptRoomCode?.toUpperCase()) continue;
        const party = partyStore.get(roomCode);
        if (party?.status === 'finished' && party.players.has(user.userId)) {
          socket.leave(roomOf(roomCode));
          detached.push(roomCode);
        }
      }
      return () => {
        for (const roomCode of detached) {
          if (partyStore.get(roomCode)?.players.has(user.userId)) socket.join(roomOf(roomCode));
        }
      };
    };

    socket.on(
      'session:force_login',
      safeHandler('session:force_login', (_payload, ack) => {
        if (!withinRateLimit(ack)) return;
        const currentSocketId = sessionRegistry.activeSocketId(user.userId);
        const otherSocket = currentSocketId ? io.sockets.sockets.get(currentSocketId) : undefined;
        if (otherSocket && otherSocket.id !== socket.id) {
          otherSocket.emit('session:kicked');
          otherSocket.disconnect(true);
        }
        becomeActive(socket);
      })
    );

    onActiveSession('party:create', (payload: { maxPlayers?: unknown }, ack) => {
      if (guestPass) {
        ack({ ok: false, error: GUEST_CREATE_ERROR });
        return;
      }
      const reattach = detachFromFinishedParties();
      try {
        const maxPlayers = typeof payload.maxPlayers === 'number' ? payload.maxPlayers : MAX_PLAYERS;
        const party = gameEngine.createParty(user.userId, user.displayName, user.role, maxPlayers);
        leaveOtherPartyRooms(party.roomCode);
        socket.join(roomOf(party.roomCode));
        ack({ ok: true, roomCode: party.roomCode });
        gameEngine.publishStateChange(party);
      } catch (err) {
        reattach();
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * The host opens the room of a game night, from its start time on: makes
     * a room with the saved settings, seats and joins the host, and invites
     * everyone who said Yes or Maybe (the normal `invite:received`).
     *   emit `gamenight:open` `{ id }`  ack `{ ok: true, roomCode, invited }` | `{ ok: false, error }`
     */
    onActiveSession('gamenight:open', (payload: { id?: unknown }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      const id = typeof payload?.id === 'string' ? payload.id : '';
      const reattach = detachFromFinishedParties();
      let party: PartyState | undefined;
      void gameNightService
        .open(id, user.userId, (night) => {
          party = createGameNightRoom({ userId: user.userId, displayName: user.displayName, role: user.role }, night);
          return party;
        })
        .then(({ roomCode, invited }) => {
          const opened = partyStore.get(roomCode);
          if (opened) {
            leaveOtherPartyRooms(roomCode);
            socket.join(roomOf(roomCode));
          }
          ack({ ok: true, roomCode, invited });
          if (opened) gameEngine.publishStateChange(opened);
        })
        .catch((err: unknown) => {
          reattach();
          // The room was made but the night could not be saved as open: don't leave it behind.
          if (party && !(err instanceof GameNightError)) gameEngine.closeParty(party);
          ack({ ok: false, error: errorMessage(err) });
        });
    });

    /**
     * Host only, in setup: seats a practice bot. The game becomes practice
     * (no history for anyone). Refused with the pool's message when every
     * bot is busy.
     *   emit `party:addBot` `{ roomCode, level }`  ack `{ ok: true, botUserId }` | `{ ok: false, error }`
     */
    onActiveSession('party:addBot', (payload: { roomCode?: unknown; level?: unknown }, ack) => {
      if (guestPass) {
        ack({ ok: false, error: GUEST_BOT_ERROR });
        return;
      }
      if (!isBotLevel(payload.level)) {
        ack({ ok: false, error: BOT_LEVEL_ERROR });
        return;
      }
      if (!tryTakeBotAction(user.userId)) {
        ack({ ok: false, error: RATE_LIMIT_ERROR });
        return;
      }
      try {
        const { party, botUserId } = gameEngine.addBot(payload.roomCode as string, user.userId, payload.level);
        ack({ ok: true, botUserId });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Host only, in setup: changes the room settings (turn limit, bot pace,
     * series; the series only between series) or the teams (on/off, a
     * shuffle, one seat moved; each on its own). Unknown values are refused;
     * everyone else hears `party:notice`.
     *   emit `party:settings` `{ roomCode, turnSeconds?, botSpeed?, hints?, series?, boardSize?, speed?, blind?, pattern? }`  ack `{ ok: true }` | `{ ok: false, error }`
     *   emit `party:settings` `{ roomCode, teams: 'on' | 'off' }` | `{ roomCode, shuffleTeams: true }` | `{ roomCode, teamMove: { userId, team } }`
     */
    type SettingsPayload = {
      roomCode?: unknown;
      turnSeconds?: unknown;
      botSpeed?: unknown;
      hints?: unknown;
      series?: unknown;
      boardSize?: unknown;
      speed?: unknown;
      blind?: unknown;
      pattern?: unknown;
      teams?: unknown;
      shuffleTeams?: unknown;
      teamMove?: unknown;
    };
    onActiveSession('party:settings', (payload: SettingsPayload, ack) => {
      if (refuseGuestHostAction(ack)) return;
      try {
        const party = gameEngine.updateSettings(payload.roomCode as string, user.userId, {
          turnSeconds: payload.turnSeconds,
          botSpeed: payload.botSpeed,
          hints: payload.hints,
          series: payload.series,
          boardSize: payload.boardSize,
          speed: payload.speed,
          blind: payload.blind,
          pattern: payload.pattern,
          teams: payload.teams,
          shuffleTeams: payload.shuffleTeams,
          teamMove: payload.teamMove,
        });
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Practice vs a bot: a new room hosted by the caller with one bot of
     * `level` already seated (and readying itself). The room stays in setup:
     * the player arranges their board, readies and starts like any game.
     *   emit `party:practice` `{ level }`  ack `{ ok: true, roomCode }` | `{ ok: false, error }`
     */
    onActiveSession('party:practice', (payload: { level?: unknown }, ack) => {
      if (guestPass) {
        ack({ ok: false, error: GUEST_CREATE_ERROR });
        return;
      }
      if (!isBotLevel(payload.level)) {
        ack({ ok: false, error: BOT_LEVEL_ERROR });
        return;
      }
      if (!tryTakeBotAction(user.userId)) {
        ack({ ok: false, error: RATE_LIMIT_ERROR });
        return;
      }
      const reattach = detachFromFinishedParties();
      let created: PartyState | null = null;
      try {
        created = gameEngine.createParty(user.userId, user.displayName, user.role, MAX_PLAYERS);
        // Practice starts with a few hints on (the host can change it); rooms of people start with none.
        created.settings.hints = 'three';
        gameEngine.addBot(created.roomCode, user.userId, payload.level);
        leaveOtherPartyRooms(created.roomCode);
        socket.join(roomOf(created.roomCode));
        ack({ ok: true, roomCode: created.roomCode });
        gameEngine.publishStateChange(created);
      } catch (err) {
        // No bot free (or anything else): don't leave an empty room behind.
        if (created && partyStore.get(created.roomCode) === created) gameEngine.closeParty(created);
        reattach();
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Today's daily challenge: a new room with the day's three bots seated,
     * left in setup for the player to arrange and ready. Ranked if it's the
     * account's first daily today, otherwise practice (`state.daily.ranked`).
     * Guests start theirs over HTTP (POST /api/daily/guest).
     *   emit `party:daily` `{}`  ack `{ ok: true, roomCode, ranked }` | `{ ok: false, error }`
     */
    onActiveSession('party:daily', (_payload: unknown, ack) => {
      if (guestPass) {
        ack({ ok: false, error: GUEST_CREATE_ERROR });
        return;
      }
      if (!tryTakeBotAction(user.userId)) {
        ack({ ok: false, error: RATE_LIMIT_ERROR });
        return;
      }
      const reattach = detachFromFinishedParties();
      try {
        const party = startDaily({ userId: user.userId, displayName: user.displayName, role: user.role, guest: false });
        leaveOtherPartyRooms(party.roomCode);
        socket.join(roomOf(party.roomCode));
        ack({ ok: true, roomCode: party.roomCode, ranked: party.daily!.ranked });
        gameEngine.publishStateChange(party);
      } catch (err) {
        reattach();
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Invite everyone online (host only, in setup, not practice, a seat
     * free). Every other signed-in account with an active socket that isn't
     * seated here or in another room's setup or game hears `invite:received`; one
     * whose page is hidden also gets a push alert, if it has a device. The
     * host learns only how many were asked. Rate limited per room and per
     * host; a refusal carries `retryAfterMs`. An invite that reached nobody
     * doesn't count against the limits.
     *   emit `party:inviteOnline` `{ roomCode }`  ack `{ ok: true, invited }` | `{ ok: false, error, retryAfterMs? }`
     */
    onActiveSession('party:inviteOnline', (payload: { roomCode?: unknown }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      const party = partyStore.get(payload.roomCode);
      if (!party) {
        ack({ ok: false, error: missingRoomError(payload.roomCode) });
        return;
      }
      const blocked = inviteBlock(party, user.userId);
      if (blocked) {
        ack({ ok: false, error: blocked });
        return;
      }
      const roomKey = `${party.roomCode}:${party.createdAt}`;
      const retryAfterMs = inviteLimiter.retryAfterMs(roomKey, user.userId);
      if (retryAfterMs > 0) {
        ack({ ok: false, error: INVITE_RATE_ERROR, retryAfterMs });
        return;
      }
      const fromName = party.players.get(user.userId)?.displayName ?? user.displayName;
      const serverNow = Date.now();
      const event: InviteReceivedEvent = {
        roomCode: party.roomCode,
        fromName,
        fromAvatar: userStore.avatarOf?.(user.userId) ?? null,
        expiresAt: serverNow + INVITE_TTL_MS,
        serverNow,
      };
      let invited = 0;
      for (const userId of pickInviteRecipients(sessionRegistry.activeUserIds(), party, user.userId, partyStore.all())) {
        const target = activeSocketOf(userId);
        if (!target || target.guestPass) continue;
        target.emit('invite:received', event);
        invited += 1;
        if (target.pageHidden && pushHasDevice(userId)) {
          try {
            pushSend(userId, inviteAlert(fromName, party.roomCode));
          } catch (err) {
            console.error('[push] invite alert failed:', err);
          }
        }
      }
      if (invited > 0) inviteLimiter.record(roomKey, user.userId);
      ack({ ok: true, invited });
    });

    onActiveSession('party:join', (payload: { roomCode?: unknown }, ack) => {
      if (!tryTakeJoin(user.userId)) {
        ack({ ok: false, error: RATE_LIMIT_ERROR });
        return;
      }
      if (typeof payload.roomCode !== 'string' || !partyStore.get(payload.roomCode)) {
        ack({ ok: false, error: missingRoomError(payload.roomCode) });
        return;
      }
      if (!guestMayUse(payload.roomCode)) {
        ack({ ok: false, error: GUEST_OTHER_ROOM_ERROR });
        return;
      }
      const reattach = detachFromFinishedParties(payload.roomCode);
      // A seated guest reopening the invite link rejoins the same seat: no second host alert.
      const newGuestSeat = !!guestPass && !partyStore.get(payload.roomCode)?.players.has(user.userId);
      try {
        const party = gameEngine.joinParty(payload.roomCode, user.userId, user.displayName, user.role, {
          guest: !!guestPass,
          deviceKey: guestPass ? deviceKey(socket.deviceId) : null,
        });
        leaveOtherPartyRooms(party.roomCode);
        socket.join(roomOf(party.roomCode));
        ack({ ok: true, roomCode: party.roomCode });
        gameEngine.publishStateChange(party);
        if (newGuestSeat) pushAlerts.onGuestJoined(party, user.displayName);
      } catch (err) {
        reattach();
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('board:set', (payload: { roomCode: string; layout: (number | null)[] }, ack) => {
      try {
        const party = gameEngine.setLayout(payload.roomCode, user.userId, payload.layout);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('board:randomize', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.randomizeLayout(payload.roomCode, user.userId);
        ack({ ok: true, layout: party.players.get(user.userId)?.layout });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('board:ready', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.setReady(payload.roomCode, user.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('board:unready', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.unsetReady(payload.roomCode, user.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('game:start', (payload: { roomCode: string }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      try {
        const party = gameEngine.startGame(payload.roomCode, user.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Wait (host only, in setup): stops the auto-start countdown for this
     * setup round; the host then starts with Start (`game:start`), which is
     * also what Start now sends. Play again and End game turn it back on.
     *   emit `game:holdAutoStart` `{ roomCode }`  ack `{ ok: true }` | `{ ok: false, error }`
     */
    onActiveSession('game:holdAutoStart', (payload: { roomCode?: unknown }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      try {
        const party = gameEngine.holdAutoStart(payload.roomCode as string, user.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Sent every couple of seconds from any screen while logged in, so
     * presence belongs to the account, not the game-room page. Without a room
     * code it refreshes the user's live party. A socket that isn't in that
     * party's room yet (page reloaded onto the lobby) is put back in, so it
     * keeps receiving state and its own disconnect is noticed.
     */
    onActiveSession('presence:ping', (payload: { roomCode?: unknown; hidden?: unknown }) => {
      const roomCode = typeof payload.roomCode === 'string' ? payload.roomCode : undefined;
      const wasHidden = socket.pageHidden === true;
      // Only an explicit true counts: older clients never send it.
      socket.pageHidden = payload.hidden === true;
      const changed = gameEngine.heartbeat(roomCode, user.userId);
      if (changed) gameEngine.publishStateChange(changed);

      const live = gameEngine.findLiveParty(user.userId);
      if (socket.pageHidden && !wasHidden && !guestPass) pushAlerts.onStoppedLooking(live, user.userId);
      if (live && !socket.rooms.has(roomOf(live.roomCode))) {
        socket.join(roomOf(live.roomCode));
        socket.emit('state', gameEngine.toPublicState(live, user.userId));
      }
    });

    /**
     * A client that was on a room's screen when its connection dropped asks,
     * after reconnecting, whether it still has a seat there. It never adds a
     * player (unlike party:join): a member is put back in the room and sent
     * the current state; anyone else gets `present: false`, so the client can
     * say the room is gone (closed, expired across a server restart, or they
     * were removed while offline) instead of showing a frozen board. A seat
     * that quit mid-game (kicked while offline, or quit on another device)
     * no longer counts: putting it back in the room would skip the removal
     * notice it missed.
     * A room the host closed answers `closed: true`, the closing host's name
     * as `by`, and "This party was closed." (for 2 hours, or until the server
     * restarts; after that the code is simply not found: `present: false`).
     *   emit `party:rejoin` `{ roomCode }`  ack `{ ok: true, present: boolean, closed?: true, by?, message? }`
     */
    onActiveSession('party:rejoin', (payload: { roomCode?: unknown }, ack) => {
      const party = partyStore.get(payload.roomCode);
      const seat = party?.players.get(user.userId);
      const closed = party ? undefined : partyStore.closedInfo(payload.roomCode);
      if (closed) {
        ack({ ok: true, present: false, closed: true, by: closed.byName, message: PARTY_CLOSED_ERROR });
        return;
      }
      if (!party || !seat || seat.quit || !guestMayUse(party.roomCode)) {
        ack({ ok: true, present: false });
        return;
      }
      socket.join(roomOf(party.roomCode));
      ack({ ok: true, present: true });
      socket.emit('state', gameEngine.toPublicState(party, user.userId));
    });

    onActiveSession('party:leave',(payload: { roomCode?: unknown }, ack) => {
      const party = partyStore.get(payload.roomCode);
      const room = party ? roomOf(party.roomCode) : undefined;
      const wasInRoom = room ? socket.rooms.has(room) : false;
      // Leave the socket.io room first: if this was the last player the
      // engine closes the party, and the leaver shouldn't hear party:closed.
      if (room) socket.leave(room);
      try {
        const left = gameEngine.leaveParty(payload.roomCode as string, user.userId);
        ack({ ok: true });
        if (partyStore.get(left.roomCode)) gameEngine.publishStateChange(left);
      } catch (err) {
        if (room && wasInRoom) socket.join(room);
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('game:call', (payload: { roomCode: string; number: number }, ack) => {
      try {
        const party = gameEngine.callNumber(payload.roomCode, user.userId, payload.number);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('game:restart', (payload: { roomCode: string }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      try {
        const party = gameEngine.restartGame(payload.roomCode, user.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Host stops a game in progress: back to setup, no winner, no history.
     * Players dropped by the reset hear `party:removed` (reason 'ended') from
     * the engine hook and leave the room first, so only those still in the
     * party get the fresh state and `game:ended`.
     */
    onActiveSession('game:end', (payload: { roomCode?: unknown }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      try {
        const party = gameEngine.endGame(payload.roomCode as string, user.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
        const event: GameEndedEvent = { roomCode: party.roomCode, byUserId: user.userId };
        io.to(roomOf(party.roomCode)).emit('game:ended', event);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('game:quit', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.quitGame(payload.roomCode, user.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
        // Still in the room (quit players keep watching the game they left)
        // until they create or join another party, which leaves it.
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Make host (host only, any phase): hands the role to another seated
     * account that is here and still playing. Everyone hears the notice
     * "Ben made Maya the host." and gets the new state.
     *   emit `party:transferHost` `{ roomCode, userId }`  ack `{ ok: true }` | `{ ok: false, error }`
     */
    onActiveSession('party:transferHost', (payload: { roomCode?: unknown; userId?: unknown }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      if (!tryTakeHostAction(user.userId)) {
        ack({ ok: false, error: RATE_LIMIT_ERROR });
        return;
      }
      try {
        const party = gameEngine.transferHost(payload.roomCode as string, user.userId, payload.userId);
        ack({ ok: true });
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    /**
     * Close party (host only, any phase): ends a game in progress with no
     * winner and nothing recorded, then removes the room. Everyone else in
     * it hears `party:closed` `{ roomCode, by, byUserId }` and `party:removed`
     * (reason 'hostClosed'). The host's own sockets leave the room first:
     * the ack is their answer. Afterwards the code answers "This party was
     * closed." to `party:join` and `closed: true` to `party:rejoin`.
     *   emit `party:close` `{ roomCode }`  ack `{ ok: true }` | `{ ok: false, error }`
     */
    onActiveSession('party:close', (payload: { roomCode?: unknown }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      if (!tryTakeHostAction(user.userId)) {
        ack({ ok: false, error: RATE_LIMIT_ERROR });
        return;
      }
      const party = partyStore.get(payload.roomCode);
      const room = party ? roomOf(party.roomCode) : undefined;
      const mine = room ? socketsForUserInRoom(io, room, user.userId) : [];
      for (const own of mine) own.leave(room!);
      try {
        gameEngine.closeByHost(payload.roomCode as string, user.userId);
        ack({ ok: true });
      } catch (err) {
        for (const own of mine) own.join(room!);
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    onActiveSession('party:kick', (payload: { roomCode: string; targetUserId: string }, ack) => {
      if (refuseGuestHostAction(ack)) return;
      try {
        // The engine's onPlayerRemoved hook sends the kicked player
        // `party:removed` and pulls them out of the room; `party:kicked` is
        // kept for clients that predate that event.
        const room = partyStore.get(payload.roomCode) ? roomOf(payload.roomCode) : undefined;
        const kickedSockets = room ? socketsForUserInRoom(io, room, String(payload.targetUserId)) : [];
        const party = gameEngine.kickPlayer(payload.roomCode, user.userId, payload.targetUserId);
        ack({ ok: true });
        for (const kickedSocket of kickedSockets) kickedSocket.emit('party:kicked');
        gameEngine.publishStateChange(party);
      } catch (err) {
        ack({ ok: false, error: errorMessage(err) });
      }
    });

    // "disconnecting", not "disconnect": socket.io has already emptied
    // socket.rooms by the time "disconnect" fires, so a dropped socket would
    // never start its grace timer and only the heartbeat watchdog caught it.
    socket.on(
      'disconnecting',
      safeHandler('disconnecting', () => {
        const wasActive = sessionRegistry.activeSocketId(user.userId) === socket.id;
        sessionRegistry.releaseIfCurrent(user.userId, socket.id);
        for (const roomCode of partyRoomsOf(socket)) {
          const party = partyStore.get(roomCode);
          if (!party || !party.players.has(user.userId)) continue;
          gameEngine.handleDisconnect(roomCode, user.userId, (resolvedParty) => gameEngine.publishStateChange(resolvedParty));
          gameEngine.publishStateChange(party);
        }
        // A tab that was told session:conflict can take over now that the
        // active one is gone: the newest waiting socket becomes active.
        if (wasActive) {
          const waiting = socketsOfUser(io, user.userId, socket.id);
          const next = waiting[waiting.length - 1];
          if (next) becomeActive(next);
        }
      })
    );
  });

  return () => {
    tv.stop();
    stopWatchdog();
    stopRevocations();
    stopBadges();
    stopSeriesWins();
    stopGodModeGrants();
    setSuggestionReadyListener(null);
    closeSearchWorkers();
    stopPushAlerts();
    gameNightService.setNotifier(silentNotifier);
  };
}

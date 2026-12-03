import { Server, Socket } from 'socket.io';
import { authService, TokenPayload } from '../auth/auth.service';
import { gameEngine, MAX_PLAYERS, timing } from '../game/game.engine';
import { partyStore } from '../party/party.store';
import { sessionRegistry } from '../session/session.registry';
import { whenActiveSession } from '../session/session.guard';
import { PartyState } from '../types';

/** How often to scan every party for players whose heartbeat has gone stale. Kept well under the heartbeat timeout so "away" shows up within about a second of actually going stale. */
const PRESENCE_WATCHDOG_INTERVAL_MS = 1_000;

export interface SocketOptions {
  /** Defaults to PRESENCE_WATCHDOG_INTERVAL_MS; tests run it faster alongside shortened timeouts. */
  presenceWatchdogIntervalMs?: number;
}

interface AuthedSocket extends Socket {
  user?: TokenPayload;
}

function roomOf(roomCode: string) {
  return `party:${roomCode.toUpperCase()}`;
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

/**
 * Backstop for the case a socket never fires "disconnect" in a timely way —
 * a phone locking its screen, for instance, can leave the underlying
 * connection half-open for a long time. Runs continuously so a stale player
 * gets marked away (and eventually kicked, same as a real disconnect) even
 * though no socket-level event ever told us they left.
 */
function startPresenceWatchdog(io: Server, intervalMs: number): NodeJS.Timeout {
  return setInterval(() => {
    for (const party of partyStore.all()) {
      if (party.status === 'finished') continue;
      for (const player of party.players.values()) {
        if (player.quit || !player.connected) continue;
        if (Date.now() - player.lastSeenAt <= timing.heartbeatTimeoutMs) continue;

        gameEngine.handleDisconnect(party.roomCode, player.userId, (resolvedParty) => broadcastState(io, resolvedParty));
        broadcastState(io, party);
      }
    }
  }, intervalMs);
}

/** Wires every socket event. Returns a function that stops the background presence watchdog. */
export function registerSocketHandlers(io: Server, options: SocketOptions = {}): () => void {
  const watchdog = startPresenceWatchdog(io, options.presenceWatchdogIntervalMs ?? PRESENCE_WATCHDOG_INTERVAL_MS);
  gameEngine.onStateChange((party) => broadcastState(io, party));
  // Only reachable once nobody is left to take over as host, but a player
  // still inside their disconnect grace may be listening.
  gameEngine.onPartyClosed((roomCode) => {
    const room = roomOf(roomCode);
    io.to(room).emit('party:closed');
    io.in(room).socketsLeave(room);
  });

  io.use((socket: AuthedSocket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    if (!token) return next(new Error('Missing auth token.'));
    const payload = authService.verify(token);
    if (!payload) return next(new Error('Invalid or expired token.'));
    socket.user = payload;
    next();
  });

  io.on('connection', (socket: AuthedSocket) => {
    const user = socket.user!;

    // Session takeover: if this account is already connected from another
    // tab/device, don't silently displace it — ask the new connection to
    // confirm before kicking the old one.
    const existingSocketId = sessionRegistry.activeSocketId(user.userId);
    const existingSocket = existingSocketId ? io.sockets.sockets.get(existingSocketId) : undefined;
    if (existingSocket && existingSocket.id !== socket.id) {
      socket.emit('session:conflict');
    } else {
      sessionRegistry.claim(user.userId, socket.id);
      socket.emit('session:ready');
      notifyIfResumable(socket, user.userId);
    }

    // Every party/board/game action only runs on the account's active socket,
    // so a connection still sitting on a session:conflict can't play.
    const onActiveSession = (event: string, handler: (payload: any, ack?: any) => void) =>
      socket.on(event, whenActiveSession(user.userId, socket.id, handler));

    socket.on('session:force_login', () => {
      const currentSocketId = sessionRegistry.activeSocketId(user.userId);
      const otherSocket = currentSocketId ? io.sockets.sockets.get(currentSocketId) : undefined;
      if (otherSocket && otherSocket.id !== socket.id) {
        otherSocket.emit('session:kicked');
        otherSocket.disconnect(true);
      }
      sessionRegistry.claim(user.userId, socket.id);
      socket.emit('session:ready');
      notifyIfResumable(socket, user.userId);
    });

    onActiveSession('party:create', (payload: { maxPlayers?: number }, ack) => {
      try {
        const party = gameEngine.createParty(user.userId, user.displayName, user.role, payload?.maxPlayers ?? MAX_PLAYERS);
        socket.join(roomOf(party.roomCode));
        ack?.({ ok: true, roomCode: party.roomCode });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('party:join', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.joinParty(payload.roomCode, user.userId, user.displayName, user.role);
        socket.join(roomOf(party.roomCode));
        ack?.({ ok: true, roomCode: party.roomCode });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('board:set', (payload: { roomCode: string; layout: (number | null)[] }, ack) => {
      try {
        const party = gameEngine.setLayout(payload.roomCode, user.userId, payload.layout);
        ack?.({ ok: true });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('board:randomize', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.randomizeLayout(payload.roomCode, user.userId);
        ack?.({ ok: true, layout: party.players.get(user.userId)?.layout });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('board:ready', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.setReady(payload.roomCode, user.userId);
        ack?.({ ok: true });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('board:unready', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.unsetReady(payload.roomCode, user.userId);
        ack?.({ ok: true });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('game:start', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.startGame(payload.roomCode, user.userId);
        ack?.({ ok: true });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    /**
     * Sent every couple of seconds from any screen while logged in, so
     * presence belongs to the account, not the game-room page. Without a room
     * code it refreshes the user's live party. A socket that isn't in that
     * party's room yet (page reloaded onto the lobby) is put back in, so it
     * keeps receiving state and its own disconnect is noticed.
     */
    onActiveSession('presence:ping', (payload?: { roomCode?: string }) => {
      const changed = gameEngine.heartbeat(payload?.roomCode, user.userId);
      if (changed) broadcastState(io, changed);

      const live = gameEngine.findLiveParty(user.userId);
      if (live && !socket.rooms.has(roomOf(live.roomCode))) {
        socket.join(roomOf(live.roomCode));
        socket.emit('state', gameEngine.toPublicState(live, user.userId));
      }
    });

    onActiveSession('party:leave', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.leaveParty(payload.roomCode, user.userId);
        socket.leave(roomOf(party.roomCode));
        ack?.({ ok: true });
        if (partyStore.get(party.roomCode)) broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('game:call', (payload: { roomCode: string; number: number }, ack) => {
      try {
        const party = gameEngine.callNumber(payload.roomCode, user.userId, payload.number);
        ack?.({ ok: true });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('game:restart', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.restartGame(payload.roomCode, user.userId);
        ack?.({ ok: true });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('game:quit', (payload: { roomCode: string }, ack) => {
      try {
        const party = gameEngine.quitGame(payload.roomCode, user.userId);
        ack?.({ ok: true });
        broadcastState(io, party);
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    onActiveSession('party:kick', (payload: { roomCode: string; targetUserId: string }, ack) => {
      try {
        const party = gameEngine.kickPlayer(payload.roomCode, user.userId, payload.targetUserId);
        ack?.({ ok: true });
        broadcastState(io, party);

        // The kicked player might not be in party.players any more (setup
        // kicks remove them outright), so they wouldn't get anything from
        // broadcastState above — tell them directly and pull them out of
        // the socket.io room so they stop receiving this room's traffic.
        const room = roomOf(payload.roomCode);
        for (const kickedSocket of socketsForUserInRoom(io, room, payload.targetUserId)) {
          kickedSocket.emit('party:kicked');
          kickedSocket.leave(room);
        }
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    // "disconnecting", not "disconnect": socket.io has already emptied
    // socket.rooms by the time "disconnect" fires, so a dropped socket would
    // never start its grace timer and only the heartbeat watchdog caught it.
    socket.on('disconnecting', () => {
      sessionRegistry.releaseIfCurrent(user.userId, socket.id);
      for (const room of socket.rooms) {
        if (!room.startsWith('party:')) continue;
        const roomCode = room.replace('party:', '');
        const party = partyStore.get(roomCode);
        if (!party || !party.players.has(user.userId)) continue;
        gameEngine.handleDisconnect(roomCode, user.userId, (resolvedParty) => broadcastState(io, resolvedParty));
        broadcastState(io, party);
      }
    });
  });

  return () => clearInterval(watchdog);
}

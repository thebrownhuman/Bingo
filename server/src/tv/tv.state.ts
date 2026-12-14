import { gameEngine } from '../game/game.engine';
import { BotInfo, CallRecord, PartyState, PartyStatus, RoomSettings, TeamId } from '../types';

/** One seat as a TV shows it: who, how far along, and nothing about their board. */
export interface TvPlayer {
  userId: string;
  displayName: string;
  ready: boolean;
  connected: boolean;
  away: boolean;
  /** Null while a Blind game runs: a TV has no seat, so it sees nobody's count until the end. */
  linesCompleted: number | null;
  quit: boolean;
  guest: boolean;
  bot: BotInfo | null;
  /** Red or Blue in a teams room, null otherwise. */
  team: TeamId | null;
}

/**
 * What a paired TV hears as `tv:state`. Built field by field from the public
 * state (never spread), so a field added to the player state later, such as
 * a layout or God mode data, can't reach a TV by accident.
 */
export interface TvState {
  roomCode: string;
  adminUserId: string;
  status: PartyStatus;
  maxPlayers: number;
  settings: RoomSettings;
  players: TvPlayer[];
  currentTurnUserId: string | null;
  calledNumbers: number[];
  calls: CallRecord[];
  winnerUserIds: string[];
  turnEndsAt: number | null;
  practice: boolean;
  hostLeft: boolean;
  autoStartAt: number | null;
  autoStartHeld: boolean;
  /** Teams mode is on (each player has a `team`). */
  teams: boolean;
  /** Who completed their board on the call that ended the game (the winners in a teams game are their teams). */
  finisherUserIds: string[];
  serverNow: number;
}

/** No account or seat has this id, so the public state carries no "your" fields for it. */
const NOBODY = '';

export function toTvState(party: PartyState): TvState {
  const pub = gameEngine.toPublicState(party, NOBODY);
  return {
    roomCode: pub.roomCode,
    adminUserId: pub.adminUserId,
    status: pub.status,
    maxPlayers: pub.maxPlayers,
    settings: { ...pub.settings },
    players: pub.players.map((p) => ({
      userId: p.userId,
      displayName: p.displayName,
      ready: p.ready,
      connected: p.connected,
      away: p.away,
      linesCompleted: p.linesCompleted,
      quit: p.quit,
      guest: p.guest,
      bot: p.bot ? { level: p.bot.level } : null,
      team: p.team,
    })),
    currentTurnUserId: pub.currentTurnUserId,
    calledNumbers: [...pub.calledNumbers],
    calls: pub.calls.map((c) => ({ number: c.number, byUserId: c.byUserId, auto: c.auto, at: c.at })),
    winnerUserIds: [...pub.winnerUserIds],
    turnEndsAt: pub.turnEndsAt,
    practice: pub.practice,
    hostLeft: pub.hostLeft,
    autoStartAt: pub.autoStartAt,
    autoStartHeld: pub.autoStartHeld,
    teams: pub.teams,
    finisherUserIds: [...pub.finisherUserIds],
    serverNow: pub.serverNow,
  };
}

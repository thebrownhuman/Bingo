import { describe, expect, it } from 'vitest';
import { DAILY_LINEUPS, DAILY_SEATS, dailyBotCall, dailyPlan, dailySeed } from './daily.seed';
import { BotView } from '../bot/bot.strategy';
import { addDays, weekday } from './daily.calendar';

const DAY = '2026-12-13';

/** A daily as one bot sees it, after `called`. */
function viewFor(layout: number[], called: number[], botId = 'bot-a'): BotView {
  const ids = ['you', botId, 'bot-b', 'bot-c'];
  return {
    roomCode: 'ABCD',
    adminUserId: 'you',
    status: 'in_progress',
    maxPlayers: 4,
    settings: { turnSeconds: 30, botSpeed: 'normal' },
    players: ids.map((userId, i) => ({
      userId,
      displayName: userId,
      role: 'player',
      ready: true,
      connected: true,
      away: false,
      linesCompleted: 0,
      quit: false,
      guest: false,
      bot: i === 0 ? null : { level: 'hard' },
    })),
    currentTurnUserId: botId,
    calledNumbers: called,
    calls: called.map((number, i) => ({ number, byUserId: ids[i % 4], auto: false, at: i })),
    winnerUserIds: [],
    turnEndsAt: 1,
    practice: true,
    hostLeft: false,
    autoStartAt: null,
    autoStartHeld: false,
    serverNow: 0,
    yourLayout: layout,
  } as BotView;
}

/** Plays one bot's calls against a fixed stream of others' calls. */
function botCalls(day: string, seatIndex: number, turns: number): number[] {
  const plan = dailyPlan(day);
  const bot = plan.bots[seatIndex];
  const called: number[] = [];
  const out: number[] = [];
  const others = [25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14];
  for (let t = 0; t < turns; t++) {
    const theirs = others.find((n) => !called.includes(n));
    if (theirs !== undefined) called.push(theirs);
    const n = dailyBotCall(viewFor(bot.layout, called), 'bot-a', bot.level, plan.seed, bot.seat);
    called.push(n);
    out.push(n);
  }
  return out;
}

describe('daily seed', () => {
  it('the same date gives the same bots, boards and turn order', () => {
    expect(dailyPlan(DAY)).toEqual(dailyPlan(DAY));
    expect(dailySeed(DAY)).toBe(dailySeed(DAY));
  });

  it('the same date and the same calls so far give the same bot calls, for every level', () => {
    for (let d = 0; d < 7; d++) {
      const day = addDays(DAY, d);
      for (let seat = 0; seat < 3; seat++) expect(botCalls(day, seat, 5)).toEqual(botCalls(day, seat, 5));
    }
  });

  it('a different date gives a different daily', () => {
    const a = dailyPlan(DAY);
    const b = dailyPlan(addDays(DAY, 7)); // same weekday, so the same levels
    expect(b.bots.map((x) => x.level)).toEqual(a.bots.map((x) => x.level));
    expect(b.seed).not.toBe(a.seed);
    expect(b.bots.map((x) => x.layout)).not.toEqual(a.bots.map((x) => x.layout));
  });

  it('a secret changes the seed', () => {
    expect(dailySeed(DAY, 'shh')).not.toBe(dailySeed(DAY));
    expect(dailyPlan(DAY, 'shh').bots.map((x) => x.layout)).not.toEqual(dailyPlan(DAY).bots.map((x) => x.layout));
  });

  it('rotates the lineup by weekday and plays three full boards in a full turn order', () => {
    for (let d = 0; d < 7; d++) {
      const day = addDays(DAY, d);
      const plan = dailyPlan(day);
      expect(plan.bots.map((b) => b.level)).toEqual(DAILY_LINEUPS[weekday(day)]);
      for (const bot of plan.bots) expect([...bot.layout].sort((x, y) => x - y)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
      expect([...plan.order].sort()).toEqual(Array.from({ length: DAILY_SEATS }, (_, i) => i));
    }
  });

  it('calls only uncalled numbers', () => {
    const plan = dailyPlan(DAY);
    const called = [1, 2, 3, 4, 5, 6, 7, 8];
    const n = dailyBotCall(viewFor(plan.bots[2].layout, called), 'bot-a', plan.bots[2].level, plan.seed, 3);
    expect(called).not.toContain(n);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(25);
  });
});

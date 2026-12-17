import { LAN_NAME_MAX, parseToGuest, parseToHost } from './lan-protocol';

describe('LAN game messages', () => {
  describe('guest to host', () => {
    it('reads a hello, with or without a seat to take back', () => {
      expect(parseToHost({ t: 'hello', name: '  Ben  ' })).toEqual({ t: 'hello', name: 'Ben', rejoin: null });
      expect(parseToHost({ t: 'hello', name: 'Ben', rejoin: { seat: 'lan-1', token: 'abc' } })).toEqual({
        t: 'hello',
        name: 'Ben',
        rejoin: { seat: 'lan-1', token: 'abc' },
      });
      expect(parseToHost({ t: 'hello', name: 'x'.repeat(LAN_NAME_MAX + 9) })).toEqual({ t: 'hello', name: 'x'.repeat(LAN_NAME_MAX), rejoin: null });
      // A bad rejoin is ignored, not the whole hello: the phone still gets a seat.
      expect(parseToHost({ t: 'hello', name: 'Ben', rejoin: { seat: 7, token: 'abc' } })).toEqual({ t: 'hello', name: 'Ben', rejoin: null });
      expect(parseToHost({ t: 'hello', name: 'Ben', rejoin: { seat: 'local-1', token: 'abc' } })).toEqual({ t: 'hello', name: 'Ben', rejoin: null });
    });

    it('reads each game action with its argument, and nothing else', () => {
      const board = Array.from({ length: 25 }, (_, i) => i + 1);
      expect(parseToHost({ t: 'do', id: 1, op: 'setBoard', arg: board })).toEqual({ t: 'do', id: 1, op: 'setBoard', arg: board });
      expect(parseToHost({ t: 'do', id: 2, op: 'callNumber', arg: 17 })).toEqual({ t: 'do', id: 2, op: 'callNumber', arg: 17 });
      expect(parseToHost({ t: 'do', id: 3, op: 'kickPlayer', arg: 'lan-2' })).toEqual({ t: 'do', id: 3, op: 'kickPlayer', arg: 'lan-2' });
      expect(parseToHost({ t: 'do', id: 4, op: 'setReady', arg: 'ignored' })).toEqual({ t: 'do', id: 4, op: 'setReady', arg: null });
      expect(parseToHost({ t: 'do', id: 5, op: 'settings', arg: { turnSeconds: 15, junk: 1 } })).toEqual({
        t: 'do',
        id: 5,
        op: 'settings',
        arg: { turnSeconds: 15, botSpeed: undefined, series: undefined, teams: undefined, shuffleTeams: undefined, teamMove: undefined },
      });
      const move = { userId: 'lan-2', team: 'blue' };
      expect(parseToHost({ t: 'do', id: 6, op: 'settings', arg: { teamMove: move } })).toEqual({
        t: 'do',
        id: 6,
        op: 'settings',
        arg: { turnSeconds: undefined, botSpeed: undefined, series: undefined, teams: undefined, shuffleTeams: undefined, teamMove: move },
      });
      // The board size goes along when sent, for the engine to check.
      expect(parseToHost({ t: 'do', id: 6, op: 'settings', arg: { boardSize: 6 } })).toEqual({
        t: 'do',
        id: 6,
        op: 'settings',
        arg: { turnSeconds: undefined, botSpeed: undefined, series: undefined, teams: undefined, shuffleTeams: undefined, teamMove: undefined, boardSize: 6 },
      });
      // So does Blind mode, whatever it holds: the engine refuses anything but a boolean.
      for (const blind of [true, false, 'yes']) {
        expect(parseToHost({ t: 'do', id: 7, op: 'settings', arg: { blind } })).toEqual({
          t: 'do',
          id: 7,
          op: 'settings',
          arg: { turnSeconds: undefined, botSpeed: undefined, series: undefined, teams: undefined, shuffleTeams: undefined, teamMove: undefined, blind },
        });
      }
    });

    it('carries the pattern along when sent, for the engine to check', () => {
      for (const pattern of ['corners', 'full', 'diamond', 3]) {
        expect(parseToHost({ t: 'do', id: 8, op: 'settings', arg: { pattern } })).toEqual({
          t: 'do',
          id: 8,
          op: 'settings',
          arg: { turnSeconds: undefined, botSpeed: undefined, series: undefined, teams: undefined, shuffleTeams: undefined, teamMove: undefined, pattern },
        });
      }
    });

    it('carries the Speed switch along when sent, for the engine to check', () => {
      expect(parseToHost({ t: 'do', id: 7, op: 'settings', arg: { speed: true } })).toEqual({
        t: 'do',
        id: 7,
        op: 'settings',
        arg: { turnSeconds: undefined, botSpeed: undefined, series: undefined, teams: undefined, shuffleTeams: undefined, teamMove: undefined, speed: true },
      });
    });

    it('drops actions a guest may never send, or with a bad argument', () => {
      for (const bad of [
        { t: 'do', id: 1, op: 'transferHost', arg: 'lan-2' },
        { t: 'do', id: 1, op: 'close' },
        { t: 'do', id: 1, op: 'addBot', arg: 'easy' },
        { t: 'do', id: 1, op: 'setBoard', arg: 'nope' },
        { t: 'do', id: 1, op: 'setBoard', arg: Array.from({ length: 200 }, () => 1) },
        { t: 'do', id: 1, op: 'setBoard', arg: [1, 'two'] },
        { t: 'do', id: 1, op: 'callNumber', arg: 1.5 },
        { t: 'do', id: 1, op: 'kickPlayer', arg: 3 },
        { t: 'do', id: 1, op: 'settings', arg: [1] },
        { t: 'do', id: -1, op: 'setReady' },
        { t: 'do', id: 'x', op: 'setReady' },
        // Acting for someone else: there is no field for it, and an extra one changes nothing.
        { t: 'state', state: {} },
        { t: 'hello', name: '   ' },
        { t: 'boom' },
      ]) {
        expect(parseToHost(bad as Record<string, unknown>)).withContext(JSON.stringify(bad).slice(0, 60)).toBeNull();
      }
      expect(parseToHost({ t: 'do', id: 9, op: 'setReady', as: 'lan-other' })).toEqual({ t: 'do', id: 9, op: 'setReady', arg: null });
    });
  });

  describe('host to guest', () => {
    const state = { roomCode: 'ABCD', status: 'setup', players: [], settings: {}, calledNumbers: [] };

    it('reads welcome, state, notice, ack and bye', () => {
      expect(parseToGuest({ t: 'welcome', seat: 'lan-1', token: 'tok', room: 'ABCD' })).toEqual({ t: 'welcome', seat: 'lan-1', token: 'tok', room: 'ABCD' });
      expect(parseToGuest({ t: 'state', state })).toEqual({ t: 'state', state: state as never });
      expect(parseToGuest({ t: 'notice', message: 'Ava is now host.' })).toEqual({ t: 'notice', message: 'Ava is now host.' });
      expect(parseToGuest({ t: 'ack', id: 3, ack: { ok: false, error: 'Not your turn.' } })).toEqual({ t: 'ack', id: 3, ack: { ok: false, error: 'Not your turn.' } });
      expect(parseToGuest({ t: 'ack', id: 4, ack: { ok: true } })).toEqual({ t: 'ack', id: 4, ack: { ok: true } });
      expect(parseToGuest({ t: 'bye', reason: 'kicked', message: 'The host removed you.' })).toEqual({ t: 'bye', reason: 'kicked', message: 'The host removed you.' });
    });

    it('drops anything malformed', () => {
      for (const bad of [
        { t: 'welcome', seat: 'lan-1', token: 5, room: 'ABCD' },
        { t: 'state', state: { roomCode: 'ABCD', players: 'no' } },
        { t: 'state' },
        { t: 'notice', message: 7 },
        { t: 'ack', id: 1, ack: { ok: 'yes' } },
        { t: 'ack', id: 1.2, ack: { ok: true } },
        { t: 'bye', reason: 'whatever', message: 'x' },
        { t: 'do', id: 1, op: 'setReady' },
      ]) {
        expect(parseToGuest(bad as Record<string, unknown>)).withContext(JSON.stringify(bad).slice(0, 60)).toBeNull();
      }
    });
  });
});

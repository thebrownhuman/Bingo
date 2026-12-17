import { patternCells as sharedCells, goalOf as sharedGoal } from '@bingo/shared/game/win.pattern';
import { WIN_PATTERNS } from './models';
import { goalOf, isPatternGame, patternCells, patternOf, patternProgress } from './patterns';
import { oneAway } from './edge-effects';
import { replaySteps } from './replay';
import { pipsFor, pipsLit, linesLabel } from '../components/player-list/player-list.component';
import { patternNote, patternPreview, roomSettingsSummary } from '../components/room-settings/room-settings.component';
import { translateSettingsNotice } from '../i18n/settings-notice';
import { matchServerText } from '../i18n/server-text';
import { DEFAULT_ROOM_SETTINGS } from './models';

const ID25 = Array.from({ length: 25 }, (_, i) => i + 1);

describe('patterns (client)', () => {
  it('has the same cells and goals as the server, on both sizes', () => {
    for (const size of [5, 6] as const) {
      for (const p of WIN_PATTERNS) {
        if (p !== 'classic') expect(patternCells(p, size)).toEqual([...sharedCells(p, size)]);
        expect(goalOf(size, p)).toBe(sharedGoal(size, p));
      }
    }
  });

  it('reads the room pattern: missing or unknown is Classic', () => {
    expect(patternOf(undefined)).toBe('classic');
    expect(patternOf({})).toBe('classic');
    expect(patternOf({ pattern: 'corners' })).toBe('corners');
    expect(patternOf({ pattern: 'diamond' as never })).toBe('classic');
    expect(isPatternGame({ pattern: 'x' })).toBeTrue();
    expect(isPatternGame(DEFAULT_ROOM_SETTINGS)).toBeFalse();
  });

  it('counts pattern cells marked', () => {
    expect(patternProgress(ID25, [1, 5, 2], 'corners', 5)).toBe(2);
    expect(patternProgress(ID25, [1, 5, 21, 25], 'corners', 5)).toBe(4);
    expect(patternProgress(ID25, ID25, 'classic', 5)).toBe(0);
  });

  it('one away in a pattern game: one cell left, the whole pattern glows', () => {
    const r = oneAway(ID25, [1, 5, 21], 4, 'corners');
    expect(r).toEqual({ numbers: [25], cells: [0, 4, 20, 24], keys: [24] });
    expect(oneAway(ID25, [1, 5], 4, 'corners')).toBeNull();
    // A full row is one away in Classic terms, not in Four corners.
    expect(oneAway(ID25, [1, 2, 3, 4], 4, 'corners')).toBeNull();
  });

  it('replays a pattern game in cells, held one short until a won last frame', () => {
    const calls = [1, 5, 21, 25].map((number) => ({ number, byUserId: 'me', auto: false }));
    const won = replaySteps({ initialLayout: ID25 }, calls as never, true, 'corners');
    expect(won.map((s) => s.lineCount)).toEqual([0, 1, 2, 3, 4]);
    expect(won.every((s) => s.lines.length === 0)).toBeTrue();
    const lost = replaySteps({ initialLayout: ID25 }, calls as never, false, 'corners');
    expect(lost.at(-1)!.lineCount).toBe(3);
  });

  it('pips: one per line up to six, in steps beyond', () => {
    expect(pipsFor(4).length).toBe(4);
    expect(pipsFor(25).length).toBe(6);
    expect(pipsLit(3, 4)).toBe(3);
    expect(pipsLit(12, 25)).toBe(2);
    expect(pipsLit(25, 25)).toBe(6);
    expect(linesLabel({ lines: 3, toWin: 4, cells: true })).toBe('3 of 4 cells');
    expect(linesLabel({ lines: 3, toWin: 5 })).toBe('3 of 5 lines');
  });

  it('the picker preview and notes', () => {
    expect(patternPreview('corners', 5).filter(Boolean).length).toBe(4);
    expect(patternPreview('full', 6).every(Boolean)).toBeTrue();
    expect(patternNote('corners', 5)).toBe('Mark all 4 cells of the shape to win.');
    expect(patternNote('classic', 6)).toBe('6 lines win: rows, columns or diagonals.');
    expect(roomSettingsSummary({ ...DEFAULT_ROOM_SETTINGS, pattern: 'corners' }, false)).toBe('Four corners to win · 30 s turns');
    expect(roomSettingsSummary(DEFAULT_ROOM_SETTINGS, false)).toBe('30 s turns');
    // A 6x6 pattern room names the board alone: lines don't win it.
    expect(roomSettingsSummary({ ...DEFAULT_ROOM_SETTINGS, boardSize: 6, pattern: 'plus' }, false)).toBe('6×6 · Plus to win · 30 s turns');
  });

  it('the settings notice and server text read in Hindi', () => {
    expect(translateSettingsNotice('Ava set the pattern to Four corners.')).toBe('Ava ने पैटर्न चारों कोने सेट किया।');
    expect(translateSettingsNotice('Ava set the board to 6x6 and the pattern to Full house and turned Blind on.')).toBe(
      'Ava ने कार्ड 6x6 और पैटर्न फ़ुल हाउस सेट किया और ब्लाइंड चालू किया।',
    );
    expect(matchServerText('marks a pattern cell (3 of 4)')).toEqual({ key: 'srv.hint.patternCell', params: { have: '3', need: '4' } });
    expect(matchServerText('Pattern must be Classic, Four corners, X, Plus, Frame or Full house.')?.key).toBe('srv.patternPick');
    expect(matchServerText('Bot 1 needs one more cell!')).toEqual({ key: 'srv.patRival', params: { name: 'Bot 1' } });
  });
});

import { allLines, boardRows, boardSizeOf, botSpeedOf, isSpeed, turnSecondsOf, boardSizeOfLayout, completedLines, lettersFor, linesToWinFor } from './game-rules';

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('board size rules', () => {
  it('reads the room size: 6 only when set, 5 otherwise (older servers send none)', () => {
    expect(boardSizeOf(undefined)).toBe(5);
    expect(boardSizeOf({})).toBe(5);
    expect(boardSizeOf({ boardSize: 5 })).toBe(5);
    expect(boardSizeOf({ boardSize: 6 })).toBe(6);
    expect(boardSizeOfLayout(range(1, 25))).toBe(5);
    expect(boardSizeOfLayout(range(1, 36))).toBe(6);
  });

  it('wins on as many lines as the board is wide, one letter per line', () => {
    expect(linesToWinFor(5)).toBe(5);
    expect(linesToWinFor(6)).toBe(6);
    expect(lettersFor(5).join('')).toBe('BINGO');
    expect(lettersFor(6).join('')).toBe('BINGO!');
  });

  it('lays out rows of cell indexes', () => {
    expect(boardRows(5).length).toBe(5);
    expect(boardRows(6)).toEqual([range(0, 5), range(6, 11), range(12, 17), range(18, 23), range(24, 29), range(30, 35)]);
  });

  it('has 12 lines on 5x5 and 14 on 6x6, with strikes drawn across the whole board', () => {
    expect(allLines(5).length).toBe(12);
    const six = allLines(6);
    expect(six.length).toBe(14);
    expect(six[0]).toEqual({ cells: range(0, 5), from: [0.2, 0.5], to: [5.8, 0.5] });
    expect(six[12].cells).toEqual([0, 7, 14, 21, 28, 35]);
    expect(six[13].cells).toEqual([5, 10, 15, 20, 25, 30]);
  });

  it('finds completed lines on a 6x6 board', () => {
    const layout = range(1, 36);
    expect(completedLines(layout, range(1, 5))).toEqual([]);
    expect(completedLines(layout, range(1, 6)).map((l) => l.cells)).toEqual([range(0, 5)]);
    // The first column on 6x6 is 1, 7, 13, 19, 25, 31.
    expect(completedLines(layout, [1, 7, 13, 19, 25, 31]).map((l) => l.cells)).toEqual([[0, 6, 12, 18, 24, 30]]);
    expect(completedLines(layout, range(1, 36)).length).toBe(14);
  });

  it('ignores a board that is neither 25 nor 36 cells', () => {
    expect(completedLines(range(1, 30), range(1, 30))).toEqual([]);
  });
});

describe('Speed rules', () => {
  it('is on only when the room says so (older servers send none)', () => {
    expect(isSpeed(undefined)).toBe(false);
    expect(isSpeed({})).toBe(false);
    expect(isSpeed({ speed: true })).toBe(true);
  });

  it('locks the turn to 10 s and bots to fast, and gives the host values back when off', () => {
    const host = { turnSeconds: 60, botSpeed: 'relaxed' } as const;
    expect(turnSecondsOf({ ...host, speed: true })).toBe(10);
    expect(botSpeedOf({ ...host, speed: true })).toBe('fast');
    expect(turnSecondsOf(host)).toBe(60);
    expect(botSpeedOf(host)).toBe('relaxed');
  });
});

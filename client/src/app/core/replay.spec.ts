import { CallRecord, YourReplay } from './models';
import { CoachInput, boardAfter, coachTips, fastestFinish, missedLines, replaySteps, shortfall } from './replay';

const IDENTITY = Array.from({ length: 25 }, (_, i) => i + 1);
const replayOf = (initialLayout: number[], moves: YourReplay['moves'] = []): YourReplay => ({ initialLayout, moves });

/** Calls of these numbers, taking turns between the ids given (me first by default). */
function callsOf(numbers: number[], turns: string[] = ['me', 'opp'], auto: number[] = []): CallRecord[] {
  return numbers.map((number, i) => ({ number, byUserId: turns[i % turns.length], auto: auto.includes(i + 1), at: 1000 + i }));
}

function input(calls: CallRecord[], iWon: boolean, replay = replayOf(IDENTITY)): CoachInput {
  return { replay, calls, meId: 'me', iWon };
}

describe('replay: boardAfter', () => {
  it('applies only the swaps made by then', () => {
    const r = replayOf(IDENTITY, [
      { a: 0, b: 1, afterCalls: 0 },
      { a: 2, b: 3, afterCalls: 2 },
    ]);
    expect(boardAfter(r, 0).slice(0, 4)).toEqual([2, 1, 3, 4]);
    expect(boardAfter(r, 1).slice(0, 4)).toEqual([2, 1, 3, 4]);
    expect(boardAfter(r, 2).slice(0, 4)).toEqual([2, 1, 4, 3]);
    // The starting board is never changed.
    expect(r.initialLayout.slice(0, 4)).toEqual([1, 2, 3, 4]);
  });
});

describe('replay: replaySteps', () => {
  it('has a starting frame plus one per call, with marks, lines as they form, and the count', () => {
    const calls = callsOf([1, 2, 3, 4, 5, 6]);
    const steps = replaySteps(replayOf(IDENTITY), calls);
    expect(steps.length).toBe(7);
    expect(steps[0].call).toBeNull();
    expect(steps[0].called).toEqual([]);
    expect(steps[0].lineCount).toBe(0);
    expect(steps[3].call).toEqual(calls[2]);
    expect(steps[3].called).toEqual([1, 2, 3]);
    expect(steps[4].lineCount).toBe(0);
    expect(steps[5].lineCount).toBe(1);
    expect(steps[5].newLines.map((l) => l.cells)).toEqual([[0, 1, 2, 3, 4]]);
    expect(steps[6].lineCount).toBe(1);
    expect(steps[6].newLines).toEqual([]);
  });

  it('replays a swapped board exactly: a swap after call 5 shows from frame 5 on', () => {
    // Cell 4 holds 25 at the start; after call 5 cells 4 and 5 swap, so row 1 becomes 1, 2, 3, 4, 6.
    const start = [...IDENTITY];
    [start[4], start[24]] = [start[24], start[4]];
    const r = replayOf(start, [{ a: 4, b: 5, afterCalls: 5 }]);
    const steps = replaySteps(r, callsOf([1, 2, 3, 4, 6]));
    expect(steps[4].lineCount).toBe(0);
    expect(steps[5].layout[4]).toBe(6);
    expect(steps[5].lineCount).toBe(1);
  });
});

describe('coach: missedLines', () => {
  it('finds a call of yours that finished nothing while another number would have', () => {
    // Before call 5 (mine) 1..4 are called: 5 finishes row 1, I called 20.
    const calls = callsOf([1, 2, 3, 4, 20, 9]);
    expect(missedLines(input(calls, false))).toEqual([{ callNo: 5, called: 20, auto: false, better: 5, lines: 1 }]);
  });

  it('ignores other players\' calls and calls that did finish a line', () => {
    expect(missedLines(input(callsOf([1, 2, 3, 4, 5]), false))).toEqual([]);
    // The same miss on the opponent's turn is not mine.
    expect(missedLines(input(callsOf([1, 2, 3, 4, 20], ['opp', 'me']), false))).toEqual([]);
  });

  it('counts an auto-call on your turn, and prefers the number finishing the most lines', () => {
    // Row 3 and column 3 each lack only 13; my turn ran out and 1 was called for me.
    const called = [11, 12, 14, 15, 3, 8, 18, 23];
    const calls = callsOf([...called, 1], ['opp', 'opp', 'opp', 'opp', 'opp', 'opp', 'opp', 'opp', 'me'], [9]);
    expect(missedLines(input(calls, false))).toEqual([{ callNo: 9, called: 1, auto: true, better: 13, lines: 2 }]);
  });
});

describe('coach: shortfall', () => {
  it('a winner has none', () => {
    expect(shortfall(input(callsOf([1, 2, 3, 4, 5]), true))).toBeNull();
  });

  it('four lines, one number short, with turns after: "none of which you called"', () => {
    // Rows 1-3 and column 1 (1, 6, 11, 16, 21): four lines on call 17.
    const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 21, 24, 23];
    const s = shortfall(input(callsOf(numbers), false))!;
    expect(s.lines).toBe(4);
    expect(s.reachedOnCall).toBe(17);
    // Column 3 lacks 18, column 4 lacks 19, the anti-diagonal lacks 17.
    expect(s.anyOf).toBeTrue();
    expect(s.needed).toEqual([17, 18, 19]);
    expect(s.hadTurnAfter).toBeTrue();
    expect(coachTips(input(callsOf(numbers), false))).toContain(
      'You had 4 lines after call 17. Your last line needed one of 17, 18 or 19, none of which you called.',
    );
  });

  it('no turn left after your last line: nothing you could have called', () => {
    // Rows 1-4 (1..20), the last on call 20 by the opponent; then the game ends.
    const numbers = Array.from({ length: 20 }, (_, i) => i + 1);
    const s = shortfall(input(callsOf(numbers), false))!;
    expect(s.lines).toBe(4);
    expect(s.reachedOnCall).toBe(20);
    expect(s.hadTurnAfter).toBeFalse();
    // Every column and the main diagonal lack one row-5 number.
    expect(s.needed).toEqual([21, 22, 23, 24, 25]);
  });

  it('one line one number short: "which was never called"', () => {
    const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const s = shortfall(input(callsOf(numbers, ['opp']), false))!;
    expect(s.lines).toBe(1);
    expect(s.needed).toEqual([10]);
    expect(s.anyOf).toBeFalse();
    expect(coachTips(input(callsOf(numbers, ['opp']), false))).toContain(
      'You had 1 line after call 5. Your next line needed 10, which was never called.',
    );
  });
});

describe('coach: fastestFinish', () => {
  it('alone, five lines take at least 16 of your own numbers', () => {
    const numbers = [1, 2, 3, 4, 5, 6, 10, 11, 15, 16, 20, 21, 22, 23, 24, 25, 7, 8];
    expect(fastestFinish(input(callsOf(numbers, ['me']), true))).toBe(16);
  });

  it('counts what everyone else called: a game that needed fewer of your own turns', () => {
    // The opponent called 1..5 and 21..25 (rows 1 and 5) on their turns; I called 7, 8, 9 and so on.
    const numbers = [7, 1, 8, 2, 9, 3, 12, 4, 13, 5, 14, 21, 17, 22, 18, 23, 19, 24, 6, 25];
    const calls = callsOf(numbers);
    const fastest = fastestFinish(input(calls, false))!;
    expect(fastest).toBeLessThanOrEqual(calls.length);
    expect(fastest).toBeGreaterThan(0);
  });

  it('null when even the best picks would not have finished in this game', () => {
    expect(fastestFinish(input(callsOf([1, 2, 3]), false))).toBeNull();
  });
});

describe('coach: coachTips', () => {
  it('a clean win gets "Nice game" first, then how fast the board allowed', () => {
    // Every line finished as soon as one number could finish it: rows 1-3, column 1, then the anti-diagonal on call 18.
    const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 21, 17];
    const tips = coachTips(input(callsOf(numbers, ['me']), true));
    expect(tips).toEqual([
      'Nice game: none of your calls missed a line you could have finished.',
      "Fastest you could have finished: 16 calls, with everyone else's calls the same. You took 18.",
    ]);
  });

  it('a miss is spelled out with the call number', () => {
    const tips = coachTips(input(callsOf([1, 2, 3, 4, 20, 9]), false));
    expect(tips[0]).toBe('On call 5 you called 20. 5 would have completed a line.');
    expect(tips.every((t) => !t.startsWith('Nice game'))).toBeTrue();
  });

  it('an auto-call miss says the time ran out', () => {
    const tips = coachTips(input(callsOf([1, 2, 3, 4, 20, 9], ['me', 'opp'], [5]), false));
    expect(tips[0]).toBe('On call 5 your time ran out and 20 was called for you. 5 would have completed a line.');
  });

  it('never more than three tips', () => {
    const numbers = [1, 2, 3, 4, 20, 6, 7, 8, 9, 25, 11, 12, 13, 14, 24, 16];
    expect(coachTips(input(callsOf(numbers), false)).length).toBeLessThanOrEqual(3);
  });

  it('works from the replayed board after a swap', () => {
    // Cells 4 and 24 swapped at the start: row 1 is 1,2,3,4,25.
    const r = replayOf(IDENTITY, [{ a: 4, b: 24, afterCalls: 0 }]);
    const calls = callsOf([1, 2, 3, 4, 5]);
    // Call 5 (mine) was 5, now in cell 24: no line; 25 would have finished row 1.
    expect(missedLines({ replay: r, calls, meId: 'me', iWon: false })).toEqual([{ callNo: 5, called: 5, auto: false, better: 25, lines: 1 }]);
  });
});

describe('replay: a game resumed after a server restart (fromCalls)', () => {
  const resumed = (fromCalls: number) => ({ initialLayout: IDENTITY, fromCalls });

  it('starts at the baseline with those calls already marked, and no line counted as new there', () => {
    const calls = callsOf([1, 2, 3, 4, 5, 6, 7]);
    const steps = replaySteps(resumed(5), calls);
    expect(steps.map((s) => s.callsMade)).toEqual([5, 6, 7]);
    expect(steps[0].call).toBeNull();
    expect(steps[0].called).toEqual([1, 2, 3, 4, 5]);
    expect(steps[0].lineCount).toBe(1);
    expect(steps[0].newLines).toEqual([]);
    expect(steps[1].call).toEqual(calls[5]);
  });

  it('a baseline past the calls is clamped to the last call', () => {
    expect(replaySteps(resumed(99), callsOf([1, 2])).map((s) => s.callsMade)).toEqual([2]);
  });

  it('the coach ignores calls before the baseline', () => {
    const calls = callsOf([1, 2, 3, 4, 20, 9]);
    // The miss on call 5 is before a baseline of 5 calls, so it is not judged.
    expect(missedLines({ replay: resumed(5), calls, meId: 'me', iWon: false })).toEqual([]);
    expect(missedLines({ replay: resumed(4), calls, meId: 'me', iWon: false }).map((m) => m.callNo)).toEqual([5]);
  });

  it('no "fastest" with a baseline', () => {
    const numbers = [1, 2, 3, 4, 5, 6, 10, 11, 15, 16, 20, 21, 22, 23, 24, 25, 7, 8];
    expect(fastestFinish({ replay: resumed(3), calls: callsOf(numbers, ['me']), meId: 'me', iWon: true })).toBeNull();
    const tips = coachTips({ replay: resumed(3), calls: callsOf(numbers, ['me']), meId: 'me', iWon: false });
    expect(tips.some((t) => t.startsWith('Fastest'))).toBeFalse();
  });

  it('lines already there at the baseline are dated from it', () => {
    // Row 1 done by call 5, before a baseline of 7; nothing after it adds a line.
    const s = shortfall({ replay: resumed(7), calls: callsOf([1, 2, 3, 4, 5, 6, 7, 8], ['opp']), meId: 'me', iWon: false })!;
    expect(s.lines).toBe(1);
    expect(s.reachedOnCall).toBe(7);
  });
});

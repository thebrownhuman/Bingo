import { TvPlayer, TvState, formatTvCode, normalizeTvCode, oneLineAway, parseTvScan, tvPairLink } from './tv';

describe('TV pairing codes', () => {
  const base = 'https://bingo.example/bingo/';

  it('normalizes a typed code: case, spaces and dashes forgiven; look-alikes refused', () => {
    expect(normalizeTvCode('abcd 2345')).toBe('ABCD2345');
    expect(normalizeTvCode('ABCD-2345')).toBe('ABCD2345');
    expect(normalizeTvCode('ABCD234')).toBeNull();
    expect(normalizeTvCode('ABCD2340')).toBeNull(); // 0 is not in the alphabet
    expect(normalizeTvCode('ABCDI345')).toBeNull(); // nor I
    expect(normalizeTvCode(null)).toBeNull();
  });

  it('formats a code in two halves', () => {
    expect(formatTvCode('ABCD2345')).toBe('ABCD 2345');
  });

  it('links to this app and reads back only its own pair links or a bare code', () => {
    const link = tvPairLink(base, 'ABCD2345');
    expect(link).toBe('https://bingo.example/bingo/tv/pair/ABCD2345');
    expect(parseTvScan(link, base)).toBe('ABCD2345');
    expect(parseTvScan(`${link}/`, base)).toBe('ABCD2345');
    expect(parseTvScan('abcd2345', base)).toBe('ABCD2345');
    expect(parseTvScan('https://evil.example/bingo/tv/pair/ABCD2345', base)).toBeNull();
    expect(parseTvScan('https://bingo.example/bingo/join/7K4P', base)).toBeNull();
    expect(parseTvScan('https://bingo.example/bingo/tv/pair/ABCD', base)).toBeNull();
    expect(parseTvScan('x'.repeat(600), base)).toBeNull();
  });
});

describe('oneLineAway', () => {
  const player = (linesCompleted: number, quit = false): TvPlayer => ({
    userId: 'a', displayName: 'A', ready: true, connected: true, away: false, linesCompleted, quit, guest: false, bot: null,
  });
  const state = (status: TvState['status']) => ({ status }) as TvState;

  it('is four of five lines, in a game still being played, by someone still in it', () => {
    expect(oneLineAway(state('in_progress'), player(4))).toBeTrue();
    expect(oneLineAway(state('in_progress'), player(3))).toBeFalse();
    expect(oneLineAway(state('in_progress'), player(4, true))).toBeFalse();
    expect(oneLineAway(state('finished'), player(4))).toBeFalse();
  });

  it('is five of six lines on a 6x6 board', () => {
    const six = { status: 'in_progress', settings: { turnSeconds: 30, botSpeed: 'normal', boardSize: 6 } } as TvState;
    expect(oneLineAway(six, player(5))).toBeTrue();
    expect(oneLineAway(six, player(4))).toBeFalse();
  });
});

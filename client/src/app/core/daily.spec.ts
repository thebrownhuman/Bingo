import { countdownLabel, dailyShareLine, outcomeLabel } from './daily';

describe('daily helpers', () => {
  it('writes the share line', () => {
    expect(dailyShareLine(42, 'won', 17, 5)).toBe('Bingo Daily #42: won in 17 calls 🔥5');
    expect(dailyShareLine(42, 'won', 1, 0)).toBe('Bingo Daily #42: won in 1 call');
    expect(dailyShareLine(7, 'lost', 25, 0)).toBe('Bingo Daily #7: lost');
    expect(dailyShareLine(7, 'left', null, 2)).toBe('Bingo Daily #7: left early 🔥2');
  });

  it('labels an outcome', () => {
    expect(outcomeLabel('won', 17)).toBe('Won in 17');
    expect(outcomeLabel('lost', 25)).toBe('Lost');
    expect(outcomeLabel('left', null)).toBe('Left');
    expect(outcomeLabel('playing', null)).toBe('Playing');
  });

  it('counts down to the next daily', () => {
    expect(countdownLabel((5 * 3600 + 3 * 60 + 9) * 1000)).toBe('5h 03m');
    expect(countdownLabel((12 * 60 + 9) * 1000)).toBe('12m 09s');
    expect(countdownLabel(45_900)).toBe('45s');
    expect(countdownLabel(-5)).toBe('0s');
  });
});

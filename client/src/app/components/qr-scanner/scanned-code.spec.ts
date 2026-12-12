import { parseScannedCode } from './scanned-code';

describe('parseScannedCode', () => {
  const base = 'https://play.example/bingo/';

  it('reads our own join links', () => {
    expect(parseScannedCode('https://play.example/bingo/join/7K4P', base)).toBe('7K4P');
    expect(parseScannedCode('https://play.example/bingo/join/7k4p', base)).toBe('7K4P');
    expect(parseScannedCode('  https://play.example/bingo/join/ABCD/  ', base)).toBe('ABCD');
    expect(parseScannedCode('https://play.example/bingo/join/ABCD?utm=x#y', base)).toBe('ABCD');
    expect(parseScannedCode('http://192.168.1.5:8080/bingo/join/ABCD', 'http://192.168.1.5:8080/bingo/')).toBe('ABCD');
  });

  it('accepts a bare room code', () => {
    expect(parseScannedCode('7K4P', base)).toBe('7K4P');
    expect(parseScannedCode(' 7k4p ', base)).toBe('7K4P');
  });

  it('rejects links to other origins', () => {
    for (const other of [
      'https://evil.example/bingo/join/7K4P',
      'http://play.example/bingo/join/7K4P',
      'https://play.example:8443/bingo/join/7K4P',
      'https://play.example.evil.example/bingo/join/7K4P',
    ]) {
      expect(parseScannedCode(other, base)).withContext(other).toBeNull();
    }
  });

  it('rejects other paths on our own origin', () => {
    for (const other of [
      'https://play.example/join/7K4P',
      'https://play.example/bingo/room/7K4P',
      'https://play.example/bingo/join/7K4P/extra',
      'https://play.example/bingo/join/7K4PX',
      'https://play.example/bingo/join/',
      'https://play.example/bingo/join/%2E%2E%2F',
      'https://play.example/bingo/lobby?code=7K4P',
    ]) {
      expect(parseScannedCode(other, base)).withContext(other).toBeNull();
    }
  });

  it('rejects junk', () => {
    for (const junk of [null, undefined, '', '   ', 'ABC', 'ABCDE', 'AB-D', 'hello world', 'javascript:alert(1)', '/join/7K4P', 'join/7K4P', 'WIFI:S:home;T:WPA;P:secret;;', 'x'.repeat(600)]) {
      expect(parseScannedCode(junk, base)).withContext(String(junk)).toBeNull();
    }
  });
});

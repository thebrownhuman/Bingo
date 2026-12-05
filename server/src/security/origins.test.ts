import { describe, expect, it } from 'vitest';
import { isOriginAllowed, parseAllowedOrigins } from './origins';

describe('parseAllowedOrigins', () => {
  it('splits, trims, lowercases and drops trailing slashes and blanks', () => {
    expect(parseAllowedOrigins(' https://A.example/ , http://192.168.1.20:8080,,')).toEqual([
      'https://a.example',
      'http://192.168.1.20:8080',
    ]);
  });

  it('is empty when unset or blank', () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(parseAllowedOrigins('  ')).toEqual([]);
  });
});

describe('isOriginAllowed', () => {
  const allowed = ['https://bingo.example'];

  it('allows requests with no Origin (LAN tools, health checks, same-origin GETs)', () => {
    expect(isOriginAllowed(undefined, 'server:3000', [])).toBe(true);
  });

  it('allows listed origins', () => {
    expect(isOriginAllowed('https://bingo.example', 'server:3000', allowed)).toBe(true);
    expect(isOriginAllowed('https://BINGO.example/', 'server:3000', allowed)).toBe(true);
  });

  it('allows the same hostname whatever the port or scheme (nginx forwards Host without the port)', () => {
    expect(isOriginAllowed('http://192.168.1.20:8080', '192.168.1.20', [])).toBe(true);
    expect(isOriginAllowed('https://play.example', 'play.example', [])).toBe(true);
    expect(isOriginAllowed('http://localhost:4200', 'localhost:3000', [])).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isOriginAllowed('https://evil.example', 'play.example', allowed)).toBe(false);
    expect(isOriginAllowed('https://play.example.evil.example', 'play.example', [])).toBe(false);
    expect(isOriginAllowed('null', 'play.example', [])).toBe(false);
    expect(isOriginAllowed('https://evil.example', undefined, [])).toBe(false);
  });
});

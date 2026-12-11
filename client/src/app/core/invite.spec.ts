import { buildJoinLink, copyText, joinPath, parseJoinCode, safeRedirect, shareOrCopy, ShareNavigator } from './invite';

describe('invite helpers', () => {
  describe('parseJoinCode', () => {
    it('normalizes case and whitespace', () => {
      expect(parseJoinCode(' 7k4p ')).toBe('7K4P');
      expect(parseJoinCode('ABCD')).toBe('ABCD');
    });

    it('rejects anything that cannot be a room code', () => {
      for (const bad of [null, undefined, '', 'ABC', 'ABCDE', 'AB-D', 'AB D', '../x', '<svg']) {
        expect(parseJoinCode(bad)).withContext(String(bad)).toBeNull();
      }
    });
  });

  it('builds the join link under the /bingo/ base path', () => {
    expect(buildJoinLink('https://play.example/bingo/', '7K4P')).toBe('https://play.example/bingo/join/7K4P');
    expect(buildJoinLink('http://192.168.1.5:8080/bingo/', 'ABCD')).toBe('http://192.168.1.5:8080/bingo/join/ABCD');
    expect(joinPath('ABCD')).toBe('/join/ABCD');
  });

  describe('safeRedirect', () => {
    it('keeps in-app paths', () => {
      expect(safeRedirect('/join/7K4P')).toBe('/join/7K4P');
      expect(safeRedirect('/room/ABCD')).toBe('/room/ABCD');
    });

    it('drops external, protocol-relative, login and change-password targets', () => {
      for (const bad of [null, '', 'https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/login', '/login?redirect=/x', '/change-password', '/change-password?redirect=/x', 'join/ABCD']) {
        expect(safeRedirect(bad)).withContext(String(bad)).toBeNull();
      }
    });
  });

  describe('shareOrCopy', () => {
    const data = { title: 't', text: 'x', url: 'https://h/bingo/join/ABCD' };

    it('uses the native share sheet when available', async () => {
      const nav: ShareNavigator = { share: jasmine.createSpy('share').and.resolveTo(), clipboard: { writeText: jasmine.createSpy('w') } };
      expect(await shareOrCopy(data, nav, null)).toBe('shared');
      expect(nav.share).toHaveBeenCalledWith(data);
      expect(nav.clipboard!.writeText).not.toHaveBeenCalled();
    });

    it('treats a dismissed share sheet as cancelled, without copying', async () => {
      const abort = Object.assign(new Error('dismissed'), { name: 'AbortError' });
      const writeText = jasmine.createSpy('w').and.resolveTo();
      const nav: ShareNavigator = { share: () => Promise.reject(abort), clipboard: { writeText } };
      expect(await shareOrCopy(data, nav, null)).toBe('cancelled');
      expect(writeText).not.toHaveBeenCalled();
    });

    it('falls back to copying the link when share fails or is missing', async () => {
      const denied = Object.assign(new Error('no'), { name: 'NotAllowedError' });
      const writeText = jasmine.createSpy('w').and.resolveTo();
      expect(await shareOrCopy(data, { share: () => Promise.reject(denied), clipboard: { writeText } }, null)).toBe('copied');
      expect(await shareOrCopy(data, { clipboard: { writeText } }, null)).toBe('copied');
      expect(await shareOrCopy(data, { share: () => Promise.resolve(), canShare: () => false, clipboard: { writeText } }, null)).toBe('copied');
      expect(writeText).toHaveBeenCalledWith(data.url);
      expect(writeText).toHaveBeenCalledTimes(3);
    });

    it('reports failure when nothing can copy', async () => {
      const nav: ShareNavigator = { clipboard: { writeText: () => Promise.reject(new Error('denied')) } };
      expect(await shareOrCopy(data, nav, null)).toBe('failed');
    });
  });

  it('copyText falls back to execCommand on insecure (no Clipboard API) hosts', async () => {
    const spy = spyOn(document, 'execCommand').and.returnValue(true);
    expect(await copyText('ABCD', {}, document)).toBeTrue();
    expect(spy).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea[readonly]')).toBeNull();
  });
});

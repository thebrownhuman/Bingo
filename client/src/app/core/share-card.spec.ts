import { ShareCardData, ShareCardInput, ShareContext, buildShareCardData, drawShareCard, renderShareCard, shareOrDownload, SHARE_FILE_NAME, SHARE_FONT } from './share-card';

/** 1..25 in order: row 1 (cells 0-4) is complete once 1-5 are called. */
const layout = Array.from({ length: 25 }, (_, i) => i + 1);
const base: ShareCardInput = {
  lang: 'en',
  date: new Date(2026, 11, 16),
  winnerNames: ['Ann'],
  rank: 2,
  playerCount: 4,
  calls: 21,
  teams: false,
  speed: false,
  blind: false,
  layout,
  called: [1, 2, 3, 4, 5, 9],
};

/** A canvas context that records the text it was asked to draw and the fonts it drew it in. */
function recorder() {
  const texts: string[] = [];
  const fonts = new Set<string>();
  const noop = () => undefined;
  const ctx = {
    fillRect: noop, strokeRect: noop, save: noop, restore: noop, beginPath: noop, moveTo: noop, lineTo: noop,
    closePath: noop, fill: noop, stroke: noop, arcTo: noop,
    measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
    fillText: (t: string) => {
      texts.push(t);
      fonts.add(ctx.font);
    },
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'alphabetic',
  } as unknown as ShareContext;
  return { ctx, texts, fonts };
}

describe('share card data', () => {
  it('a pattern game names its shape and highlights the marked pattern cells, not lines', () => {
    const d = buildShareCardData({ ...base, pattern: 'corners', called: [1, 2, 3, 4, 5, 21] });
    expect(d.modeLine).toBe('5x5 · Four corners');
    expect(d.lineCells).toEqual([0, 4, 20]);
    expect(buildShareCardData({ ...base, pattern: 'corners', lang: 'hi' }).modeLine).toBe('5x5 · चारों कोने');
  });

  it('holds the result, the player\'s own place, the calls, the way to play and their board', () => {
    const d = buildShareCardData({ ...base, teams: true, speed: true, blind: true });
    expect(d.title).toBe('Bingo Party');
    expect(d.dateLabel).toContain('2026');
    expect(d.winnersLine).toBe('Winner: Ann');
    expect(d.placeLine).toBe('Your place: 2 of 4');
    expect(d.callsLine).toBe('21 calls');
    expect(d.modeLine).toBe('5x5 · Teams · Speed · Blind');
    expect(d.size).toBe(5);
    expect(d.cells).toEqual(layout);
  });

  it('highlights exactly the cells on completed lines, and marks called numbers', () => {
    const d = buildShareCardData(base);
    expect(d.lineCells).toEqual([0, 1, 2, 3, 4]);
    expect(d.markedCells).toEqual([0, 1, 2, 3, 4, 8]);
  });

  it('knows a 6x6 board, a single call, several winners and nobody finishing', () => {
    const six = Array.from({ length: 36 }, (_, i) => i + 1);
    const d = buildShareCardData({ ...base, layout: six, called: [1, 2, 3, 4, 5, 6], calls: 1, winnerNames: ['Ann', 'Ben'], rank: null });
    expect(d.size).toBe(6);
    expect(d.lineCells).toEqual([0, 1, 2, 3, 4, 5]);
    expect(d.modeLine).toBe('6x6');
    expect(d.callsLine).toBe('1 call');
    expect(d.winnersLine).toBe('Winners: Ann & Ben');
    expect(d.placeLine).toBeNull();
    expect(buildShareCardData({ ...base, winnerNames: [] }).winnersLine).toBe('Nobody finished');
  });

  it('writes the whole card in Hindi when the player chose Hindi', () => {
    const d = buildShareCardData({ ...base, lang: 'hi', winnerNames: ['Ann', 'Ben'], teams: true, speed: true, blind: true });
    expect(d.winnersLine).toBe('विजेता: Ann और Ben');
    expect(d.placeLine).toBe('आपकी जगह: 4 में से 2');
    expect(d.callsLine).toBe('21 कॉल');
    expect(d.modeLine).toBe('5x5 · टीमें · स्पीड · ब्लाइंड');
    expect(d.boardCaption).toBe('मेरा कार्ड');
    expect(d.dateLabel).toMatch(/[\u0900-\u097F]/);
  });

  it('copies only the listed fields: a stray board, God mode swap or suggestion in the input never reaches the data', () => {
    const smuggled = {
      ...base,
      yourSwapLog: [{ a: 7, b: 8, afterCalls: 2 }],
      yourSuggestion: { best: 13, avoid: [14], swap: { a: 1, b: 2, left: 1 } },
      yourReplay: { start: layout.map((n) => 100 + n) },
      yourTeammates: [{ displayName: 'Mallory', layout: layout.map((n) => 200 + n) }],
      players: [{ displayName: 'Mallory', layout: [301] }],
    } as unknown as ShareCardInput;
    const d = buildShareCardData(smuggled);
    expect(Object.keys(d).sort()).toEqual(
      ['boardCaption', 'callsLine', 'cells', 'dateLabel', 'lang', 'lineCells', 'markedCells', 'modeLine', 'placeLine', 'size', 'title', 'winnersLine'].sort(),
    );
    const json = JSON.stringify(d);
    for (const leak of ['Mallory', 'swap', 'Swap', 'suggest', 'avoid', 'replay', '"best"', '201', '301', '101']) expect(json).not.toContain(leak);
  });
});

describe('share card drawing', () => {
  it('draws the title, date, result, place, calls, modes and every number of the player\'s own board', () => {
    const data = buildShareCardData({ ...base, teams: true });
    const { ctx, texts } = recorder();
    drawShareCard(ctx, data);
    for (const line of [data.title, data.dateLabel, data.winnersLine, data.placeLine!, data.callsLine, data.modeLine, data.boardCaption]) expect(texts).toContain(line);
    expect(texts.filter((t) => /^\d+$/.test(t))).toEqual(layout.map(String));
  });

  it('draws nothing but the data it is given: no other board, no God mode text', () => {
    const data = buildShareCardData(base);
    const { ctx, texts } = recorder();
    drawShareCard(ctx, data);
    const allowed = new Set([data.title, data.dateLabel, data.winnersLine, data.placeLine, data.callsLine, data.modeLine, data.boardCaption, ...layout.map(String)]);
    expect(texts.filter((t) => !allowed.has(t))).toEqual([]);
  });

  it('draws Hindi text in a font stack that reaches a Devanagari system font', () => {
    const data = buildShareCardData({ ...base, lang: 'hi' });
    const { ctx, texts, fonts } = recorder();
    drawShareCard(ctx, data);
    expect(texts.some((t) => /[\u0900-\u097F]/.test(t))).toBeTrue();
    expect(SHARE_FONT).toMatch(/Noto Sans Devanagari/);
    expect(SHARE_FONT).toMatch(/Nirmala UI/);
    expect(SHARE_FONT).toMatch(/system-ui, ?sans-serif$/);
    expect([...fonts].every((f) => f.includes('sans-serif') || f.includes('serif'))).toBeTrue();
  });

  it('shrinks a long result line to fit instead of running off the card', () => {
    const data: ShareCardData = { ...buildShareCardData(base), winnersLine: 'Winners: ' + 'Priyadarshini '.repeat(8) };
    const { ctx, texts } = recorder();
    drawShareCard(ctx, data);
    const drawn = texts.find((t) => t.startsWith('Winners:'))!;
    expect(drawn.length * 8).toBeLessThanOrEqual(1080 - 72 * 2);
  });

  it('renders a PNG blob from a canvas', async () => {
    const data = buildShareCardData(base);
    const { ctx } = recorder();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx,
      toBlob: (cb: (b: Blob | null) => void, type: string) => cb(new Blob(['x'], { type })),
    } as unknown as HTMLCanvasElement;
    const blob = await renderShareCard(data, () => canvas);
    expect(blob.type).toBe('image/png');
    expect([canvas.width, canvas.height]).toEqual([1080, 1620]);
  });

  it('fails when the canvas cannot make a picture', async () => {
    const data = buildShareCardData(base);
    const canvas = { getContext: () => recorder().ctx, toBlob: (cb: (b: Blob | null) => void) => cb(null) } as unknown as HTMLCanvasElement;
    await expectAsync(renderShareCard(data, () => canvas)).toBeRejected();
  });
});

describe('sharing the picture', () => {
  const blob = new Blob(['png'], { type: 'image/png' });

  it('opens the share sheet with the PNG file when the browser shares files, and does not download', async () => {
    const shared: ShareData[] = [];
    const saved: string[] = [];
    const out = await shareOrDownload(blob, 'Bingo Party', {
      navigator: { canShare: () => true, share: (d) => (shared.push(d!), Promise.resolve()) },
      download: (_b, name) => saved.push(name),
    });
    expect(out).toBe('shared');
    expect(saved).toEqual([]);
    expect(shared[0].files![0].name).toBe(SHARE_FILE_NAME);
    expect(shared[0].files![0].type).toBe('image/png');
  });

  it('downloads the PNG when the browser has no share API or cannot share files', async () => {
    for (const nav of [{}, { share: () => Promise.resolve() }, { canShare: () => false, share: () => Promise.resolve() }]) {
      const saved: string[] = [];
      const out = await shareOrDownload(blob, 'Bingo Party', { navigator: nav, download: (_b, name) => saved.push(name) });
      expect(out).toBe('saved');
      expect(saved).toEqual([SHARE_FILE_NAME]);
    }
  });

  it('does nothing more when the player closes the share sheet', async () => {
    const saved: string[] = [];
    const out = await shareOrDownload(blob, 'x', {
      navigator: { canShare: () => true, share: () => Promise.reject(new DOMException('closed', 'AbortError')) },
      download: (_b, name) => saved.push(name),
    });
    expect(out).toBe('cancelled');
    expect(saved).toEqual([]);
  });

  it('falls back to the download when sharing is refused for another reason', async () => {
    const saved: string[] = [];
    const out = await shareOrDownload(blob, 'x', {
      navigator: { canShare: () => true, share: () => Promise.reject(new DOMException('no', 'NotAllowedError')) },
      download: (_b, name) => saved.push(name),
    });
    expect(out).toBe('saved');
    expect(saved).toEqual([SHARE_FILE_NAME]);
  });
});

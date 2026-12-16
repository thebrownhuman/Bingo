import { BoardSize, WinPattern } from './models';
import { patternCells, patternNameKey } from './patterns';
import { boardSizeOfLayout, completedLines } from './game-rules';
import { joinNamesIn, localeOf, translate, translatePlural } from '../i18n/translate';
import { Lang } from '../i18n/types';

/**
 * The result picture a player can share after a game.
 *
 * Privacy by construction: `ShareCardInput` is the only way in and it holds
 * nothing but what the result screen already shows everyone (winners' names,
 * the player's own place, the call count, the room's modes) plus the player's
 * OWN final board and the numbers called. There is no field for another
 * player's board, a teammate's board, a God mode swap or a suggestion, so none
 * of them can reach the drawer. A God mode holder's card is their final board,
 * like anyone's.
 */
export interface ShareCardInput {
  lang: Lang;
  date: Date;
  /** Winner names as the result screen shows them; a teams game gives the winning team(s) instead ("Red team"). */
  winnerNames: string[];
  /** The player's own rank in the final standings, and how many players ended up ranked. Null when not ranked. */
  rank: number | null;
  playerCount: number;
  calls: number;
  teams: boolean;
  speed: boolean;
  blind: boolean;
  /** The room's winning shape (public, like the modes); missing means Classic. */
  pattern?: WinPattern;
  /** The player's own final board and the numbers called. */
  layout: readonly (number | null)[];
  called: readonly number[];
}

/** Exactly what the drawer gets: finished text, and the player's own board with its marks. */
export interface ShareCardData {
  lang: Lang;
  title: string;
  dateLabel: string;
  /** "Winner: Ann", "Winners: Ann & Ben", or that nobody finished. */
  winnersLine: string;
  /** "Your place: 2 of 4", or null when the player has no rank. */
  placeLine: string | null;
  callsLine: string;
  /** "5x5 · Teams · Speed · Blind · Four corners": the board size, each mode that was on, then a pattern. */
  modeLine: string;
  boardCaption: string;
  size: BoardSize;
  cells: (number | null)[];
  /** Board cell indexes whose number was called. */
  markedCells: number[];
  /** Board cell indexes on a completed line (in a pattern game: the pattern's marked cells): drawn highlighted. */
  lineCells: number[];
}

export const SHARE_CARD_WIDTH = 1080;
export const SHARE_CARD_HEIGHT = 1620;
export const SHARE_FILE_NAME = 'bingo-party-result.png';

/**
 * The page's own fonts first, then the system's, with Devanagari-capable faces
 * before the generic fallback (the bundled fonts are Latin only).
 */
export const SHARE_FONT = '"Figtree","Segoe UI Variable Text","Segoe UI","Noto Sans Devanagari","Nirmala UI","Mangal","Kohinoor Devanagari",-apple-system,BlinkMacSystemFont,system-ui,sans-serif';
export const SHARE_FONT_DISPLAY = '"Fraunces","Iowan Old Style","Palatino Linotype","Noto Serif Devanagari","Nirmala UI","Mangal",Georgia,serif';

export function buildShareCardData(input: ShareCardInput): ShareCardData {
  const { lang } = input;
  const size = boardSizeOfLayout(input.layout);
  const names = input.winnerNames;
  const winnersLine = !names.length
    ? translate(lang, 'share.noWinner')
    : translate(lang, names.length > 1 ? 'share.winners' : 'share.winner', { names: joinNamesIn(lang, names) });
  const modes = [`${size}x${size}`];
  if (input.teams) modes.push(translate(lang, 'gn.teams'));
  if (input.speed) modes.push(translate(lang, 'gn.speed'));
  if (input.blind) modes.push(translate(lang, 'gn.blind'));
  const pattern = input.pattern ?? 'classic';
  if (pattern !== 'classic') modes.push(translate(lang, patternNameKey(pattern)));
  const called = new Set(input.called);
  const cells = [...input.layout];
  const lineCells = new Set(
    pattern === 'classic'
      ? completedLines(input.layout, input.called).flatMap((line) => line.cells)
      : patternCells(pattern, size).filter((i) => { const n = input.layout[i]; return n !== null && n !== undefined && called.has(n); }),
  );
  return {
    lang,
    title: translate(lang, 'share.title'),
    dateLabel: input.date.toLocaleDateString(localeOf(lang), { day: 'numeric', month: 'long', year: 'numeric' }),
    winnersLine,
    placeLine: input.rank === null ? null : translate(lang, 'share.place', { rank: input.rank, total: Math.max(input.playerCount, input.rank) }),
    callsLine: translatePlural(lang, 'share.calls', input.calls),
    modeLine: modes.join(' · '),
    boardCaption: translate(lang, 'share.yourBoard'),
    size,
    cells,
    markedCells: cells.flatMap((n, i) => (n !== null && called.has(n) ? [i] : [])),
    lineCells: [...lineCells].sort((a, b) => a - b),
  };
}

/** The slice of the canvas context the drawer uses (so a test can record the calls). */
export type ShareContext = Pick<
  CanvasRenderingContext2D,
  | 'fillRect' | 'strokeRect' | 'fillText' | 'measureText' | 'save' | 'restore' | 'beginPath' | 'moveTo' | 'lineTo'
  | 'closePath' | 'fill' | 'stroke' | 'arcTo'
> & {
  fillStyle: CanvasRenderingContext2D['fillStyle'];
  strokeStyle: CanvasRenderingContext2D['strokeStyle'];
  lineWidth: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
};

const COLOR = {
  page: '#EFE6D6',
  paper: '#FFFAF1',
  inset: '#F7EEDF',
  ink: '#27211A',
  ink2: '#5D5347',
  line: '#D9CBB3',
  called: '#EBD9B5',
  win: '#2E6A4E',
  winInk: '#FFFFFF',
};

function roundRect(ctx: ShareContext, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draws `text` on one line, shrinking the font until it fits `maxWidth` (never below `minPx`), then cutting with an ellipsis. */
function fitText(ctx: ShareContext, text: string, x: number, y: number, maxWidth: number, weight: number, px: number, family: string, minPx = 24): void {
  let size = px;
  ctx.font = `${weight} ${size}px ${family}`;
  while (size > minPx && ctx.measureText(text).width > maxWidth) {
    size -= 2;
    ctx.font = `${weight} ${size}px ${family}`;
  }
  let out = text;
  if (ctx.measureText(out).width > maxWidth) {
    while (out.length > 1 && ctx.measureText(`${out.trimEnd()}…`).width > maxWidth) out = out.slice(0, -1);
    out = `${out.trimEnd()}…`;
  }
  ctx.fillText(out, x, y, maxWidth);
}

/** Paints the whole card. Reads only `data`. */
export function drawShareCard(ctx: ShareContext, data: ShareCardData, width = SHARE_CARD_WIDTH, height = SHARE_CARD_HEIGHT): void {
  const pad = 72;
  const inner = width - pad * 2;
  ctx.save();
  ctx.fillStyle = COLOR.page;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = COLOR.paper;
  roundRect(ctx, 28, 28, width - 56, height - 56, 36);
  ctx.fill();
  ctx.strokeStyle = COLOR.ink;
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = COLOR.ink;
  fitText(ctx, data.title, pad, 150, inner, 700, 84, SHARE_FONT_DISPLAY);
  ctx.fillStyle = COLOR.ink2;
  fitText(ctx, data.dateLabel, pad, 208, inner, 600, 38, SHARE_FONT);

  ctx.fillStyle = COLOR.ink;
  fitText(ctx, data.winnersLine, pad, 322, inner, 700, 62, SHARE_FONT);
  if (data.placeLine) {
    ctx.fillStyle = COLOR.ink2;
    fitText(ctx, data.placeLine, pad, 394, inner, 600, 46, SHARE_FONT);
  }

  // Facts row: calls, then size and modes.
  const factsY = 440;
  ctx.fillStyle = COLOR.inset;
  roundRect(ctx, pad, factsY, inner, 88, 22);
  ctx.fill();
  ctx.strokeStyle = COLOR.line;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = COLOR.ink;
  ctx.textAlign = 'left';
  fitText(ctx, data.callsLine, pad + 32, factsY + 58, inner / 3 - 40, 700, 38, SHARE_FONT, 22);
  ctx.textAlign = 'right';
  fitText(ctx, data.modeLine, pad + inner - 32, factsY + 58, (inner * 2) / 3 - 60, 700, 38, SHARE_FONT, 22);

  // The player's own board.
  ctx.textAlign = 'left';
  ctx.fillStyle = COLOR.ink2;
  fitText(ctx, data.boardCaption, pad, 596, inner, 700, 38, SHARE_FONT);
  const n = data.size;
  const gap = n === 6 ? 10 : 12;
  const cell = Math.floor((inner - gap * (n - 1)) / n);
  const top = 628;
  const marked = new Set(data.markedCells);
  const onLine = new Set(data.lineCells);
  ctx.textAlign = 'center';
  data.cells.forEach((value, i) => {
    const x = pad + (i % n) * (cell + gap);
    const y = top + Math.floor(i / n) * (cell + gap);
    const win = onLine.has(i);
    ctx.fillStyle = win ? COLOR.win : marked.has(i) ? COLOR.called : COLOR.inset;
    roundRect(ctx, x, y, cell, cell, 18);
    ctx.fill();
    ctx.strokeStyle = win ? COLOR.ink : COLOR.line;
    ctx.lineWidth = win ? 4 : 3;
    ctx.stroke();
    if (value === null) return;
    ctx.fillStyle = win ? COLOR.winInk : COLOR.ink;
    ctx.font = `800 ${Math.round(cell * 0.46)}px ${SHARE_FONT}`;
    ctx.fillText(String(value), x + cell / 2, y + cell * 0.66, cell - 8);
  });
  ctx.restore();
}

/** A canvas context pair for the card, from the page. Split out so a test can swap it. */
export type CanvasFactory = () => HTMLCanvasElement;

/** Makes the PNG. Waits for the page's fonts first, so the card uses the app's own type when it can. */
export async function renderShareCard(data: ShareCardData, makeCanvas: CanvasFactory = () => document.createElement('canvas')): Promise<Blob> {
  try {
    await Promise.all([document.fonts.load(`700 40px ${SHARE_FONT}`), document.fonts.load(`700 40px ${SHARE_FONT_DISPLAY}`)]);
  } catch {
    // No font API, or a font that would not load: the system stack still draws everything.
  }
  const canvas = makeCanvas();
  canvas.width = SHARE_CARD_WIDTH;
  canvas.height = SHARE_CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  drawShareCard(ctx, data);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/png'));
}

/** The browser parts `shareOrDownload` uses, so a test can stand in for them. */
export interface ShareEnv {
  navigator: Pick<Navigator, 'canShare' | 'share'> | Partial<Pick<Navigator, 'canShare' | 'share'>>;
  /** Saves the file: the download fallback. */
  download(blob: Blob, fileName: string): void;
}

export type ShareOutcome = 'shared' | 'saved' | 'cancelled';

/** Opens the share sheet with the picture where the browser can share files; otherwise downloads it. Nothing is uploaded. */
export async function shareOrDownload(blob: Blob, title: string, env: ShareEnv): Promise<ShareOutcome> {
  const file = new File([blob], SHARE_FILE_NAME, { type: 'image/png' });
  const nav = env.navigator;
  if (typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], title });
      return 'shared';
    } catch (err) {
      // The player closed the sheet: nothing to report, and no surprise download.
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      // Any other refusal (permission, not allowed without a tap): fall back to the download.
    }
  }
  env.download(blob, SHARE_FILE_NAME);
  return 'saved';
}

/** Saves a blob through a temporary link; the object URL is released at once. */
export function downloadBlob(blob: Blob, fileName: string, doc: Document = document): void {
  const url = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Generates the home-screen / manifest icons and the favicon from one simple
// mark: a red BINGO ball with a white "B", tilted like the red ball in the
// lobby header, with the Tabletop dark edge and the "lift" shadow under it.
//
// The mark is plain geometry (circles and rectangles), so this script can
// write it both as SVG (public/icons/icon.svg) and as PNG/ICO, rasterised
// right here with 4x4 supersampling. No downloads, no image libraries.
//
//   public/icons/icon.svg               mark on a transparent background (favicon)
//   public/icons/icon-{192,512}.png     "any" icons, cream background
//   public/icons/icon-maskable-{192,512}.png  mark inside the 80% safe zone
//   public/icons/icon-180.png           apple-touch-icon (opaque; iOS rounds it)
//   public/favicon.ico                  16/32/48 px, transparent background
//
// Run: node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Tabletop tokens (src/styles/tokens.css, light theme).
const BG = '#EFE6D6';
const EDGE = '#27211A';
const RED = '#C8371F';
const WHITE = '#FFFFFF';

const TILT_DEG = -8;
const EDGE_W = 0.09; // edge ring, as a share of the ball's outer radius
const LIFT = 0.13; // shadow offset, as a share of the ball's outer radius

// The "B", in units of the ball's outer radius, centred on the ball before
// the tilt. Each bowl is a rectangle plus a circle on its right; the counters
// (holes) are the same shapes inset by the stroke, painted red on top.
const T = 0.18; // stroke
const X0 = -0.34; // left edge of the stem
const Y0 = -0.48; // top
const Y1 = 0.48; // bottom
const YM = -0.04; // middle bar centre (a bit high: the lower bowl is bigger)
const TOP = bowl(Y0, YM + T / 2, 0.24);
const BOT = bowl(YM - T / 2, Y1, 0.32);

function bowl(top, bottom, right) {
  const r = (bottom - top) / 2;
  return { top, bottom, r, cx: right - r, cy: top + r };
}

/** The letter as painted shapes, in ball units. */
function letter() {
  const shapes = [{ kind: 'rect', x: X0, y: Y0, w: T, h: Y1 - Y0, fill: WHITE }];
  for (const b of [TOP, BOT]) {
    shapes.push({ kind: 'rect', x: X0, y: b.top, w: b.cx - X0, h: b.bottom - b.top, fill: WHITE });
    shapes.push({ kind: 'circle', cx: b.cx, cy: b.cy, r: b.r, fill: WHITE });
  }
  for (const b of [TOP, BOT]) {
    shapes.push({ kind: 'rect', x: X0 + T, y: b.top + T, w: b.cx - X0 - T, h: b.bottom - b.top - 2 * T, fill: RED });
    shapes.push({ kind: 'circle', cx: b.cx, cy: b.cy, r: b.r - T, fill: RED });
  }
  return shapes;
}

/**
 * The whole icon on a 100x100 canvas. `radius` is the ball's outer radius;
 * the ball sits a little high so the ball plus its shadow is centred.
 */
function mark({ radius, background }) {
  const cx = 50;
  const cy = 50 - (LIFT * radius) / 2;
  return {
    background,
    ball: { cx, cy, radius },
    shapes: [
      { kind: 'circle', cx, cy: cy + LIFT * radius, r: radius, fill: EDGE },
      { kind: 'circle', cx, cy, r: radius, fill: EDGE },
      { kind: 'circle', cx, cy, r: radius * (1 - EDGE_W), fill: RED },
    ],
    letter: letter(),
  };
}

// ---- SVG -------------------------------------------------------------------

const n = (v) => Number(v.toFixed(4));

function svgShape(s) {
  return s.kind === 'circle'
    ? `<circle cx="${n(s.cx)}" cy="${n(s.cy)}" r="${n(s.r)}" fill="${s.fill}"/>`
    : `<rect x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}" fill="${s.fill}"/>`;
}

function svg(m) {
  const { cx, cy, radius } = m.ball;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    m.background ? `<rect width="100" height="100" fill="${m.background}"/>` : '',
    ...m.shapes.map(svgShape),
    `<g transform="translate(${n(cx)} ${n(cy)}) rotate(${TILT_DEG}) scale(${n(radius)})">`,
    ...m.letter.map(svgShape),
    '</g>',
    '</svg>',
    '',
  ]
    .filter((line) => line !== '')
    .join('\n') + '\n';
}

// ---- Raster ----------------------------------------------------------------

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function inside(s, x, y) {
  if (s.kind === 'circle') return (x - s.cx) ** 2 + (y - s.cy) ** 2 <= s.r ** 2;
  return x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h;
}

/** RGBA pixels for the mark at `size` px, 4x4 samples per pixel. */
function raster(m, size) {
  const SS = 4;
  const { cx, cy, radius } = m.ball;
  const a = (-TILT_DEG * Math.PI) / 180; // undo the tilt to test the letter
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const bg = m.background ? rgb(m.background) : null;
  const shapes = m.shapes.map((s) => ({ ...s, rgb: rgb(s.fill) }));
  const letterShapes = m.letter.map((s) => ({ ...s, rgb: rgb(s.fill) }));
  const out = Buffer.alloc(size * size * 4);

  const sample = (x, y) => {
    // Letter first (it is painted last), then the ball layers top-down.
    const dx = (x - cx) / radius;
    const dy = (y - cy) / radius;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    if (dx * dx + dy * dy <= (1 - EDGE_W) ** 2) {
      for (let i = letterShapes.length - 1; i >= 0; i--) {
        if (inside(letterShapes[i], lx, ly)) return letterShapes[i].rgb;
      }
    }
    for (let i = shapes.length - 1; i >= 0; i--) {
      if (inside(shapes[i], x, y)) return shapes[i].rgb;
    }
    return bg;
  };

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let alpha = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = ((px + (sx + 0.5) / SS) / size) * 100;
          const y = ((py + (sy + 0.5) / SS) / size) * 100;
          const c = sample(x, y);
          if (!c) continue;
          r += c[0];
          g += c[1];
          b += c[2];
          alpha++;
        }
      }
      const o = (py * size + px) * 4;
      if (alpha) {
        out[o] = Math.round(r / alpha);
        out[o + 1] = Math.round(g / alpha);
        out[o + 2] = Math.round(b / alpha);
      }
      out[o + 3] = Math.round((alpha / (SS * SS)) * 255);
    }
  }
  return out;
}

// ---- PNG / ICO encoding ----------------------------------------------------

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc(size * (stride + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** An .ico holding PNG images (supported by every current browser). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

// ---- Output ----------------------------------------------------------------

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const icons = join(root, 'icons');
mkdirSync(icons, { recursive: true });

// Full-bleed cream square, the ball filling most of it.
const plain = mark({ radius: 40, background: BG });
// Ball plus shadow within the maskable safe zone (a circle of radius 40 at the centre).
const maskable = mark({ radius: 31, background: BG });
// Transparent background for the browser tab.
const bare = mark({ radius: 44, background: null });

const write = (file, data) => writeFileSync(join(root, file), data);
write('icons/icon.svg', svg(bare));
for (const size of [192, 512]) {
  write(`icons/icon-${size}.png`, png(size, raster(plain, size)));
  write(`icons/icon-maskable-${size}.png`, png(size, raster(maskable, size)));
}
write('icons/icon-180.png', png(180, raster(plain, 180)));
write('favicon.ico', ico([16, 32, 48].map((size) => ({ size, data: png(size, raster(bare, size)) }))));
console.log('icons written to', root);

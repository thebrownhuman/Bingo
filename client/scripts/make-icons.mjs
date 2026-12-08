// Generates the web-app-manifest / home-screen icons (public/icons/*.png):
// a 5x5 bingo board on the brand red, with a diagonal "line" marked. Kept
// inside the maskable safe zone (centre 80%) so Android's mask never clips it.
// Run: node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RED = [0xff, 0x3b, 0x30];
const WHITE = [0xff, 0xff, 0xff];
const DARK = [0x7a, 0x00, 0x00];

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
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

function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel(x, y);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function board(size) {
  const area = size * 0.6; // board side, well inside the 80% safe zone
  const origin = (size - area) / 2;
  const gap = area * 0.06;
  const cell = (area - gap * 4) / 5;
  const radius = cell * 0.2;
  return (x, y) => {
    const lx = x + 0.5 - origin;
    const ly = y + 0.5 - origin;
    if (lx < 0 || ly < 0 || lx >= area || ly >= area) return RED;
    const col = Math.floor(lx / (cell + gap));
    const row = Math.floor(ly / (cell + gap));
    const cx = lx - col * (cell + gap);
    const cy = ly - row * (cell + gap);
    if (cx > cell || cy > cell) return RED;
    // Rounded corners.
    const dx = Math.max(radius - cx, cx - (cell - radius), 0);
    const dy = Math.max(radius - cy, cy - (cell - radius), 0);
    if (dx * dx + dy * dy > radius * radius) return RED;
    return row === col ? DARK : WHITE;
  };
}

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(out, { recursive: true });
for (const size of [180, 192, 512]) {
  writeFileSync(join(out, `icon-${size}.png`), png(size, board(size)));
}
console.log('icons written to', out);

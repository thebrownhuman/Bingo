#!/usr/bin/env node
// Computes CSP sha256 hashes for every inline <script> body and inline event
// handler (onload="...") in a BUILT index.html, and writes an nginx snippet
// that sets the Content-Security-Policy header.
//
// Why build-time: Angular's production build rewrites index.html (critical-CSS
// inlining adds `onload="this.media='all'"` to stylesheet links), so the hash
// must come from the built file, not src/index.html. The client Dockerfile runs
// this right after `ng build`, so editing the inline theme script in
// src/index.html can never silently break the CSP.
//
// Usage:
//   node scripts/csp-hashes.mjs dist/client/browser/index.html            # print hashes + header
//   node scripts/csp-hashes.mjs dist/client/browser/index.html out.conf   # also write nginx snippet
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [, , input, output] = process.argv;
if (!input) {
  console.error('usage: csp-hashes.mjs <built index.html> [nginx snippet out]');
  process.exit(2);
}

// The HTML parser normalizes CRLF/CR to LF before the browser hashes an inline
// script, so do the same — a Windows checkout (core.autocrlf) has CRLF here.
const html = readFileSync(input, 'utf8').replace(/\r\n?/g, '\n');
const sha = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

// Inline <script> elements without a src attribute: hash the exact body text.
const scriptHashes = new Set();
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  if (/\bsrc\s*=/i.test(m[1])) continue;
  scriptHashes.add(sha(m[2]));
}

// Inline event handlers (need 'unsafe-hashes' to be matched by hash).
const handlerHashes = new Set();
for (const m of html.matchAll(/\son[a-z]+\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
  handlerHashes.add(sha(m[2] ?? m[3]));
}

const scriptSrc = ["'self'", ...scriptHashes];
if (handlerHashes.size) scriptSrc.push("'unsafe-hashes'", ...handlerHashes);

const policy = [
  "default-src 'self'",
  `script-src ${scriptSrc.join(' ')}`,
  // Angular inlines critical CSS and components bind a few style attributes (--c, --p).
  "style-src 'self' 'unsafe-inline'",
  // Fonts are self-hosted under /bingo/fonts/.
  "font-src 'self'",
  "img-src 'self' data:",
  // 'self' covers same-origin ws:/wss: for Socket.IO in current browsers (CSP3).
  "connect-src 'self'",
  "media-src 'self' data: blob:",
  // The service worker (sw.js, which loads ngsw-worker.js) and the web app manifest, same origin only.
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

console.log(`inline scripts:  ${[...scriptHashes].join(' ') || '(none)'}`);
console.log(`inline handlers: ${[...handlerHashes].join(' ') || '(none)'}`);
console.log(`\nContent-Security-Policy: ${policy}`);

if (output) {
  writeFileSync(
    output,
    `# GENERATED at image build by client/scripts/csp-hashes.mjs from the built index.html.\n` +
      `add_header Content-Security-Policy "${policy}" always;\n`,
  );
}

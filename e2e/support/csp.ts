import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';

/** The script the client image runs at build to write its nginx CSP header. */
const CSP_SCRIPT = path.join(__dirname, '..', '..', 'client', 'scripts', 'csp-hashes.mjs');
const PREFIX = 'Content-Security-Policy: ';

/** The production policy for this page, from the same script the client image uses (hashes included). */
function policyFor(html: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'bingo-csp-'));
  try {
    const file = path.join(dir, 'index.html');
    writeFileSync(file, html);
    const out = execFileSync(process.execPath, [CSP_SCRIPT, file], { encoding: 'utf8' });
    const line = out.split(/\r?\n/).find((l) => l.startsWith(PREFIX));
    if (!line) throw new Error(`csp-hashes.mjs printed no policy:\n${out}`);
    return line.slice(PREFIX.length).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Serves this context's pages with the production Content-Security-Policy.
 * The e2e web server is `ng serve`, which sends none, so without this a CSP
 * regression (say a library starting a blob: worker) would only show in prod.
 * Takes effect from the next page load.
 */
export async function enforceProductionCsp(context: BrowserContext): Promise<void> {
  // A page Playwright fulfils has no server address, so Chrome's Local Network
  // Access check treats it as public and blocks its sockets to localhost.
  await context.grantPermissions(['local-network-access']);
  await context.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    const body = await response.text();
    const headers: Record<string, string> = { ...response.headers(), 'content-security-policy': policyFor(body) };
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({ response, body, headers });
  });
}

/** Starts collecting the CSP violations this page reports in its console. */
export function cspViolations(page: Page): string[] {
  const seen: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) seen.push(msg.text());
  });
  return seen;
}

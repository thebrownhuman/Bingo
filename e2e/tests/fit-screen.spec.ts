import type { Page, TestInfo } from '@playwright/test';
import { adminState } from '../support/api';
import { ADMIN_FOR_PROJECT } from '../support/env';
import { expect, signIn, test, type Player } from '../support/fixtures';
import { autoStart, callNumber, confirmButton, gatherParty, latestCall, markReady, startGame, turnBanner, turnHolder } from '../support/game';

/*
 * The play screen fits the window: while a game is on, nothing in the room
 * scrolls (not the page, not the app's main area, not any inner box), every
 * board cell is on screen with nothing laid over it, and the turn, the latest
 * call, the players strip and the reactions button stay in view. Checked for
 * every role (player, host, God mode with its hint, someone who quit) in a
 * full 8-player room with a long call history, across phone, tablet and
 * desktop sizes in both orientations, including the area Safari leaves with
 * its toolbars showing. One screenshot per size lands in test-results.
 */

const VIEWPORTS = [
  // Full screen (the installed app uses the whole height).
  [320, 568],
  [375, 667],
  [390, 844],
  [393, 852],
  [430, 932],
  // What Safari leaves visible with its toolbars: SE, iPhone 14, Pro Max, landscape.
  [375, 553],
  [390, 664],
  [430, 740],
  [844, 340],
  [568, 320],
  [667, 375],
  [844, 390],
  [932, 430],
  [768, 1024],
  [1024, 768],
  [1280, 720],
  // Wide but short desktop windows.
  [1280, 600],
  [900, 600],
  [1440, 900],
] as const;

/** Smallest comfortable tap target for a board cell someone still plays on. */
const MIN_CELL_PX = 44;
/**
 * The same for a 6x6 board: six cells share the width five get on 5x5, so the
 * smallest windows (320 wide, or Safari's short visible areas) give them
 * about 5/6 of the 5x5 size.
 */
const MIN_CELL_PX_6 = 36;

interface Cell {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  /** What sits on top at the cell's centre, when it isn't the cell itself. */
  coveredBy: string | null;
}

interface Fit {
  innerH: number;
  innerW: number;
  docH: number;
  docW: number;
  /** Boxes that scroll: every one is a failure, except sideways in the players strip and the recent-calls row. */
  scrollers: string[];
  cells: Cell[];
}

function measure(page: Page): Promise<Fit> {
  return page.evaluate(() => {
    const name = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${Array.from(el.classList).join('.')}`;
    const scrollers: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const css = getComputedStyle(el);
      const scrollsY = /auto|scroll/.test(css.overflowY) && el.scrollHeight > el.clientHeight + 1;
      const sideways = el.matches('.players, .hist');
      const scrollsX = !sideways && /auto|scroll/.test(css.overflowX) && el.scrollWidth > el.clientWidth + 1;
      if (scrollsY) scrollers.push(`${name(el)} down by ${el.scrollHeight - el.clientHeight}px`);
      if (scrollsX) scrollers.push(`${name(el)} sideways by ${el.scrollWidth - el.clientWidth}px`);
    }
    const doc = document.scrollingElement!;
    return {
      innerH: window.innerHeight,
      innerW: window.innerWidth,
      docH: doc.scrollHeight,
      docW: doc.scrollWidth,
      scrollers,
      cells: Array.from(document.querySelectorAll('.board[role="grid"] .cell')).map((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        // A notice toast is short-lived and not part of the layout.
        const covered = !hit || (!el.contains(hit) && !hit.closest('.toasts'));
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, coveredBy: covered ? (hit ? name(hit) : 'nothing') : null };
      }),
    };
  });
}

/**
 * Sizes the window to every viewport in turn and checks the screen fits.
 * `plays`: the player can still tap their board, so cells must stay tap-sized.
 */
async function expectFits(page: Page, who: string, plays: boolean, testInfo: TestInfo, screenshot = false, size: 5 | 6 = 5): Promise<void> {
  const minCell = size === 6 ? MIN_CELL_PX_6 : MIN_CELL_PX;
  for (const [width, height] of VIEWPORTS) {
    const at = `${who} at ${width}x${height}`;
    await page.setViewportSize({ width, height });
    await expect(async () => {
      const fit = await measure(page);
      expect(fit.innerW, `${at}: window width`).toBe(width);
      expect(fit.docH, `${at}: page scrolls down`).toBeLessThanOrEqual(fit.innerH);
      expect(fit.docW, `${at}: page scrolls sideways`).toBeLessThanOrEqual(fit.innerW);
      expect(fit.scrollers, `${at}: boxes that scroll`).toEqual([]);
      expect(fit.cells, `${at}: board cells`).toHaveLength(size * size);
      for (const [i, c] of fit.cells.entries()) {
        const inside = c.left >= 0 && c.top >= 0 && c.right <= fit.innerW + 0.5 && c.bottom <= fit.innerH + 0.5;
        expect(inside, `${at}: cell ${i} on screen (${JSON.stringify(c)})`).toBe(true);
        expect(c.coveredBy, `${at}: cell ${i} covered`).toBeNull();
        if (plays) expect(c.width, `${at}: cell ${i} tap size`).toBeGreaterThanOrEqual(minCell);
      }
    }).toPass({ timeout: 5000, intervals: [100, 250, 500] });
    await expect(turnBanner(page), `${at}: turn banner`).toBeInViewport({ ratio: 1 });
    await expect(latestCall(page), `${at}: latest call`).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('list', { name: 'Players' }), `${at}: players strip`).toBeInViewport({ ratio: 1 });
    // Someone who quit can't react, so they get no button.
    const react = page.getByRole('button', { name: 'Send a reaction' });
    if (plays) await expect(react, `${at}: reactions button`).toBeInViewport({ ratio: 1 });
    else await expect(react).toHaveCount(0);
    if (screenshot) await page.screenshot({ path: testInfo.outputPath(`fit-${who}-${width}x${height}.png`) });
  }
}

/**
 * The setup screen on a phone: back, room code, seat count, invite, reactions
 * and the menu all fit side by side in the top bar, and nothing on the page
 * sticks out sideways (the page itself may scroll down).
 */
async function expectSetupFits(page: Page, who: string, testInfo: TestInfo, [width, height] = [320, 568]): Promise<void> {
  await page.setViewportSize({ width, height });
  const at = `${who} setup at ${width}x${height}`;
  await expect(page.getByRole('button', { name: 'Send a reaction' }), `${at}: reactions button`).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath(`fit-setup-${who}-${width}x${height}.png`) });
  const bar = await page.evaluate(() => {
    const header = document.querySelector('header.topbar')!;
    // Each part of the bar; reactions and the menu are components, so take their buttons.
    const parts = Array.from(header.children)
      .flatMap((el) => (el.tagName.startsWith('APP-') ? Array.from(el.querySelectorAll(':scope > button')) : [el]))
      .filter((el) => !el.classList.contains('spacer') && el.getBoundingClientRect().width > 0)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { name: el.className || el.tagName, left: r.left, right: r.right };
      });
    // The room code fits whatever it is: this room's, and the widest ones the server can draw.
    const code = header.querySelector<HTMLElement>('.room-id b')!;
    const own = Array.from(code.childNodes);
    const cut = () => code.scrollWidth > code.clientWidth || code.getBoundingClientRect().right > code.parentElement!.getBoundingClientRect().right + 0.5;
    let codeClipped: string | false = false;
    for (const text of [code.textContent!, 'WWWW', 'MMMM', 'WMWM']) {
      code.replaceChildren(document.createTextNode(text));
      if (!codeClipped && cut()) codeClipped = `${text} ${code.scrollWidth} in ${code.parentElement!.getBoundingClientRect().width}`;
    }
    code.replaceChildren(...own);
    // Anything in the page wider than the window, or cut off inside its own box.
    const wide = Array.from(document.querySelectorAll<HTMLElement>('main *'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || getComputedStyle(el).visibility === 'hidden') return false;
        // Screen-reader-only text (.vh) is a clipped 1 px box on purpose.
        if (el.closest('.vh')) return false;
        const clipsX = ['hidden', 'clip'].includes(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1;
        return r.left < -0.5 || r.right > window.innerWidth + 0.5 || clipsX;
      })
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).trim().replace(/\s+/g, '.')}`);
    return { innerW: window.innerWidth, docW: document.scrollingElement!.scrollWidth, parts, wide, codeClipped };
  });
  expect(bar.docW, `${at}: page scrolls sideways`).toBeLessThanOrEqual(bar.innerW);
  expect(bar.wide, `${at}: sticks out sideways`).toEqual([]);
  expect(bar.codeClipped, `${at}: room code cut off (${bar.codeClipped})`).toBe(false);
  for (const [i, part] of bar.parts.entries()) {
    expect(part.left >= 0 && part.right <= bar.innerW + 0.5, `${at}: ${part.name} on screen`).toBe(true);
    if (i > 0) expect(part.left, `${at}: ${part.name} overlaps ${bar.parts[i - 1].name}`).toBeGreaterThanOrEqual(bar.parts[i - 1].right - 0.5);
  }
}

/** Calls `count` numbers: whoever holds the turn calls the first open number on their board. */
async function fillHistory(everyone: Player[], count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const holder = await turnHolder(everyone);
    const label = await holder.page.locator('.board .cell.is-open').first().getAttribute('aria-label');
    await callNumber(holder, Number(label!.replace('Call ', '')));
  }
}

/**
 * Shows `player` the screen of someone who quit and is watching. A real quit
 * takes that tab to the lobby and the server refuses a rejoin, so the view
 * only shows on the quitter's other device; here the game state their app
 * receives marks them quit instead, which is all the client goes on.
 */
async function watchAsQuitter(player: Player): Promise<Page> {
  const markQuit = (frame: string): string => {
    const m = /^(4[23]\d*)(\[.*)$/s.exec(frame);
    if (!m) return frame;
    const payload = JSON.parse(m[2]);
    let changed = false;
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const rec = node as { players?: Array<{ userId: string; quit?: boolean }>; currentTurnUserId?: string | null };
      const seats = Array.isArray(rec.players) ? rec.players : [];
      for (const p of seats) {
        if (p.userId === player.user.id) [p.quit, changed] = [true, true];
      }
      // Someone who quit never holds the turn: the server skips them.
      if (seats.length && rec.currentTurnUserId === player.user.id) {
        rec.currentTurnUserId = seats.find((p) => p.userId !== player.user.id)?.userId ?? null;
        changed = true;
      }
      Object.values(node).forEach(walk);
    };
    walk(payload);
    return changed ? m[1] + JSON.stringify(payload) : frame;
  };
  const { page } = player;
  await page.routeWebSocket(/socket\.io/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => ws.send(typeof msg === 'string' ? markQuit(msg) : msg));
  });
  await page.reload();
  await expect(page.locator('.game__quit')).toContainText("You quit this game, so you're watching.");
  await expect(turnBanner(page)).not.toContainText('Your turn');
  return page;
}

test('the play screen fits every window without scrolling, for every role', async ({ players, newGuest }, testInfo) => {
  test.setTimeout(300_000);
  const everyone = await players(8);
  const [ava, ben, cleo] = everyone;

  // Ava gets God mode, so her screen shows the options button and, when on, the swap hint.
  const admin = await newGuest();
  await admin.page.goto('login');
  await signIn(admin.page, adminState(ADMIN_FOR_PROJECT[testInfo.project.name]));
  await expect(admin.page).toHaveURL(/\/lobby$/);
  const avaSwitch = admin.page
    .locator('.lobby__admin li.prow')
    .filter({ hasText: ava.user.username })
    .getByRole('switch', { name: 'God mode for Ava' });
  await avaSwitch.click();
  await expect(avaSwitch).toBeChecked();
  await admin.context.close();

  // A full room: eight players, all ready with their dealt boards.
  await gatherParty(ava, everyone.slice(1), 8);
  await expectSetupFits(ben.page, 'player', testInfo);
  await expectSetupFits(ava.page, 'host', testInfo);
  for (const p of everyone) await markReady(p.page);
  await startGame(ava, everyone);

  // A long call history, so the recent-calls row is full.
  await fillHistory(everyone, 9);

  // Cleo watches as someone who quit (see watchAsQuitter).
  const watching = await watchAsQuitter(cleo);

  await expectFits(ben.page, 'player', true, testInfo, true);
  await expectFits(ava.page, 'host', true, testInfo, true);
  await expectFits(watching, 'watching', false, testInfo, true);

  // God mode on with Suggestions: the swap hint sits in the board head, no extra row.
  await ava.page.setViewportSize({ width: 390, height: 844 });
  await ava.page.getByRole('button', { name: 'Game options' }).click();
  await ava.page.getByRole('menuitemcheckbox', { name: 'God mode' }).click();
  await expect(ava.page.locator('.gm-hint')).toHaveText('Tap two numbers to swap');
  await ava.page.getByRole('button', { name: 'Game options' }).click();
  const suggest = ava.page.getByRole('menuitemcheckbox', { name: /Suggestions/ });
  await suggest.click();
  await expect(suggest).toHaveCount(0);
  await expect(ava.page.locator('.gm-hint')).toBeVisible();
  await expectFits(ava.page, 'god-mode', true, testInfo, true);
});

test('a 6x6 board fits every window without scrolling too', async ({ players }, testInfo) => {
  test.setTimeout(240_000);
  const everyone = await players(4);
  const [ava, ben] = everyone;
  await gatherParty(ava, everyone.slice(1));
  const board = ava.page.getByRole('group', { name: 'Board' }).filter({ visible: true });
  await board.getByRole('button', { name: '6 by 6' }).click();
  await expect(board.getByRole('button', { name: '6 by 6' })).toHaveAttribute('aria-pressed', 'true');
  for (const p of everyone) {
    await expect(p.page.locator('.board--setup [data-index]')).toHaveCount(36);
    await markReady(p.page);
  }
  await startGame(ava, everyone);
  await fillHistory(everyone, 9);

  await expectFits(ben.page, 'player-6x6', true, testInfo, true, 6);
  await expectFits(ava.page, 'host-6x6', true, testInfo, true, 6);
});

test('the setup screen fits phones for a host with free seats, Invite everyone online included', async ({ players }, testInfo) => {
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);
  const inviteOnline = ava.page.getByRole('button', { name: 'Invite everyone online' });
  // Arranging the board, then ready: the setup screen swaps layouts. Either
  // way the host can invite everyone online without leaving the screen.
  for (const size of [[320, 568], [390, 664]] as const) {
    await expectSetupFits(ava.page, 'host-open', testInfo, [...size]);
    await inviteOnline.scrollIntoViewIfNeeded();
    await expect(inviteOnline, `host arranging at ${size.join('x')}: invite online`).toBeInViewport({ ratio: 1 });
    await ava.page.screenshot({ path: testInfo.outputPath(`fit-setup-invite-${size.join('x')}.png`) });
  }
  // Not pressed here: it would invite whoever other tests have signed in (invite-online.spec covers pressing it).
  await expect(inviteOnline).toBeEnabled();
  await markReady(ava.page);
  for (const size of [[320, 568], [390, 664]] as const) {
    await expectSetupFits(ava.page, 'host-open-ready', testInfo, [...size]);
    await inviteOnline.scrollIntoViewIfNeeded();
    await expect(inviteOnline, `host ready at ${size.join('x')}: invite online`).toBeInViewport({ ratio: 1 });
  }
});

test('the ready room fits phones while the auto-start countdown runs, for host and player', async ({ players }, testInfo) => {
  const [ava, ben] = await players(2);
  await gatherParty(ava, [ben]);
  await markReady(ava.page);
  for (const size of [[320, 568], [390, 664]] as const) {
    for (const [p, who] of [[ava, 'host-countdown'], [ben, 'player-countdown']] as const) {
      // A fresh 5 s countdown for each check: Ben readies, the check runs, Ben goes back.
      await markReady(ben.page);
      await expectSetupFits(p.page, who, testInfo, [...size]);
      // Like Invite everyone online: the room may scroll to it, but it is whole once there.
      await autoStart(p.page).scrollIntoViewIfNeeded();
      await expect(autoStart(p.page), `${who} at ${size.join('x')}: countdown`).toBeInViewport({ ratio: 1 });
      await ben.page.getByRole('button', { name: /Rearrange/ }).filter({ visible: true }).first().click();
      await confirmButton(ben.page).click();
      await expect(autoStart(ava.page)).toHaveCount(0);
    }
  }
});

/**
 * Every row of every players list on screen (the room's card, the side
 * column, the players dialog): nothing in a row lies over anything else
 * (avatar, name, chips, status line, buttons) and nothing leaves the row.
 */
async function expectRowsClear(page: Page, at: string): Promise<void> {
  const rows = await page.evaluate(() => {
    const box = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    return Array.from(document.querySelectorAll<HTMLElement>('.plist > li.prow'))
      .filter((li) => li.getBoundingClientRect().width > 0)
      .map((li) => {
        const parts: Array<{ name: string; node?: number; left: number; right: number; top: number; bottom: number }> = [];
        let nodeId = 0;
        for (const el of li.querySelectorAll<HTMLElement>('app-avatar, .seat, .chip, button')) {
          const r = el.getBoundingClientRect();
          if (r.width && getComputedStyle(el).visibility !== 'hidden') parts.push({ name: el.textContent!.trim() || el.className, ...box(r) });
        }
        // Text outside the chips, one box per line it takes.
        for (const holder of li.querySelectorAll('.prow__n, .prow__s, .prow__s span:not(.chip)')) {
          for (const node of Array.from(holder.childNodes)) {
            if (node.nodeType !== Node.TEXT_NODE || !node.textContent!.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            nodeId++;
            // Text cut off with an ellipsis counts only as far as its box shows it.
            const clip = getComputedStyle(holder as HTMLElement).overflowX === 'visible' ? null : (holder as HTMLElement).getBoundingClientRect();
            for (const r of Array.from(range.getClientRects())) {
              const shown = clip ? { ...box(r), left: Math.max(r.left, clip.left), right: Math.min(r.right, clip.right) } : box(r);
              if (shown.right - shown.left > 0) parts.push({ name: `"${node.textContent!.trim()}"`, node: nodeId, ...shown });
            }
          }
        }
        return { row: li.textContent!.replace(/\s+/g, ' ').trim().slice(0, 40), ...box(li.getBoundingClientRect()), parts };
      });
  });
  expect(rows.length, `${at}: players rows`).toBeGreaterThan(0);
  const problems: string[] = [];
  for (const row of rows) {
    for (const [i, a] of row.parts.entries()) {
      if (a.left < row.left - 0.5 || a.right > row.right + 0.5) problems.push(`${row.row}: ${a.name} leaves the row`);
      for (const b of row.parts.slice(i + 1)) {
        if (a.node && a.node === b.node) continue; // one text, two boxes (its lines)
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 0.5 && y > 0.5) problems.push(`${row.row}: ${a.name} over ${b.name}`);
      }
    }
  }
  if (problems.length) await page.locator(".plist:visible").first().screenshot({ path: test.info().outputPath(`rows-${at.replace(/\W+/g, "-")}.png`) });
  expect(problems, `${at}: players rows`).toEqual([]);
}

/** Display names run to 40 characters; one with no space to break at is the worst case. */
const LONG_NAMES = ['Bartholomew Featherstonehaugh-Wolfington', 'W'.repeat(40), 'Maximiliana Wolfeschlegelsteinhausenberg'];

test('setup players rows never overlap, with the longest names, as host and player', async ({ players }, testInfo) => {
  test.setTimeout(120_000);
  // Host and one player ready, one still arranging, three seats open.
  const [host, arranging, ready] = await players(3, LONG_NAMES);
  await gatherParty(host, [arranging, ready]);
  await markReady(ready.page);
  await markReady(host.page);
  const phones = [[320, 568], [375, 667], [390, 664]] as const;
  for (const [width, height] of [...phones, [1280, 800]] as const) {
    for (const [who, p] of [['host', host], ['player', ready], ['arranging', arranging]] as const) {
      await p.page.setViewportSize({ width, height });
      const at = `${who} at ${width}x${height}`;
      // Phones hide the list while arranging: the seats pill opens it.
      if (who !== 'arranging' || width >= 880) await expectRowsClear(p.page, at);
    }
    await host.page.screenshot({ path: testInfo.outputPath(`rows-host-${width}x${height}.png`), fullPage: true });
  }
  // The players dialog from the seats pill, on the narrowest phone.
  for (const [who, p] of [['host', host], ['arranging', arranging]] as const) {
    await p.page.setViewportSize({ width: 320, height: 568 });
    await p.page.getByRole('button', { name: /^Players:/ }).click();
    // The dialog renders on the next frame and then fades in: measure its rows once they are there and still.
    await expect(p.page.getByRole('dialog').locator('.plist > li.prow').first()).toBeVisible();
    await p.page.evaluate(() =>
      Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))),
    );
    await expectRowsClear(p.page, `${who} players dialog at 320x568`);
    await p.page.screenshot({ path: testInfo.outputPath(`rows-dialog-${who}-320x568.png`) });
    await p.page.getByRole('button', { name: 'Done' }).click();
  }
});

test('the Make someone else host dialog fits a 40-character name with no space on a 320 px phone', async ({ players }) => {
  const [host, other] = await players(2, ['Ava', 'W'.repeat(40)]);
  await gatherParty(host, [other]);
  await host.page.setViewportSize({ width: 320, height: 568 });
  await host.page.getByRole('button', { name: 'Room menu' }).click();
  await host.page.getByRole('menuitem', { name: /Make someone else host/ }).click();
  const dialog = host.page.getByRole('dialog');
  const pick = dialog.getByRole('button', { name: 'Make host' });
  await expect(pick).toBeVisible();
  await expect(dialog.locator('.prow__n').first()).toHaveAttribute('title', 'W'.repeat(40));
  await expectRowsClear(host.page, 'host picker at 320x568');
  // The button keeps its full size, and nothing in the dialog sticks out sideways.
  expect((await pick.boundingBox())!.width).toBeGreaterThan(100);
  const wide = await host.page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"] *'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.left < -0.5 || r.right > window.innerWidth + 0.5);
      })
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).trim()}`),
  );
  expect(wide, 'host picker sticks out sideways').toEqual([]);
});

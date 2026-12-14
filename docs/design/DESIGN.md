# Bingo Party UI: "Tabletop" design spec

This spec covers the UI that replaces Kendo UI in the Angular client. It goes with
[`prototype.html`](prototype.html), a static, self-contained mock of every screen and state.
Each one is shown at 390 px and 1280 px, in light and dark. It is the source of truth for
layout and copy, and this file is the source of truth for tokens and behaviour.

**Viewing the prototype.** Open `docs/design/prototype.html` in any browser; it needs no
server and no network.
- The bar switches between Phone 390 and Desktop 1280, and between Light, Dark and Both.
- You can deep-link with `#<screen>/<phone|desk>/<light|dark|both>`, for example
  `#game-auto/phone/dark`.
- Buttons inside a frame navigate the flow. On the board screens you can tap two numbers to
  swap them.
- Fonts in the mock are system stand-ins. The build ships the real fonts (see §9).

**Direction.** Tabletop is a printed bingo card on a kitchen table:
- warm paper surfaces
- ink outlines
- hard offset "lift" shadows, with no blur on controls
- a red dauber blot for hits
- a pen stroke through finished lines
- mustard for "now / you"

Avoid all of these:
- purple or neon gradients
- glassmorphism or backdrop blur
- emoji used as icons
- soft drop shadows on controls
- centred-everything marketing layouts

Icons are one inline SVG set: 24 px grid, 2 px stroke, round caps.

---

## 1. Tokens (paste-ready)

The prototype scopes its tokens to `.t-root`. In the app they live on `:root`, and the theme
is switched with `data-theme` on `<html>`, as it already is today. Put the block below in
`client/src/styles/tokens.css` and import it first from `src/styles.css`.

```css
:root {
  color-scheme: light;
  /* surface + ink */
  --bg: #EFE6D6; --paper: #FFFAF1; --inset: #F7EEDF;
  --ink: #27211A; --ink-2: #5D5347; --line: #D9CBB3; --edge: #27211A;
  /* brand + semantic */
  --red: #C8371F; --on-red: #FFFFFF; --red-text: #B0301B;
  --mus: #EDB43E; --on-mus: #27211A;
  --green: #2E6A4E; --on-green: #FFFFFF; --green-text: #2E6A4E;
  --warn-bg: #F6DDA6; --warn-fg: #6B4300;
  --err-bg: #F7D9D2; --err-fg: #8A2414;
  --inverse: #27211A; --on-inverse: #FFFAF1;
  --scrim: rgba(39, 33, 26, .55); --focus: #27211A; --grain: rgba(39, 33, 26, .055);
  /* fixed in both themes (timer face is always paper-on-ink) */
  --timer-ring: #27211A; --timer-face: #FFFAF1; --timer-ink: #27211A;
  /* player colours, assigned by seat order; white initials pass AA on all 8 */
  --p1: #C8371F; --p2: #2E6A4E; --p3: #9A6212; --p4: #3B5C8C;
  --p5: #8A4A6B; --p6: #1F6F78; --p7: #5B6B2A; --p8: #4F5560;

  /* type */
  --font-display: "Fraunces", "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif;
  --font-body: "Figtree", "Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  --fs-display: 44px; --fs-h1: 34px; --fs-h2: 26px; --fs-h3: 20px;
  --fs-lg: 17px; --fs-md: 16px; --fs-sm: 14px; --fs-xs: 13px; --fs-eyebrow: 12px;

  /* space (4 px base) */
  --s-1: 4px; --s-2: 8px; --s-3: 12px; --s-4: 16px; --s-5: 20px;
  --s-6: 24px; --s-8: 32px; --s-10: 40px; --s-14: 56px;

  /* shape */
  --r-sm: 8px; --r-md: 12px; --r-lg: 16px; --r-xl: 22px; --r-sheet: 26px; --r-pill: 999px;
  --bw-line: 1.5px;   /* hairlines, inactive cells, dividers */
  --bw-edge: 2px;     /* ink outline on anything you can press */

  /* depth: hard offset, never blurred (except the popover drop) */
  --lift-1: 0 2px 0 var(--edge); --lift-2: 0 3px 0 var(--edge);
  --lift-3: 0 4px 0 var(--edge); --lift-4: 0 5px 0 var(--edge);
  --shadow-pop: 0 6px 0 var(--edge), 0 24px 48px -20px rgba(0, 0, 0, .45);

  /* motion */
  --dur-1: 90ms; --dur-2: 160ms; --dur-3: 240ms; --dur-4: 420ms;
  --ease-out: cubic-bezier(.2, .8, .2, 1);
  --ease-in: cubic-bezier(.4, 0, 1, 1);
  --ease-stamp: cubic-bezier(.3, 1.6, .5, 1);
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #1A1511; --paper: #29221C; --inset: #211B16;
  --ink: #F3E8D6; --ink-2: #BDAF9B; --line: #4A3E33; --edge: #0B0806;
  --red: #D1402A; --red-text: #F28B74;
  --mus: #E8B04A; --on-mus: #1A1511;
  --green: #4C9A73; --on-green: #10100C; --green-text: #7CC49E;
  --warn-bg: #4A3714; --warn-fg: #F6D58C;
  --err-bg: #4A1D15; --err-fg: #F6B3A4;
  --inverse: #F3E8D6; --on-inverse: #1A1511;
  --scrim: rgba(0, 0, 0, .62); --focus: #F3E8D6; --grain: rgba(255, 240, 220, .035);
}
```

Rules for using tokens:
- Components never use raw hex. The exceptions are white on a hit blob, the QR code's white
  plate, and the bingo-ball face; the prototype CSS shows each one.
- **Mustard means "now / you"**: your-turn banner, latest-call ring, picked cell, host crown.
  Do not use it for decoration.
- **Red means the dauber and primary actions**: hit cells, the primary button, the "N" on
  error toasts. Destructive actions use an *outlined* red button (`--red-text` label, red
  edge), never a filled red one, so they never look like the main call to action.
- **Dark mode edges.** In dark mode `--edge` is almost the page colour (1.1:1), so outlines
  turn into soft separators. Every state therefore needs a second cue (fill, label, icon or
  position). Unchecked checkboxes and switches take `--ink-2` outlines in dark mode:
  ```css
  :root[data-theme="dark"] .check input,
  :root[data-theme="dark"] .switch input { border-color: var(--ink-2); }
  :root[data-theme="dark"] .switch input::after { background: var(--ink); border-color: var(--ink); }
  ```
- **Page texture.** The page gets `radial-gradient(var(--grain) 1px, transparent 1.4px)` at
  5 px × 5 px. This is a paper grain, not a decorative gradient.

## 2. Type scale

| Token | Size / line-height | Font, weight | Used for |
|---|---|---|---|
| `--fs-display` | 44 / 1.0 (54 on desktop game-over) | Fraunces 700, -0.02em | Game-over hero ("Lena wins") |
| `--fs-h1` | 34 / 1.05 | Fraunces 700, -0.02em | Screen titles (Lobby, Sign in) |
| `--fs-h2` | 26 / 1.1 | Fraunces 700, -0.01em | Dialog titles, section titles |
| turn heading | 25 / 1.05 | Fraunces 700 | Turn banner ("Your turn") |
| board number | 25 phone, 34 when board ≥ 440 px | Fraunces 600, tabular lining nums | Board cells |
| room code | 24 / 1, +0.06em | Fraunces 700 | Top-bar room id, invite code tiles |
| `--fs-h3` | 20 / 1.2 | Fraunces 700 | Card titles, timer digits |
| `--fs-lg` | 17 / 1 | Figtree 700 | Buttons |
| `--fs-md` | 16 / 1.5 | Figtree 500–600 | Body, inputs, menu items (16 px stops iOS zoom on focus) |
| `--fs-sm` | 14 / 1.4 | Figtree 600 | Hints, turn sub-line, secondary rows |
| `--fs-xs` | 13 / 1.3 | Figtree 700 | Chips, "called by" line, legends |
| `--fs-eyebrow` | 12, +0.1em, uppercase | Figtree 800 | Eyebrows, "Host" menu label |

Weights used: Fraunces 600 and 700; Figtree 500, 600, 700 and 800. There is no italic
anywhere, so no italic files are shipped.

## 3. Layout

- **One breakpoint: 880 px**, measured on the app shell (container query `@container app
  (min-width: 880px)`, with a media query fallback). Below it, the layout is a single column:
  bottom-sheet dialogs, toasts at the top under the top bar, and a horizontal players strip.
  At 880 px and up:
  - centred 460 px dialogs (600 px for wide ones)
  - toasts top-right under the top bar, 380 px wide
  - the game room becomes three panes: players rail, board, called-numbers side
  - game over uses a two-column hero and standings
- **Board container query at 440 px.** The board gets `--pad: 12px; --gap: 8px` and 34 px
  numbers. Strike lines and the drag preview read `--pad`, `--gap` and `--cell`, so they stay
  aligned at both sizes.
- Spacing:
  - phone: 16 px page gutter, 8 px top
  - desktop: 32 × 40 px
  - stacks use 12 px gaps, sections 16–24 px
- Top bar: 60 px on phone, 68 px on desktop (with a hairline under it on desktop).
- Safe areas: pad the top bar, the toasts and the bottom sheet with
  `env(safe-area-inset-top / -bottom)`. Never lock zoom (`user-scalable` stays on).

## 4. Component inventory

These are plain Angular standalone components with no UI library. Class names match
`prototype.html`, so its CSS can be lifted section by section.

| Component (suggested selector) | Classes | Variants and states |
|---|---|---|
| Button (`button.btn`, an attribute directive at most) | `.btn` `.btn--primary` `.btn--danger` `.btn--ghost` `.btn--sm` `.btn--block` | hover, active (sinks 4 px, lift drops to 0), `:disabled`/`aria-disabled`, busy (`aria-busy="true"` + `.spin`, label kept) |
| Icon button | `.icon-btn` `--plain` `--danger`, `[aria-expanded]` | 44 × 44 minimum; always has `aria-label` |
| Icon | `<svg class="ic"><use href="#i-name"/></svg>` sizes `.ic--xs/sm/lg` | `aria-hidden` unless it stands alone |
| Text field | `.field` `.field__label` `.field__control` `.field__input` `.field__hint` `.field__error` | focus (ink edge + 4 px mustard halo), `aria-invalid`, readonly, disabled, reveal toggle (`aria-pressed`) |
| Password rules | `.rules li.ok / .bad` + byte counter | live byte count: "14 / 72 bytes" |
| Checkbox / switch | `.check`, `.switch` (`role="switch"`) | dark-mode outline override (§1) |
| Segmented control | `.seg` | Sign in / Create account, history filters |
| Seats stepper | `.seats` `.stepper` | 2–8; − is disabled at 2, + at 8; value in `<output aria-live="polite">` |
| Card | `.card` | paper, 2 px edge, `--lift-3` |
| Chip | `.chip` `--ready` `--host` `--away` `--live` `--you` | text always present; colour is never the only cue |
| Avatar | `.avatar` `--sm/md/lg`, `.is-turn` `.is-away`, badges `.avatar__b--host/ready/away/recon` | colour from `--p1..8` by seat |
| Notice | `.notice` `--warn` `--error` `--ticket` | inline, not dismissable |
| Toast | `.toasts` > `.toast` `--success` `--error` | icon disc, title + small line, optional action, × close (44 px) |
| Reconnect banner | `.banner` | warn colours, spinner, sits under the top bar |
| Dialog / sheet | `.scrim` `.dialog` `--center` `--wide`, `.dialog__icon--danger/quiet` | bottom sheet < 880, centred ≥ 880 |
| Menu popover | `.menu` `.menu__item` `--danger` `.menu__sep` `.menu__label` | room menu and game menu (host section) |
| Turn banner | `.turn` `--you` `--hurry` `--them` `--auto` `--paused` + `.timer` / `.pausebadge` | see §6 |
| Timer ring | `.timer` (conic ring via `--p`, `--ring`, `--track`, `--face`, `--tink`) | turns red and pulses under 6 s |
| Called ball + history | `.called` `.ball` `.ball--auto` `.hist` `.calls` `.legend` | auto calls dashed in warn colours |
| Board | `.board-wrap` `.board` `--setup` `--locked` `.cell` `.strikes` `.letters` `.drag-preview` `.swapbar` | see §5 |
| Players strip / list | `.players` `.pl` (game), `.plist` `.prow` `.seat` (setup) | presence per §6 |
| Invite | `.code` `.qr` `.invite-acts` | copy / share / QR |
| Loading | `.spin` `.dots` `.skel` `.skel-board` `.progress` | each pairs with visible or `.vh` text |
| Game over | `.over` `.hero` `.stand` `.stamp` `.confetti` `.mini` | single winner, you win, co-winners |

## 5. Board cell states

| State | Class | Look | Accessible name |
|---|---|---|---|
| Not callable (their turn) | `.cell` | `--inset` fill, 1.5 px `--line` | "16, not called" + `aria-disabled` |
| Callable (your turn) | `.cell.is-open` | paper, 2 px ink edge, `--lift-2`; hover warn-bg; press sinks 3 px | "Call 16" |
| Calling (waiting for the server) | `.cell.is-pending` | warn-bg, sunk, dashed mustard ring rotating | "Calling 9" + `aria-busy`; other cells lock |
| Hit | `.cell.is-hit` | red dauber blob (slightly irregular radius, rotated per cell via `--r`), white number, stamp-in | "16, called" |
| Latest call | `.is-latest` | 3 px mustard ring outside the cell | live region announces it |
| Finished line | `.strikes line` | 3.5 px ink pen stroke drawn across the row, column or diagonal | "2 of 5 lines" in board label |
| Frozen (reconnecting) | `.board-wrap.is-frozen` | dimmed, no input | board label says why |
| Setup: movable | `.board--setup .cell` | paper + edge + lift, `cursor: grab` | "7" + `aria-pressed` |
| Setup: picked for swap | `.is-selected` | mustard, lifted 3 px, tilted −3° | `aria-pressed="true"`; others go dashed |
| Setup: drag ghost / drop target | `.is-ghost` / `.is-drop` | dashed empty slot / warn-bg + mustard halo | live region: "Moving 19. Drop on 22 to swap." |
| Setup: locked (ready) | `.board--locked` | inset cells, no lift | "Unready to rearrange" |

## 6. Game states and the server contract (PR #5)

**Presence** comes from `PublicPlayer.connected` and `PublicPlayer.away`:

| Server state | Players strip / list | Elsewhere |
|---|---|---|
| connected | normal avatar; ring if it is their turn | none |
| dropped: `connected:false, away:false` (30 s grace) | spinner badge on the avatar, sub-line "Reconnecting · Away in 0:18" | If it is their turn, the banner says "Lena lost connection. Her 30 s still count." and the timer runs normally (`game-dropped`). |
| away: `connected:false, away:true` | greyed avatar, warn "Away" chip + "turns auto-called" | Their turn is auto-called after about 1.5 s (`game-auto`). They can still win. |
| quit (`game:quit` or kicked) | greyed avatar, "Quit" chip, "Quit · watching" | A viewer who quit sees a notice instead of host tools (`game-paused`). |
| you dropped | full-width banner "Reconnecting…" + frozen board (`game-reconnecting`) | When you are back on your turn the server gives a fresh full turn window (`game-back`). |

**Other states:**
- **Auto calls.**
  - Each entry in `calls[]` has the shape `{number, byUserId, auto, at}`.
  - When `auto` is true, the ball uses `.ball--auto` (gold, dashed history chip) and the
    line reads "auto-called for Theo".
  - A toast reads **"Auto-called 16 for Theo"**.
  - The full history marks auto calls with a dashed warn chip and a legend.
- **Turn banner kinds:**
  - `you`: mustard, timer
  - `hurry`: red, pulsing timer, under 6 s
  - `pending`: you, but a call is in flight
  - `them`: paper, timer, their avatar
  - `auto`: warn, "Theo is away · Calling a number for them…"
  - `drop`: their turn while they are reconnecting
  - `paused`: dashed inset, pause badge, no timer
- **Paused.** When `turnEndsAt` is null, no non-quit player is connected. Show "Game paused.
  Everyone else is offline. It picks up when a player is back." with no countdown and no
  auto-calls. After 5 minutes the server sends `party:closed`, and the client shows `dlg-closed`.
- **Timer skew.** Compute the remaining time as `turnEndsAt - (Date.now() + (serverNow - receivedAt))`
  rather than trusting the client clock.
- **Host handover.**
  - When the host goes away, the host role moves to the first connected player.
  - That player gets the toast "You're the host now. Arjun went away. You can end the game
    or remove players." (`game-handover`).
  - The crown badge follows the new host, and the host tools (Remove a player, End game)
    appear only for them.
- **End game.**
  - The host picks End game in the menu → alertdialog "End the game for everyone?". The body
    warns that boards are cleared and that offline or away players leave the room.
  - On confirm the client emits `game:end`.
  - On `game:ended {byUserId}`, everyone left lands on the arrange screen with an info
    dialog: "Maya ended the game. No winner this time. Boards were cleared, so arrange a new
    one and tap Ready." (`game-ended`).
- **Removal dialogs**, all shown over the lobby, one per `party:removed` reason:

  | Reason | Screen | Copy and actions |
  |---|---|---|
  | `ended` | `dlg-removed-ended` | "The game in 7K4P ended", with a rejoin action |
  | `timeout` | `dlg-removed-timeout` | "You left room 7K4P"; you were offline for more than 30 s in setup |
  | `closed` | `dlg-closed` | "Room 7K4P closed"; doesn't count as a win or a loss |
  | kicked | `dlg-removed` | (no extra notes) |

- **Co-winners.** When `winnerUserIds.length > 1`, the hero shows every winner's avatar with a
  crown, the stamp "Bingo · co-winners", "Arjun & Priya win", and "Both finished line five on
  the same call: 11." Each winner is ranked first in the standings (`over-co`).
- **Seats.** `maxPlayers` (2–8) is chosen only at create time, with the lobby stepper. The
  room setup players card shows a "5 of 6 seats" chip and one dashed "N open seats" row with
  Invite.
  - When the room is full, that row disappears and the heading reads "Everyone's in"
    (`room-full`).
  - The host's Start button stays disabled with a reason ("Need 1 more player", "Waiting on
    Lena and Priya") until there are at least 2 players and all are ready.

## 7. Motion

| What | Duration | Easing | Notes |
|---|---|---|---|
| Button / cell press | `--dur-1` 90 ms | ease-out | translateY plus the lift shrinking to 0; no scale |
| Hover / colour, switch knob | `--dur-2` 160 ms | ease-out | colour and transform only |
| Menu pop | 160 ms | ease-out | scale .92 → 1 from the trigger corner |
| Scrim fade, sheet rise (24 px), centred dialog (−4 % y), toast drop (10 px, none under reduced motion) | `--dur-3` 240 ms | ease-out | exits use `--ease-in` at about 70 % of the duration |
| Dauber hit stamp | 240 ms | `--ease-stamp` (overshoot) | scale 1.35 → 1 at the cell's own rotation |
| Line strike | `--dur-4` 420 ms | ease-out | `stroke-dashoffset` 1 → 0 with `pathLength="1"` |
| Hurry pulse | 1 s loop | ease-out | timer scale 1 → 1.07, only under 6 s |
| Pending ring | 4 s linear loop | linear | dashed ring rotates |
| Skeleton breathe / dots | 1.6 s / 1.2 s loops | ease-in-out | loading only |
| Confetti | 1.4 s once | ease-out | game over, winner's screen only |

Only `transform` and `opacity` are animated (plus colour transitions); width, height and
top/left are never animated.

**`prefers-reduced-motion: reduce`.** Paste this as is:

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 1ms !important; animation-iteration-count: 1 !important;
    transition-duration: 1ms !important;
  }
  .spin { animation: t-spin 1.6s linear infinite !important; } /* keep a slow activity cue */
  .confetti { display: none; }
  .dots i { animation: none !important; }
}
```

With reduced motion, a hit appears already stamped, the strike appears already drawn, the
hurry pulse is off (the banner still turns red and the text changes), and the pending ring
stays still.

## 8. Accessibility

**Contrast (WCAG 2.2 AA).** Measured from the tokens:

| Pair | Light | Dark |
|---|---|---|
| `--ink` on `--bg` (body) | 12.86 | 14.94 |
| `--ink` on `--paper` (cards, cells) | 15.32 | 12.93 |
| `--ink-2` on `--bg` / `--paper` / `--inset` | 6.07 / 7.23 / 6.53 | 8.43 / 7.29 / 7.92 |
| `--on-red` on `--red` (primary button, hit number) | 5.22 | 4.69 |
| `--red-text` on `--paper` (danger, errors) | 6.15 | 6.51 |
| `--on-mus` on `--mus` (your turn, swap bar, host chip) | 8.49 | 9.26 |
| `--on-green` on `--green` (ready) | 6.39 | 5.61 |
| `--green-text` on `--paper` | 6.14 | 7.65 |
| `--warn-fg` on `--warn-bg` (away, banner, auto) | 6.51 | 8.02 |
| `--err-fg` on `--err-bg` | 6.75 | 8.05 |
| `--on-inverse` on `--inverse` (toast) | 15.32 | 14.94 |
| `--focus` ring on `--bg` / `--paper` (3:1 needed) | 12.86 / 15.32 | 14.94 / 12.93 |
| White initials on `--p1..p8` | 5.08 – 7.50 | same |

The prototype was checked by script: all 59 screens × phone/desktop × light/dark, with every
text node at or above 4.5:1 (3:1 for 24 px+ / 18.66 px bold) and no horizontal overflow.

**Targets and focus:**
- Every interactive target is at least 44 × 44. Buttons are 52 high, `--sm` is 44, menu items
  48, and stepper buttons 44.
- Board cells are at least 56 px on a 390 px phone. Adjacent targets keep 6 px or more apart.
- `:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px }` applies to every
  control. Never set `outline: none` without a replacement; text inputs swap it for the
  mustard halo.
- Do not show focus rings on mouse click (`:focus-visible` handles this).

**Board ARIA:**
- Structure: `role="grid"` with an `aria-label` that carries the state, e.g. "Your board.
  2 lines done. Your turn: pick a number."
  - 5 `role="row"`, each with 5 `role="gridcell"`, each holding one `<button>`.
  - The row and gridcell wrappers are `display: contents`.
- **Roving tabindex:** one cell has `tabindex="0"` and the rest `-1`.
  - Arrow keys move. Home / End go to the row's ends, Ctrl+Home / Ctrl+End to the corners.
  - Enter / Space calls the number (game) or picks and swaps (setup).
  - Called and locked cells use `aria-disabled="true"`, not `disabled`, so they stay
    focusable and readable.
- **Setup:** tap-to-swap is the keyboard and switch-access path, and drag is optional
  (WCAG 2.5.7).
  - The picked cell has `aria-pressed="true"`.
  - A polite live region says "7 picked. Choose a number to swap it with." and then
    "Swapped 7 and 22."
- **One polite live region per room**, holding:
  - calls: "Lena called 16." / "Auto-called 16 for Theo."
  - turn changes: "Your turn."
  - lines: "Line 3 done."
  - presence: "Lena is away."
- **Timer:** the ring and digits are `aria-hidden`. The live region speaks only at 10 s and
  at 5 s ("10 seconds left"), never every second.
- **Wins:** game over moves focus to the hero heading.

**Dialogs and menus:**
- Dialogs use `role="dialog"`, `aria-modal="true"`, and `aria-labelledby` /
  `aria-describedby`. Focus is trapped and returns to the trigger on close; Esc closes.
- Destructive confirms (End game, Remove player, Quit game, Leave party) are
  `role="alertdialog"` with **initial focus on Cancel** and an outlined red confirm button.
  Esc cancels them.
- Non-destructive confirms ("Go back and rearrange?") are plain dialogs with a red primary
  button.
- Menus use `role="menu"` / `menuitem` / `menuitemcheckbox`, with arrow-key navigation and
  Esc returning focus to ⋯.

**Forms:**
- Labels are always visible, with no floating labels and no placeholder-only labels.
- Hints and errors are tied to the field with `aria-describedby`, and errors set
  `aria-invalid`.
- Errors appear under the field and in an error notice at the top of the form (`role="alert"`)
  on submit.
- **Password rule: 10–72 bytes.** This is a bcrypt limit, so count UTF-8 bytes
  (`new TextEncoder().encode(v).length`), not characters.
  - Counter: "14 / 72 bytes".
  - Over the limit: "No more than 72 bytes. Remove 6." Under 10: "At least 10 bytes".
  - Helper: "Emoji and accented letters use 2 to 4 bytes each."
  - The submit button stays enabled; validation happens on submit and after the first blur.

**Toasts:**
- The container is `role="status"` (polite); error toasts use `role="alert"`.
- Toasts show at the top, under the top bar (never over its buttons), and close by
  themselves after 2 s. Every toast has a × (`aria-label="Dismiss"`, 44 × 44 px hit area);
  a tap on the × or anywhere else on it closes it sooner. At most 2 show: a newer one drops the
  oldest, nothing waits in a queue. No pause on hover or focus (a phone tap leaves both
  behind and held toasts for good). Only those with an action stay until used or
  dismissed, and they wait while a game or its results are on screen.
- In-game news ("X has 4 lines!") is taken away when the game ends, and never shows on
  the results.
- A toast never carries the only path to something; dialogs do that.

## 9. Fonts (self-hosted, OFL; strict CSP)

Google Fonts is not used. Ship these files in **`client/public/fonts/`**. Angular copies
`public/` verbatim, so the names stay stable for preloading, and they are served at
`/bingo/fonts/…`.

| File | Family | Axes kept | Subset |
|---|---|---|---|
| `fraunces-latin-opsz-wght.woff2` | Fraunces (variable, roman only) | `opsz` 9–144, `wght` 500–700; `SOFT` and `WONK` pinned to 0 | Latin |
| `figtree-latin-wght.woff2` | Figtree (variable, roman only) | `wght` 400–800 | Latin |
| `figtree-latin-ext-wght.woff2` | Figtree | `wght` 400–800 | Latin Extended (loaded only if a name needs it, via `unicode-range`) |
| `OFL-Fraunces.txt`, `OFL-Figtree.txt` | licences | n/a | copied unchanged from each upstream repo |

**Sources:**
- `Fraunces[SOFT,WONK,opsz,wght].ttf` from github.com/undercasetype/Fraunces
- `Figtree[wght].ttf` from github.com/erikdkennedy/figtree

Both are SIL Open Font License 1.1. Keep the licence files next to the fonts, and keep the
"Fraunces" and "Figtree" names in `@font-face`, which the OFL allows for unmodified-name
subsets. No reserved font name is declared.

**Ranges:**
- Latin: `U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD`
- Latin Extended: `U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF`

**Build recipe** (fonttools + brotli, one-off; commit the outputs, not the TTFs):

```sh
pip install fonttools brotli
fonttools varLib.instancer "Fraunces[SOFT,WONK,opsz,wght].ttf" SOFT=0 WONK=0 wght=500:700 -o fraunces-pinned.ttf
pyftsubset fraunces-pinned.ttf --flavor=woff2 --layout-features="kern,liga,calt,lnum,tnum,case" \
  --unicodes="<Latin range above>" --output-file=fraunces-latin-opsz-wght.woff2
fonttools varLib.instancer "Figtree[wght].ttf" wght=400:800 -o figtree-pinned.ttf
pyftsubset figtree-pinned.ttf --flavor=woff2 --layout-features="kern,liga,calt,lnum,tnum,case" \
  --unicodes="<Latin range above>" --output-file=figtree-latin-wght.woff2
pyftsubset figtree-pinned.ttf --flavor=woff2 --layout-features="kern,liga,calt,lnum,tnum,case" \
  --unicodes="<Latin Extended range above>" --output-file=figtree-latin-ext-wght.woff2
```

`tnum` and `lnum` must survive the subset, because board numbers and timers use tabular
lining figures.

**`client/src/styles/fonts.css`** (imported before the tokens):

```css
@font-face {
  font-family: "Fraunces"; font-style: normal; font-weight: 500 700; font-display: swap;
  src: url("/bingo/fonts/fraunces-latin-opsz-wght.woff2") format("woff2");
  unicode-range: /* Latin range */;
}
@font-face {
  font-family: "Figtree"; font-style: normal; font-weight: 400 800; font-display: swap;
  src: url("/bingo/fonts/figtree-latin-wght.woff2") format("woff2");
  unicode-range: /* Latin range */;
}
@font-face {
  font-family: "Figtree"; font-style: normal; font-weight: 400 800; font-display: swap;
  src: url("/bingo/fonts/figtree-latin-ext-wght.woff2") format("woff2");
  unicode-range: /* Latin Extended range */;
}
```

The root-relative `/bingo/…` URL is deliberate. The Angular builder leaves absolute URLs
alone, and the app is already pinned to `<base href="/bingo/">`.

**Preload the body font only**, in `client/src/index.html` before the stylesheets:
`<link rel="preload" href="fonts/figtree-latin-wght.woff2" as="font" type="font/woff2" crossorigin>`.
The display face can swap in. Its fallback stack (Iowan / Palatino / Georgia) is close in
colour, so the swap is calm.

**CSP.** Once Kendo and Google Fonts are gone, `client/scripts/csp-hashes.mjs` should emit
`font-src 'self'`; today it is `font-src 'self' https://fonts.gstatic.com data:`. Check that
nothing else needs `data:` fonts once Kendo's theme is removed. The fonts are same-origin, so
no CORS headers are needed. Serve `.woff2` with `Cache-Control: public, max-age=31536000,
immutable` if the files are renamed on change; otherwise use a week.

## 10. Kendo → replacement

Counts are from the current client templates. Add `@angular/cdk@^18.2.0` (it matches
`@angular/core` 18.2) and nothing else.

| Kendo today | Uses | Replacement |
|---|---|---|
| `kendoButton` | 36 | Native `<button class="btn …">` / `.icon-btn`. Busy state: `aria-busy="true"` + `.spin`, with the label kept. |
| `kendo-dialog` | 11 | `@angular/cdk/dialog` (`Dialog.open`) rendering one `DialogShellComponent` (`.scrim` + `.dialog`). CDK gives the focus trap, focus restore, Esc and `aria-modal`. Destructive confirms pass `role: 'alertdialog'` and `autoFocus: '.js-cancel'`. |
| `kendo-card` + `kendo-card-body` | 11 + 11 | Plain `<section class="card">`. |
| `kendo-textbox` | 10 | Native `<input class="field__input">` inside a `FieldComponent` (label, hint, error, `aria-describedby`, `aria-invalid`), with reactive-forms validators. |
| `kendo-floatinglabel` | 2 | Removed; the label is always visible above the field. |
| `kendo-loader` | 3 | `.spin` (inline), `.dots` (waiting text), `.skel-board` (room load), each with a `.vh` "Loading…" or visible text. |
| `kendo-chip` | 3 | `<span class="chip chip--…">`. |
| `kendo-avatar` | 2 | `AvatarComponent` (initials, `--c: var(--pN)`, badges, `is-turn` / `is-away`). |
| `kendo-sortable` | 1 | `@angular/cdk/drag-drop` with **swap** semantics: each cell is its own `cdkDropList` holding one `cdkDrag`, inside a `cdkDropListGroup`, with `cdkDropListSortingDisabled`; on drop, swap the two numbers in the model. Tap-to-swap (§8) is the primary path and works with keyboard and switch access. |
| `kendoCheckBox` | 1 | Native checkbox with the `.check` styles. |
| `NotificationService` (game-room) | 1 service | Own `ToastService` (signal-backed, at most 2 visible, 2 s each) + `ToastHostComponent` in the app shell with `role="status"` / `role="alert"`. |
| `kendo-angular-popup` (menus) | n/a | `@angular/cdk/menu` (`cdkMenuTriggerFor`, `cdkMenu`, `cdkMenuItem`, `cdkMenuItemCheckbox`) for roving focus and keys, styled as `.menu`. |
| `kendo-angular-icons` + `kendo-svg-icons` | n/a | One inline SVG sprite (`<symbol id="i-…">`, 33 icons, all in `prototype.html`) rendered by an `IconComponent`. |
| `kendo-angular-progressbar` | n/a | `.progress` with `role="progressbar"` and `aria-valuenow/min/max`. |
| `kendo-angular-label`, `kendo-angular-l10n`, `kendo-angular-indicators`, `kendo-angular-layout`, `kendo-angular-inputs` | n/a | Removed (covered above). |
| `kendo-theme-default`, `src/theme-light.scss`, `src/theme-dark.scss` and the `<link id="dark-theme-link" disabled>` swap | n/a | One `tokens.css` + component CSS. The theme is `data-theme` on `<html>`, set before first paint from localStorage or `prefers-color-scheme`. |
| `@progress/kendo-licensing` | n/a | Removed, together with any licence activation step in the build or CI. |

Remove every `@progress/*` package. After that, grep for `kendo` and `@progress` should return
nothing in `client/`.

## 11. Copy and product notes

- **There is no self sign-up in the app today**; accounts are created by an admin from the
  lobby (`lobby-admin`). The prototype still designs Create account
  (`signup`, `signup-error`) and labels it "(optional)" in the screen index. Build it only if
  self sign-up is approved; otherwise the Sign in / Create account segmented control is
  dropped and the login card shows Sign in alone.
- Tone: short, plain and warm. Name people ("Lena's turn"), give the number ("Remove 6"),
  and say what happens next ("Boards were cleared, so arrange a new one").
- Room codes are always shown spaced in Fraunces and copied without spaces. Invite links use
  `/bingo/join/<CODE>`.

## 12. Screen index (59)

Every entry below is a screen in `prototype.html`.
- **Sign in:** `login`, `login-error`, `login-busy`, `login-expired`, `login-invite`,
  `signup` (optional), `signup-error` (optional)
- **Lobby:** `lobby`, `lobby-empty`, `lobby-join-error`, `lobby-return`, `lobby-admin`, `join`,
  `join-bad`
- **Room setup:** `room-host`, `room-menu`, `room-guest`, `room-alone`, `room-full`,
  `room-invite`, `room-copied`, `room-kick`
- **Board setup:** `board`, `board-selected`, `board-drag`, `board-unready`
- **Game room:**
  - turns: `game-you`, `game-hurry`, `game-calling`, `game-them`, `game-auto`
  - side panels: `game-players`, `game-history`
  - connection and presence: `game-reconnecting`, `game-back`, `game-dropped`,
    `game-handover`, `game-paused`
  - host actions: `game-menu`, `game-end`, `game-kick`, `game-quit`, `game-ended`
- **Game over:** `over-co`, `over-win`, `over-single`
- **Dialogs:**
  - `dlg-howto`, `dlg-leave`, `dlg-conflict`, `dlg-revoked`
  - removals: `dlg-removed`, `dlg-removed-ended`, `dlg-removed-timeout`, `dlg-closed`
  - `dlg-profile`
- **System:** `sys-loading`, `sys-offline`, `sys-toasts`, `sys-components`

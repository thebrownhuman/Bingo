# Game nights

A signed-in player plans a game for later. Friends say Yes, Maybe or No, everyone gets
reminders, and at the start time the host opens the room.

Guests can't schedule, be invited or answer. Only the host and the people invited can see
a night or the answers; every endpoint and socket event checks that, and a night someone
can't see answers 404, the same as one that doesn't exist.

## Using it

**Lobby → Game nights** lists your upcoming nights (as host or invitee), with a countdown
when one is close.

- **Schedule**: pick a start in your own time zone (stored as UTC, shown in each viewer's
  zone), an optional title, the room settings (board size, Speed, Blind, Teams, series,
  turn time, bot speed, hints, validated like live room settings) and who to invite.
- **Invite list**: people you know: accounts you finished a real game with (newest first).
  Up to 20.
- **Answer**: invitees tap Yes / Maybe / No on the card or in **Details**, and can change it
  until the start. The host sees every answer in **Details**.
- **Edit / cancel** (host, before the start): change the time or room settings, or call it
  off. Everyone invited is told. Editing the time keeps the answers and re-arms the
  reminders. The invite list can't change after scheduling (cancel and schedule again).
- **Add to calendar**: a `.ics` with the start in UTC, a 1-hour length, an alert 15 minutes
  before and the lobby link (the room link once the room is open).

## Limits

| Rule | Value |
|---|---|
| Start | 15 minutes to 30 days ahead |
| Upcoming nights per host | 5 |
| Invitees | 20 |
| Creating | 10 per hour per host |
| Changing/answering | 60 per 10 minutes per player |

Over a limit the server answers 429 with `Retry-After`.

## Timeline

1. **Invite**: invitees get an in-app notice and a push.
2. **15 minutes before**: a push to everyone who said Yes or Maybe.
3. **Start**: the host gets "Open the room" (in-app and push); Yes/Maybe get "starting now".
4. **Open the room**: only the host, from the start until 15 minutes after. This creates a
   normal room (8 seats) with the saved settings and sends the normal in-app invite to
   everyone who said Yes or Maybe (push too if they're offline or the page is hidden).
5. **No one opens it within 15 minutes**: the night becomes **missed**; the host and everyone
   who didn't say No are told it did not start. A room is never created without the host.

In-app notices go to the lobby card; a push goes only to someone who is not looking (no
live connection or hidden page) and has a push device, so push settings are respected.

## Restarts

All nights are stored in `gamenights.json` in the data directory (override:
`BINGO_GAMENIGHT_FILE`), written atomically (temp file, then rename); an unreadable file is
moved aside and the server starts empty. On boot the timers are rebuilt without sending
anything stale: reminders already past are marked done, a start alert goes out only if the
night is inside its start window and was not alerted before, and a night that already
ran out of its window is marked missed silently. A timer that fires more than 2 minutes late
is dropped. Cancelled, missed and opened nights are pruned 3 days after they end; the lobby
shows cancelled/missed ones for 24 hours and opened ones for 3 hours.

## API

All under `/api/gamenights`, accounts only.

| Route | |
|---|---|
| `GET /` | my nights + `serverNow` |
| `GET /contacts` | people I can invite |
| `POST /` | schedule (`startsAt`, `title?`, `settings?`, `invitees`) |
| `GET /:id` | one night |
| `PATCH /:id` | host edits time/title/settings |
| `POST /:id/cancel` | host cancels |
| `POST /:id/rsvp` | `{answer: yes\|maybe\|no}` |
| `GET /:id/ics` | calendar file |

Socket: server → client `gamenight:changed` (`{id, kind, message, serverNow}`); client →
server `gamenight:open {id}` (host only), acked with `{ok, roomCode, invited}`.

## Tests

- Server: `server/src/gamenight/*.test.ts` (service with a fake clock, HTTP, store, contacts);
  `shared/src/gamenight/ics.test.ts`.
- Client: specs next to `core/gamenight.ts` and `components/gamenight/`.
- e2e: `e2e/tests/game-night.spec.ts` (desktop and phone). It doesn't wait real minutes:
  the e2e server's control port has `POST /gamenight/start?id=&inMs=` which moves one
  night's start (see `GameNightService.moveStartForTests`).

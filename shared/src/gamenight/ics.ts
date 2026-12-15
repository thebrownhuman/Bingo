/**
 * "Add to calendar" for a game night: one iCalendar (RFC 5545) event.
 *
 * Pure (no I/O, no clock of its own) so the server's route and the browser's
 * download button build the very same file. Times are written in UTC
 * (`DTSTART:20261220T153000Z`), so every calendar app shows them in the
 * viewer's own zone. A display alarm fires 15 minutes before the start.
 */

export interface IcsGameNight {
  id: string;
  title: string;
  /** Start, epoch ms (UTC). */
  startsAt: number;
  hostName: string;
  /** The room, once the host has opened it. */
  roomCode?: string | null;
}

/** How long the calendar block lasts. Games run well inside it. */
export const ICS_DURATION_MS = 60 * 60_000;
/** The calendar alarm fires this long before the start. */
export const ICS_ALARM_BEFORE_MIN = 15;

/** `20261220T153000Z` for an epoch ms. */
export function icsDateTime(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** Escapes a TEXT value: backslash, semicolon, comma and line breaks. */
export function icsEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Bytes a character takes in UTF-8. */
function utf8Size(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

/** Folds a content line at 75 octets with CRLF + space, never inside a UTF-8 sequence. */
export function icsFold(line: string): string {
  const parts: string[] = [];
  let current = '';
  let bytes = 0;
  // The first line may hold 75 octets, each continuation 74 (the leading space counts).
  let limit = 75;
  for (const char of line) {
    const size = utf8Size(char);
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
      limit = 74;
    }
    current += char;
    bytes += size;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

/** The link the event points at: the join link once the room is open, else the lobby. `baseUrl` is the app's base (…/bingo/). */
export function gameNightLink(baseUrl: string, roomCode?: string | null): string {
  const base = baseUrl.replace(/[?#].*$/, '').replace(/\/*$/, '/');
  return base + (roomCode ? `join/${encodeURIComponent(roomCode)}` : 'lobby');
}

/** The whole `.ics` file, CRLF line ends. `nowMs` stamps DTSTAMP. */
export function buildGameNightIcs(night: IcsGameNight, baseUrl: string, nowMs: number): string {
  const link = gameNightLink(baseUrl, night.roomCode);
  const summary = night.title.trim() ? `Bingo: ${night.title.trim()}` : `Bingo game night with ${night.hostName}`;
  const description = [
    `${night.hostName} is hosting a Bingo Party game night.`,
    night.roomCode ? `Room ${night.roomCode} is open: ${link}` : `Open the app to join when it starts: ${link}`,
  ].join('\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bingo Party//Game night//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:gamenight-${night.id}@bingo-party`,
    `DTSTAMP:${icsDateTime(nowMs)}`,
    `DTSTART:${icsDateTime(night.startsAt)}`,
    `DTEND:${icsDateTime(night.startsAt + ICS_DURATION_MS)}`,
    `SUMMARY:${icsEscape(summary)}`,
    `DESCRIPTION:${icsEscape(description)}`,
    `LOCATION:${icsEscape(link)}`,
    `URL:${link}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `TRIGGER:-PT${ICS_ALARM_BEFORE_MIN}M`,
    `DESCRIPTION:${icsEscape(`${summary} starts in ${ICS_ALARM_BEFORE_MIN} minutes`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(icsFold).join('\r\n')}\r\n`;
}

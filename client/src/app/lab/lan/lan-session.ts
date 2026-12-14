import { WritableSignal, computed, signal } from '@angular/core';
import { createPeer, LanLink, PeerFactory } from '../../lan/lan-link';

export { LanLink } from '../../lan/lan-link';
export type { LinkStatus, PeerFactory } from '../../lan/lan-link';

/**
 * LAN play proof of concept: one phone (the host) is the authority, up to
 * three guests connect to it over WebRTC data channels on the same Wi-Fi or
 * hotspot (see lan/lan-link.ts). The demo state is a shared counter and a
 * chat; the host applies every change and broadcasts the result.
 */

export const MAX_GUESTS = 3;
export const MAX_CHAT = 30;
export const MAX_TEXT = 200;
export const MAX_NAME = 20;

export interface ChatLine {
  from: string;
  text: string;
}

export interface LanState {
  counter: number;
  chat: ChatLine[];
  players: string[];
}

export type LanMessage =
  | { t: 'hello'; name: string }
  | { t: 'inc' }
  | { t: 'chat'; text: string }
  | { t: 'state'; state: LanState }
  | { t: 'ping'; at: number }
  | { t: 'pong'; at: number };

type DemoLink = LanLink<LanMessage, LanMessage>;

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() && v.length <= max * 2 ? v.trim().slice(0, max) : null;

/** Validates a message from the other phone; anything odd is dropped. */
export function parseMessage(raw: unknown): LanMessage | null {
  if (typeof raw !== 'string' || raw.length > 16_384) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  return m && typeof m === 'object' ? parseFields(m as Record<string, unknown>) : null;
}

/** The same rules for a message the link already read as JSON. */
export function parseFields(m: Record<string, unknown>): LanMessage | null {
  switch (m['t']) {
    case 'hello': {
      const name = text(m['name'], MAX_NAME);
      return name ? { t: 'hello', name } : null;
    }
    case 'inc':
      return { t: 'inc' };
    case 'chat': {
      const t = text(m['text'], MAX_TEXT);
      return t ? { t: 'chat', text: t } : null;
    }
    case 'ping':
    case 'pong':
      return typeof m['at'] === 'number' && Number.isFinite(m['at']) ? { t: m['t'], at: m['at'] } : null;
    case 'state': {
      const s = m['state'] as Record<string, unknown> | undefined;
      if (!s || typeof s['counter'] !== 'number' || !Array.isArray(s['chat']) || !Array.isArray(s['players'])) return null;
      const chat = (s['chat'] as unknown[])
        .slice(-MAX_CHAT)
        .map((c) => {
          const line = c as Record<string, unknown>;
          const from = text(line?.['from'], MAX_NAME);
          const body = text(line?.['text'], MAX_TEXT);
          return from && body ? { from, text: body } : null;
        })
        .filter((c): c is ChatLine => c !== null);
      const players = (s['players'] as unknown[]).map((p) => text(p, MAX_NAME)).filter((p): p is string => !!p).slice(0, MAX_GUESTS + 1);
      return { t: 'state', state: { counter: s['counter'], chat, players } };
    }
    default:
      return null;
  }
}

export interface GuestSlot {
  id: number;
  link: DemoLink;
  name: WritableSignal<string | null>;
  offerCode: WritableSignal<string | null>;
}

/** The host's side: authority over the demo state, one link per guest. */
export class LanHost {
  readonly slots = signal<GuestSlot[]>([]);
  readonly counter = signal(0);
  readonly chat = signal<ChatLine[]>([]);
  readonly players = computed(() => [
    this.name,
    ...this.slots()
      .filter((s) => s.link.status() === 'open')
      .map((s) => s.name() ?? `Player ${s.id}`),
  ]);
  readonly activeGuests = computed(() => this.slots().filter((s) => !['lost', 'failed'].includes(s.link.status())).length);
  private nextId = 1;

  constructor(
    readonly name: string,
    private readonly factory: PeerFactory = createPeer,
  ) {}

  /** A new guest slot with its offer code, or null when the room is full. */
  async addGuest(): Promise<GuestSlot | null> {
    if (this.activeGuests() >= MAX_GUESTS) return null;
    const slot: GuestSlot = { id: this.nextId++, link: new LanLink(parseFields, this.factory), name: signal(null), offerCode: signal(null) };
    slot.link.onMessage = (msg) => this.fromGuest(slot, msg);
    slot.link.onOpen = () => this.broadcast();
    this.slots.update((s) => [...s.filter((x) => !['lost', 'failed'].includes(x.link.status())), slot]);
    try {
      slot.offerCode.set(await slot.link.offer());
    } catch (err) {
      // A slot stuck in 'preparing' would still count as active and has no Remove button.
      slot.link.close();
      this.slots.update((s) => s.filter((x) => x !== slot));
      throw err;
    }
    return slot;
  }

  remove(slot: GuestSlot): void {
    slot.link.close();
    this.slots.update((s) => s.filter((x) => x !== slot));
    this.broadcast();
  }

  increment(): void {
    this.counter.update((n) => n + 1);
    this.broadcast();
  }

  say(text: string): void {
    const t = text.trim().slice(0, MAX_TEXT);
    if (!t) return;
    this.chat.update((c) => [...c, { from: this.name, text: t }].slice(-MAX_CHAT));
    this.broadcast();
  }

  close(): void {
    for (const s of this.slots()) s.link.close();
  }

  private fromGuest(slot: GuestSlot, msg: LanMessage): void {
    if (msg.t === 'hello') slot.name.set(msg.name);
    else if (msg.t === 'inc') this.counter.update((n) => n + 1);
    else if (msg.t === 'chat') {
      this.chat.update((c) => [...c, { from: slot.name() ?? `Player ${slot.id}`, text: msg.text }].slice(-MAX_CHAT));
    } else return;
    this.broadcast();
  }

  private broadcast(): void {
    const state: LanState = { counter: this.counter(), chat: this.chat(), players: this.players() };
    for (const s of this.slots()) s.link.send({ t: 'state', state });
  }
}

/** A guest's side: sends intents, shows whatever state the host broadcasts. */
export class LanGuest {
  readonly link: DemoLink;
  readonly state = signal<LanState>({ counter: 0, chat: [], players: [] });

  constructor(
    readonly name: string,
    factory: PeerFactory = createPeer,
  ) {
    this.link = new LanLink(parseFields, factory);
    this.link.onOpen = () => this.link.send({ t: 'hello', name });
    this.link.onMessage = (msg) => {
      if (msg.t === 'state') this.state.set(msg.state);
    };
  }

  answer(offerCode: string): Promise<string> {
    return this.link.answer(offerCode);
  }

  increment(): void {
    this.link.send({ t: 'inc' });
  }

  say(text: string): void {
    const t = text.trim().slice(0, MAX_TEXT);
    if (t) this.link.send({ t: 'chat', text: t });
  }

  close(): void {
    this.link.close();
  }
}

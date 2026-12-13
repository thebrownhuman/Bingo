import { WritableSignal, computed, signal } from '@angular/core';
import { decodeSignal, encodeSignal, SignalCodeError } from './signal-codec';

/**
 * LAN play proof of concept: one phone (the host) is the authority, up to
 * three guests connect to it over WebRTC data channels on the same Wi-Fi or
 * hotspot. No STUN/TURN and no signalling server: offers and answers travel
 * as QR codes (see signal-codec.ts). The demo state is a shared counter and a
 * chat; the host applies every change and broadcasts the result.
 */

export const MAX_GUESTS = 3;
export const PING_EVERY_MS = 2000;
/** No message from the other phone for this long: show it as not responding. */
export const STALE_AFTER_MS = 6000;
/** The host gave up waiting for a guest it scanned. */
export const CONNECT_TIMEOUT_MS = 20_000;
/** Candidate gathering never takes long without STUN; this caps a slow interface. */
export const GATHER_TIMEOUT_MS = 4000;
export const MAX_CHAT = 30;
export const MAX_TEXT = 200;
export const MAX_NAME = 20;

export type LinkStatus = 'preparing' | 'waiting' | 'connecting' | 'open' | 'lost' | 'failed';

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

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() && v.length <= max * 2 ? v.trim().slice(0, max) : null;

/** Validates a message from the other phone; anything odd is dropped. */
export function parseMessage(raw: unknown): LanMessage | null {
  if (typeof raw !== 'string' || raw.length > 16_384) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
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

export type PeerFactory = () => RTCPeerConnection;

/** Host candidates only: no STUN, no TURN, nothing that needs the internet. */
export const createPeer: PeerFactory = () => new RTCPeerConnection({ iceServers: [] });

/** Resolves once ICE gathering is done (or after {@link GATHER_TIMEOUT_MS}). */
export function gathered(pc: RTCPeerConnection, ms = GATHER_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    const timer = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

/**
 * One phone-to-phone link: a peer connection plus a negotiated data channel
 * (id 0 on both sides, so the guest needn't wait for `ondatachannel`), a
 * ping every 2 s for the round-trip time, and a staleness flag.
 */
export class LanLink {
  readonly status = signal<LinkStatus>('preparing');
  /** Last measured round trip in ms. */
  readonly rtt = signal<number | null>(null);
  /** Nothing heard for {@link STALE_AFTER_MS} while open. */
  readonly stale = signal(false);
  readonly error = signal<string | null>(null);

  onMessage: (msg: LanMessage) => void = () => undefined;
  onOpen: () => void = () => undefined;

  private readonly pc: RTCPeerConnection;
  private readonly dc: RTCDataChannel;
  private lastHeard = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(factory: PeerFactory = createPeer) {
    this.pc = factory();
    this.dc = this.pc.createDataChannel('bingo', { negotiated: true, id: 0, ordered: true });
    this.dc.onopen = () => this.opened();
    this.dc.onclose = () => this.ended('lost');
    this.dc.onmessage = (e) => this.received(e.data);
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (s === 'failed') this.ended(this.status() === 'open' ? 'lost' : 'failed');
    };
  }

  /** Host: makes the offer code for one guest. */
  async offer(): Promise<string> {
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await gathered(this.pc);
    const code = await encodeSignal(this.pc.localDescription!.sdp, 'offer');
    this.status.set('waiting');
    return code;
  }

  /** Guest: takes the host's offer code, returns the reply code to show. */
  async answer(offerCode: string): Promise<string> {
    await this.pc.setRemoteDescription(await decodeSignal(offerCode, 'offer'));
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await gathered(this.pc);
    const code = await encodeSignal(this.pc.localDescription!.sdp, 'answer');
    this.status.set('waiting');
    return code;
  }

  /** Host: takes the guest's reply code; the link opens in a moment or fails after {@link CONNECT_TIMEOUT_MS}. */
  async accept(answerCode: string): Promise<void> {
    const desc = await decodeSignal(answerCode, 'answer');
    if (this.pc.signalingState !== 'have-local-offer') {
      throw new SignalCodeError('wrong-kind', 'This player already used a reply code. Add a new player instead.');
    }
    await this.pc.setRemoteDescription(desc);
    if (this.status() !== 'open') this.status.set('connecting');
    this.connectTimer = setTimeout(() => {
      if (this.status() === 'connecting') this.ended('failed');
    }, CONNECT_TIMEOUT_MS);
  }

  /** This side's full SDP once made (for the size report). */
  localSdp(): string | null {
    return this.pc.localDescription?.sdp ?? null;
  }

  send(msg: LanMessage): void {
    if (this.dc.readyState === 'open') this.dc.send(JSON.stringify(msg));
  }

  close(): void {
    this.stopTimers();
    this.dc.onclose = null;
    this.dc.close();
    this.pc.close();
    if (this.status() !== 'failed') this.status.set('lost');
  }

  private opened(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.status.set('open');
    this.lastHeard = Date.now();
    this.ping();
    this.pinger = setInterval(() => this.ping(), PING_EVERY_MS);
    this.onOpen();
  }

  private ping(): void {
    this.stale.set(this.status() === 'open' && Date.now() - this.lastHeard > STALE_AFTER_MS);
    this.send({ t: 'ping', at: performance.now() });
  }

  private received(data: unknown): void {
    const msg = parseMessage(data);
    if (!msg) return;
    this.lastHeard = Date.now();
    this.stale.set(false);
    if (msg.t === 'ping') this.send({ t: 'pong', at: msg.at });
    else if (msg.t === 'pong') this.rtt.set(Math.max(0, Math.round(performance.now() - msg.at)));
    else this.onMessage(msg);
  }

  private ended(status: 'lost' | 'failed'): void {
    if (this.status() === 'lost' || this.status() === 'failed') return;
    this.stopTimers();
    this.stale.set(false);
    this.status.set(status);
    this.error.set(
      status === 'failed'
        ? "Couldn't connect. Check both phones are on the same Wi-Fi or hotspot, then try again with a new code."
        : 'The connection dropped. A phone may have locked its screen or left the Wi-Fi.',
    );
  }

  private stopTimers(): void {
    if (this.pinger) clearInterval(this.pinger);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.pinger = this.connectTimer = null;
  }
}

export interface GuestSlot {
  id: number;
  link: LanLink;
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
    const slot: GuestSlot = { id: this.nextId++, link: new LanLink(this.factory), name: signal(null), offerCode: signal(null) };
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
  readonly link: LanLink;
  readonly state = signal<LanState>({ counter: 0, chat: [], players: [] });

  constructor(
    readonly name: string,
    factory: PeerFactory = createPeer,
  ) {
    this.link = new LanLink(factory);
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

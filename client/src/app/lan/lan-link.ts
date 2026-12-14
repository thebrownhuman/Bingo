import { signal } from '@angular/core';
import { decodeSignal, encodeSignal, SignalCodeError } from './signal-codec';

/**
 * One phone-to-phone link for play with no internet: a WebRTC peer
 * connection with no STUN or TURN (host candidates only, so phones on one
 * Wi-Fi or hotspot reach each other directly) and one negotiated data channel.
 * Offers and answers travel as short codes (see signal-codec.ts), shown as QR
 * codes or pasted. What travels over the channel is JSON; the link answers
 * pings itself and hands every other object to its `parse` function, so each
 * use (the lab, the game) keeps its own message rules.
 */

export const PING_EVERY_MS = 2000;
/** No message from the other phone for this long: show it as not responding. */
export const STALE_AFTER_MS = 6000;
/** The host gave up waiting for a guest it scanned. */
export const CONNECT_TIMEOUT_MS = 20_000;
/** Candidate gathering never takes long without STUN; this caps a slow interface. */
export const GATHER_TIMEOUT_MS = 4000;
/** Bigger frames are dropped unread: a whole game state is a few kilobytes. */
export const MAX_FRAME = 65_536;

export type LinkStatus = 'preparing' | 'waiting' | 'connecting' | 'open' | 'lost' | 'failed';

/** Reads one message from the other phone; null drops it. */
export type MessageParser<T> = (message: Record<string, unknown>) => T | null;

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

/** Whether this browser can make direct phone-to-phone links at all. */
export function hasWebRtc(win: object): boolean {
  return typeof (win as { RTCPeerConnection?: unknown }).RTCPeerConnection === 'function';
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A peer connection plus a negotiated data channel (id 0 on both sides, so
 * the guest needn't wait for `ondatachannel`), a ping every 2 s for the
 * round-trip time, and a staleness flag.
 */
export class LanLink<In, Out extends object = object> {
  readonly status = signal<LinkStatus>('preparing');
  /** Last measured round trip in ms. */
  readonly rtt = signal<number | null>(null);
  /** Nothing heard for {@link STALE_AFTER_MS} while open. */
  readonly stale = signal(false);
  readonly error = signal<string | null>(null);

  onMessage: (msg: In) => void = () => undefined;
  onOpen: () => void = () => undefined;
  /** The link is gone for good: it dropped after opening ('lost') or never opened ('failed'). */
  onEnd: (status: 'lost' | 'failed') => void = () => undefined;

  private readonly pc: RTCPeerConnection;
  private readonly dc: RTCDataChannel;
  private lastHeard = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly parse: MessageParser<In>,
    factory: PeerFactory = createPeer,
  ) {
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

  /** Sends one message if the channel is open; false when it wasn't. */
  send(msg: Out): boolean {
    if (this.dc.readyState !== 'open') return false;
    this.dc.send(JSON.stringify(msg));
    return true;
  }

  /** Closes the link from this side. `onEnd` is not called: the caller knows. */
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
    this.sendRaw({ t: 'ping', at: performance.now() });
  }

  private sendRaw(msg: object): void {
    if (this.dc.readyState === 'open') this.dc.send(JSON.stringify(msg));
  }

  private received(data: unknown): void {
    if (typeof data !== 'string' || data.length > MAX_FRAME) return;
    let m: unknown;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;
    const fields = m as Record<string, unknown>;
    if (fields['t'] === 'ping' || fields['t'] === 'pong') {
      if (!finite(fields['at'])) return;
      this.heard();
      if (fields['t'] === 'ping') this.sendRaw({ t: 'pong', at: fields['at'] });
      else this.rtt.set(Math.max(0, Math.round(performance.now() - fields['at'])));
      return;
    }
    const msg = this.parse(fields);
    if (msg === null) return;
    this.heard();
    this.onMessage(msg);
  }

  private heard(): void {
    this.lastHeard = Date.now();
    this.stale.set(false);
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
    this.onEnd(status);
  }

  private stopTimers(): void {
    if (this.pinger) clearInterval(this.pinger);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.pinger = this.connectTimer = null;
  }
}

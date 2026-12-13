/**
 * Packs a WebRTC data-channel offer or answer into a short code that fits a
 * scannable QR (alphanumeric mode), and unpacks it into an SDP the browser
 * accepts. With no internet there is no signalling server: the host shows an
 * offer code, the guest scans it and shows an answer code, the host scans that.
 *
 * Only what a data-channel-only session needs survives: ICE ufrag and pwd,
 * the DTLS sha-256 fingerprint, the setup role, the mid, and the UDP host
 * candidates (IPv4, IPv6, or an mDNS `uuid.local` name). The rest of the SDP
 * is rebuilt from a fixed template on the other side.
 *
 * Wire format: `BL1O` (offer) or `BL1A` (answer), then base45 of
 * `[flag][body...]`, where flag 0 = body raw, 1 = body deflate-raw (whichever
 * is shorter). The body ends with a 16-bit checksum so a truncated paste or a
 * misread code fails loudly instead of producing a broken SDP.
 */

export type SignalKind = 'offer' | 'answer';
type Setup = 'actpass' | 'active' | 'passive';

export interface SignalCandidate {
  /** IPv4 / IPv6 literal, or an mDNS host name ending in `.local`. */
  address: string;
  port: number;
}

export interface SignalEssentials {
  kind: SignalKind;
  ufrag: string;
  pwd: string;
  /** 32 bytes of the sha-256 DTLS certificate fingerprint. */
  fingerprint: Uint8Array;
  setup: Setup;
  mid: string;
  candidates: SignalCandidate[];
}

export const CODE_PREFIX: Record<SignalKind, string> = { offer: 'BL1O', answer: 'BL1A' };

/** More candidates than this only make the QR bigger; one usable address is enough. */
export const MAX_CANDIDATES = 6;

/** Thrown for anything that isn't a whole, valid code of the expected kind. */
export class SignalCodeError extends Error {
  constructor(readonly reason: 'not-ours' | 'wrong-kind' | 'damaged' | 'unsupported', message: string) {
    super(message);
    this.name = 'SignalCodeError';
  }
}

const DAMAGED = 'The code is damaged or incomplete.';
const SETUPS: Setup[] = ['actpass', 'active', 'passive'];
const CAND_V4 = 4;
const CAND_V6 = 6;
const CAND_MDNS = 0x6d; // 'm': 16-byte uuid + ".local"
const CAND_NAME = 0x6e; // 'n': any other host name, length-prefixed

// ---------------------------------------------------------------- SDP parsing

/** Pulls the essentials out of a browser-made SDP. Throws if something we need is missing. */
export function sdpEssentials(sdp: string, kind: SignalKind): SignalEssentials {
  const lines = sdp.split(/\r?\n/);
  const attr = (name: string) => lines.find((l) => l.startsWith(`a=${name}:`))?.slice(name.length + 3).trim();
  const ufrag = attr('ice-ufrag');
  const pwd = attr('ice-pwd');
  const fp = attr('fingerprint');
  const setup = attr('setup') as Setup | undefined;
  const mid = attr('mid') ?? '0';
  if (!ufrag || !pwd || !fp || !setup) throw new SignalCodeError('unsupported', 'The connection details are incomplete.');
  const [algo, hex] = fp.split(/\s+/);
  if (algo.toLowerCase() !== 'sha-256' || !hex) throw new SignalCodeError('unsupported', `Unsupported fingerprint ${algo}.`);
  const fingerprint = new Uint8Array(hex.split(':').map((h) => parseInt(h, 16)));
  if (fingerprint.length !== 32 || fingerprint.some((b) => Number.isNaN(b))) {
    throw new SignalCodeError('unsupported', 'Bad DTLS fingerprint.');
  }
  if (!SETUPS.includes(setup)) throw new SignalCodeError('unsupported', `Unsupported setup ${setup}.`);

  const seen = new Set<string>();
  const candidates: SignalCandidate[] = [];
  for (const line of lines) {
    // a=candidate:<foundation> <component> <proto> <priority> <address> <port> typ <type> ...
    const m = /^a=candidate:\S+ (\d+) (\S+) \d+ (\S+) (\d+) typ (\S+)/i.exec(line);
    if (!m || m[1] !== '1' || m[2].toLowerCase() !== 'udp') continue;
    const [address, port] = [m[3], Number(m[4])];
    if (m[5] !== 'host' && m[5] !== 'srflx' && m[5] !== 'prflx') continue;
    const key = `${address} ${port}`;
    if (seen.has(key) || port < 1 || port > 65535 || !addressKind(address)) continue;
    seen.add(key);
    candidates.push({ address, port });
  }
  // IPv4 first: phone hotspots and home Wi-Fi always route it.
  candidates.sort((a, b) => rank(a.address) - rank(b.address));
  return { kind, ufrag, pwd, fingerprint, setup, mid, candidates: candidates.slice(0, MAX_CANDIDATES) };
}

function rank(address: string): number {
  const kind = addressKind(address);
  return kind === CAND_V4 ? 0 : kind === CAND_MDNS || kind === CAND_NAME ? 1 : 2;
}

const UUID_LOCAL = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;

function addressKind(address: string): number | null {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return CAND_V4;
  if (address.includes(':')) return parseIpv6(address) ? CAND_V6 : null;
  if (UUID_LOCAL.test(address)) return CAND_MDNS;
  if (/^[A-Za-z0-9.-]{1,253}$/.test(address)) return CAND_NAME;
  return null;
}

/** Rebuilds an SDP the browser accepts for a data-channel-only session. */
export function essentialsToSdp(e: SignalEssentials): string {
  const fp = [...e.fingerprint].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
  const session = Math.floor(Math.random() * 2 ** 31);
  const lines = [
    'v=0',
    `o=- ${session} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `a=group:BUNDLE ${e.mid}`,
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    ...e.candidates.map(
      (c, i) => `a=candidate:${i + 1} 1 udp ${2122260223 - i} ${c.address} ${c.port} typ host generation 0`,
    ),
    'a=end-of-candidates',
    `a=ice-ufrag:${e.ufrag}`,
    `a=ice-pwd:${e.pwd}`,
    `a=fingerprint:sha-256 ${fp}`,
    `a=setup:${e.setup}`,
    `a=mid:${e.mid}`,
    'a=sctp-port:5000',
    'a=max-message-size:262144',
  ];
  return lines.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- binary

export function packEssentials(e: SignalEssentials): Uint8Array {
  const out: number[] = [];
  const str = (s: string) => {
    const bytes = new TextEncoder().encode(s);
    if (bytes.length > 255) throw new SignalCodeError('unsupported', 'Value too long.');
    out.push(bytes.length, ...bytes);
  };
  out.push((e.kind === 'answer' ? 0x80 : 0) | SETUPS.indexOf(e.setup));
  str(e.ufrag);
  str(e.pwd);
  out.push(...e.fingerprint);
  str(e.mid);
  out.push(e.candidates.length);
  for (const c of e.candidates) {
    const kind = addressKind(c.address);
    if (kind === CAND_V4) out.push(CAND_V4, ...c.address.split('.').map(Number));
    else if (kind === CAND_V6) out.push(CAND_V6, ...parseIpv6(c.address)!);
    else if (kind === CAND_MDNS) out.push(CAND_MDNS, ...hexBytes(UUID_LOCAL.exec(c.address)!.slice(1).join('')));
    else {
      out.push(CAND_NAME);
      str(c.address);
    }
    out.push(c.port >> 8, c.port & 0xff);
  }
  const sum = checksum(out);
  out.push(sum >> 8, sum & 0xff);
  return new Uint8Array(out);
}

export function unpackEssentials(bytes: Uint8Array): SignalEssentials {
  const damaged = () => new SignalCodeError('damaged', DAMAGED);
  if (bytes.length < 3) throw damaged();
  const body = bytes.subarray(0, bytes.length - 2);
  const sum = (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1];
  if (checksum(body) !== sum) throw damaged();
  let i = 0;
  const take = (n: number) => {
    if (i + n > body.length) throw damaged();
    const part = body.subarray(i, i + n);
    i += n;
    return part;
  };
  const str = () => new TextDecoder().decode(take(take(1)[0]));
  const head = take(1)[0];
  const setup = SETUPS[head & 0x03];
  if (!setup) throw damaged();
  const kind: SignalKind = head & 0x80 ? 'answer' : 'offer';
  const ufrag = str();
  const pwd = str();
  const fingerprint = new Uint8Array(take(32));
  const mid = str();
  const count = take(1)[0];
  const candidates: SignalCandidate[] = [];
  for (let n = 0; n < count; n++) {
    const type = take(1)[0];
    let address: string;
    if (type === CAND_V4) address = [...take(4)].join('.');
    else if (type === CAND_V6) address = formatIpv6(take(16));
    else if (type === CAND_MDNS) {
      const h = [...take(16)].map((b) => b.toString(16).padStart(2, '0')).join('');
      address = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
    } else if (type === CAND_NAME) address = str();
    else throw damaged();
    const [hi, lo] = take(2);
    candidates.push({ address, port: (hi << 8) | lo });
  }
  if (i !== body.length) throw damaged();
  return { kind, ufrag, pwd, fingerprint, setup, mid, candidates };
}

/** Fletcher-16: cheap, and catches the truncations and swaps a bad paste makes. */
function checksum(bytes: ArrayLike<number>): number {
  let a = 0;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 255;
    b = (b + a) % 255;
  }
  return (b << 8) | a;
}

function hexBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

/** 16 bytes for an IPv6 literal (zone ids dropped), or null if it isn't one. */
export function parseIpv6(address: string): number[] | null {
  const addr = address.replace(/%.*$/, '').replace(/^\[|\]$/g, '');
  if (!/^[0-9a-f:.]+$/i.test(addr)) return null;
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const groups = (s: string) => (s ? s.split(':') : []);
  const toWords = (parts: string[]): number[] | null => {
    const words: number[] = [];
    for (const p of parts) {
      if (p.includes('.')) {
        const v4 = p.split('.').map(Number);
        if (v4.length !== 4 || v4.some((n) => !(n >= 0 && n <= 255))) return null;
        words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(p)) return null;
        words.push(parseInt(p, 16));
      }
    }
    return words;
  };
  const head = toWords(groups(halves[0]));
  const tail = halves.length === 2 ? toWords(groups(halves[1])) : [];
  if (!head || !tail) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const words = [...head, ...Array(fill).fill(0), ...tail];
  return words.flatMap((w) => [w >> 8, w & 0xff]);
}

function formatIpv6(bytes: Uint8Array): string {
  const words: string[] = [];
  for (let i = 0; i < 16; i += 2) words.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  return words.join(':');
}

// ---------------------------------------------------------------- base45 (RFC 9285)

const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

export function base45Encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      let n = bytes[i] * 256 + bytes[i + 1];
      const c = n % 45;
      n = (n - c) / 45;
      const d = n % 45;
      const e = (n - d) / 45;
      out += B45[c] + B45[d] + B45[e];
    } else {
      const n = bytes[i];
      out += B45[n % 45] + B45[Math.floor(n / 45)];
    }
  }
  return out;
}

export function base45Decode(text: string): Uint8Array {
  const vals = [...text].map((ch) => B45.indexOf(ch));
  if (vals.some((v) => v < 0) || text.length % 3 === 1) throw new SignalCodeError('damaged', DAMAGED);
  const out: number[] = [];
  for (let i = 0; i < vals.length; i += 3) {
    if (i + 2 < vals.length) {
      const n = vals[i] + vals[i + 1] * 45 + vals[i + 2] * 2025;
      if (n > 0xffff) throw new SignalCodeError('damaged', DAMAGED);
      out.push(n >> 8, n & 0xff);
    } else {
      const n = vals[i] + vals[i + 1] * 45;
      if (n > 0xff) throw new SignalCodeError('damaged', DAMAGED);
      out.push(n);
    }
  }
  return new Uint8Array(out);
}

// ---------------------------------------------------------------- compression

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const piped = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

const canDeflate = () => typeof CompressionStream === 'function';

export async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  return pipe(bytes, new CompressionStream('deflate-raw'));
}

export async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') throw new SignalCodeError('unsupported', 'This browser can\'t unpack the code.');
  return pipe(bytes, new DecompressionStream('deflate-raw'));
}

/** `[0, ...raw]` or `[1, ...deflated]`, whichever is shorter. */
async function shrink(bytes: Uint8Array): Promise<Uint8Array> {
  const packed = canDeflate() ? await deflate(bytes).catch(() => null) : null;
  const useDeflate = packed !== null && packed.length < bytes.length;
  const body = useDeflate ? packed : bytes;
  const out = new Uint8Array(body.length + 1);
  out[0] = useDeflate ? 1 : 0;
  out.set(body, 1);
  return out;
}

async function unshrink(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] === 0) return bytes.subarray(1);
  if (bytes[0] === 1) {
    try {
      return await inflate(bytes.subarray(1));
    } catch (err) {
      if (err instanceof SignalCodeError) throw err;
      throw new SignalCodeError('damaged', DAMAGED);
    }
  }
  throw new SignalCodeError('damaged', DAMAGED);
}

// ---------------------------------------------------------------- public API

/** SDP from `pc.localDescription` → the code to show as a QR (and to copy). */
export async function encodeSignal(sdp: string, kind: SignalKind): Promise<string> {
  const e = sdpEssentials(sdp, kind);
  if (!e.candidates.length) {
    throw new SignalCodeError('unsupported', 'No network address found. Join a Wi-Fi network or turn on the hotspot, then try again.');
  }
  return CODE_PREFIX[kind] + base45Encode(await shrink(packEssentials(e)));
}

/** True if this text looks like one of our codes of this kind (for the scanner's accept test). */
export function looksLikeSignal(text: string, kind: SignalKind): boolean {
  return clean(text).startsWith(CODE_PREFIX[kind]);
}

/** A scanned or pasted code → the SDP to pass to `setRemoteDescription`. */
export async function decodeSignal(text: string, kind: SignalKind): Promise<RTCSessionDescriptionInit> {
  const raw = clean(text);
  const other: SignalKind = kind === 'offer' ? 'answer' : 'offer';
  if (raw.startsWith(CODE_PREFIX[other])) {
    throw new SignalCodeError(
      'wrong-kind',
      kind === 'offer' ? "That's a reply code. Scan the code on the host's phone." : "That's a host code. Scan the reply on the guest's phone.",
    );
  }
  if (!raw.startsWith(CODE_PREFIX[kind])) throw new SignalCodeError('not-ours', "That's not a Bingo LAN code.");
  try {
    const e = unpackEssentials(await unshrink(base45Decode(raw.slice(CODE_PREFIX[kind].length))));
    if (e.kind !== kind) throw new SignalCodeError('wrong-kind', 'That code is for the other phone.');
    return { type: kind, sdp: essentialsToSdp(e) };
  } catch (err) {
    throw err instanceof SignalCodeError ? err : new SignalCodeError('damaged', DAMAGED);
  }
}

/**
 * Line breaks and tabs from a paste are never part of a code, nor are spaces
 * around it. (Base45 has a space in its alphabet, but never as the last
 * character: a final triple's last digit is at most 32, a final pair's at most 5.)
 */
function clean(text: string): string {
  return text.replace(/[\r\n\t]/g, '').trim();
}
/** Sizes for the report and the lab's details panel. */
export async function measureSignal(sdp: string, kind: SignalKind): Promise<{ sdpChars: number; fullCodeChars: number; codeChars: number }> {
  const full = await shrink(new TextEncoder().encode(sdp));
  const code = await encodeSignal(sdp, kind);
  return { sdpChars: sdp.length, fullCodeChars: CODE_PREFIX[kind].length + base45Encode(full).length, codeChars: code.length };
}

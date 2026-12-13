import {
  base45Decode, base45Encode, CODE_PREFIX, decodeSignal, encodeSignal, essentialsToSdp, looksLikeSignal, MAX_CANDIDATES,
  measureSignal, packEssentials, parseIpv6, sdpEssentials, SignalCodeError, unpackEssentials,
} from './signal-codec';

const FP = 'B3:28:89:ED:C6:BC:36:EB:19:DB:E4:3C:1D:19:E1:A7:98:07:FD:E0:C8:21:53:DA:E8:F1:42:CC:A7:BD:A1:33';

/** Chrome on a phone with camera permission: real IPv4 + IPv6, plus a TCP candidate we drop. */
const CHROME_OFFER = [
  'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=extmap-allow-mixed',
  'a=msid-semantic: WMS', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
  'a=candidate:1467250027 1 udp 2122260223 192.168.43.12 51702 typ host generation 0 network-id 1 network-cost 10',
  'a=candidate:842163049 1 udp 2122194687 2409:4060:2d8e:5a1b::1f 51703 typ host generation 0 network-id 2',
  'a=candidate:467250027 1 tcp 1518280447 192.168.43.12 9 typ host tcptype active generation 0',
  'a=ice-ufrag:92sY', 'a=ice-pwd:ploOJ/UaVK6dI5mqP2sW27F5', 'a=ice-options:trickle',
  `a=fingerprint:sha-256 ${FP}`, 'a=setup:actpass', 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', '',
].join('\r\n');

/** Chrome without camera permission: mDNS names only. */
const MDNS_ANSWER = CHROME_OFFER.replace(/a=candidate:.*\r\n/g, '')
  .replace('c=IN IP4 0.0.0.0\r\n', 'c=IN IP4 0.0.0.0\r\na=candidate:1 1 udp 2113937151 8576447d-4419-4116-8ec2-8365984e9cec.local 49735 typ host generation 0\r\n')
  .replace('a=setup:actpass', 'a=setup:active');

/** Firefox style: upper-case UDP, session-level fingerprint, long ufrag. */
const FIREFOX_OFFER = [
  'v=0', 'o=mozilla...THIS_IS_SDPARTA-99.0 1 0 IN IP4 0.0.0.0', 's=-', 't=0 0', `a=fingerprint:sha-256 ${FP}`,
  'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
  'a=candidate:0 1 UDP 2122252543 172.20.10.2 54321 typ host', 'a=sendrecv', 'a=ice-pwd:1f3c5e7a9b0d2f4e6a8c0b1d3f5e7a9b',
  'a=ice-ufrag:7a9b0d2f', 'a=mid:0', 'a=setup:actpass', 'a=sctp-port:5000', '',
].join('\r\n');

describe('signal codec', () => {
  it('base45 matches the RFC 9285 examples and round-trips', () => {
    const enc = (s: string) => base45Encode(new TextEncoder().encode(s));
    expect(enc('AB')).toBe('BB8');
    expect(enc('Hello!!')).toBe('%69 VD92EX0');
    expect(enc('base-45')).toBe('UJCLQE7W581');
    expect(new TextDecoder().decode(base45Decode('QED8WEX0'))).toBe('ietf!');
    const bytes = new Uint8Array(257).map((_, i) => (i * 37) & 0xff);
    expect([...base45Decode(base45Encode(bytes))]).toEqual([...bytes]);
    expect(() => base45Decode('ab')).toThrowError(SignalCodeError);
    expect(() => base45Decode('GGW')).toThrowError(SignalCodeError); // 65535 < value
  });

  it('keeps only what a data channel needs from a Chrome offer', () => {
    const e = sdpEssentials(CHROME_OFFER, 'offer');
    expect(e.ufrag).toBe('92sY');
    expect(e.pwd).toBe('ploOJ/UaVK6dI5mqP2sW27F5');
    expect(e.setup).toBe('actpass');
    expect(e.mid).toBe('0');
    expect(e.fingerprint.length).toBe(32);
    expect(e.candidates).toEqual([
      { address: '192.168.43.12', port: 51702 },
      { address: '2409:4060:2d8e:5a1b::1f', port: 51703 },
    ]);
  });

  it('reads Firefox-style SDP (session-level fingerprint, UDP in caps)', () => {
    const e = sdpEssentials(FIREFOX_OFFER, 'offer');
    expect(e.ufrag).toBe('7a9b0d2f');
    expect(e.candidates).toEqual([{ address: '172.20.10.2', port: 54321 }]);
  });

  it('packs and unpacks IPv4, IPv6 and mDNS candidates exactly', () => {
    for (const [sdp, kind] of [[CHROME_OFFER, 'offer'], [MDNS_ANSWER, 'answer'], [FIREFOX_OFFER, 'offer']] as const) {
      const e = sdpEssentials(sdp, kind);
      const back = unpackEssentials(packEssentials(e));
      expect(back.kind).toBe(kind);
      expect(back.ufrag).toBe(e.ufrag);
      expect(back.pwd).toBe(e.pwd);
      expect([...back.fingerprint]).toEqual([...e.fingerprint]);
      expect(back.setup).toBe(e.setup);
      expect(back.candidates.map((c) => c.port)).toEqual(e.candidates.map((c) => c.port));
    }
    const mdns = unpackEssentials(packEssentials(sdpEssentials(MDNS_ANSWER, 'answer')));
    expect(mdns.candidates[0].address).toBe('8576447d-4419-4116-8ec2-8365984e9cec.local');
    const v6 = unpackEssentials(packEssentials(sdpEssentials(CHROME_OFFER, 'offer')));
    expect(parseIpv6(v6.candidates[1].address)).toEqual(parseIpv6('2409:4060:2d8e:5a1b::1f'));
  });

  it('parses IPv6 forms and refuses junk', () => {
    expect(parseIpv6('::1')).toEqual([...Array(15).fill(0), 1]);
    expect(parseIpv6('fe80::1%wlan0')?.slice(0, 2)).toEqual([0xfe, 0x80]);
    expect(parseIpv6('::ffff:192.168.0.1')?.slice(12)).toEqual([192, 168, 0, 1]);
    expect(parseIpv6('1::2::3')).toBeNull();
    expect(parseIpv6('1:2:3')).toBeNull();
    expect(parseIpv6('g::1')).toBeNull();
  });

  it('encodes to a short alphanumeric code and decodes to an SDP with the same essentials', async () => {
    const code = await encodeSignal(CHROME_OFFER, 'offer');
    expect(code.startsWith(CODE_PREFIX.offer)).toBeTrue();
    expect(code).toMatch(/^[0-9A-Z $%*+\-./:]+$/);
    expect(code.length).toBeLessThan(200);
    const desc = await decodeSignal(code, 'offer');
    expect(desc.type).toBe('offer');
    const back = sdpEssentials(desc.sdp!, 'offer');
    expect(back.ufrag).toBe('92sY');
    expect(back.candidates.length).toBe(2);
    expect(desc.sdp).toContain('m=application 9 UDP/DTLS/SCTP webrtc-datachannel');
    expect(desc.sdp).toContain(`a=fingerprint:sha-256 ${FP}`);
  });

  it('survives line breaks and stray spaces around a pasted code', async () => {
    const code = await encodeSignal(CHROME_OFFER, 'offer');
    await expectAsync(decodeSignal(`  ${code.replace(/(.{30})/g, '$1\r\n')}\n `, 'offer')).toBeResolved();
  });

  it('never ends a code in a space, so trimming a paste is safe', () => {
    for (let n = 0; n < 0x10000; n += 7) {
      expect(base45Encode(new Uint8Array([n >> 8, n & 0xff])).endsWith(' ')).toBeFalse();
      expect(base45Encode(new Uint8Array([n & 0xff])).endsWith(' ')).toBeFalse();
    }
  });

  it('says clearly what is wrong with a bad code', async () => {
    const offer = await encodeSignal(CHROME_OFFER, 'offer');
    const answer = await encodeSignal(MDNS_ANSWER, 'answer');
    const reason = async (text: string, kind: 'offer' | 'answer') => {
      try {
        await decodeSignal(text, kind);
        return 'ok';
      } catch (err) {
        return (err as SignalCodeError).reason;
      }
    };
    expect(await reason('https://example.com', 'offer')).toBe('not-ours');
    expect(await reason(answer, 'offer')).toBe('wrong-kind');
    expect(await reason(offer, 'answer')).toBe('wrong-kind');
    expect(await reason(offer.slice(0, -5), 'offer')).toBe('damaged');
    // One character changed: the checksum catches it.
    const i = offer.length - 10;
    const swapped = offer.slice(0, i) + (offer[i] === 'A' ? 'B' : 'A') + offer.slice(i + 1);
    expect(await reason(swapped, 'offer')).toBe('damaged');
    expect(looksLikeSignal(offer, 'offer')).toBeTrue();
    expect(looksLikeSignal(offer, 'answer')).toBeFalse();
  });

  it('refuses an SDP with no address or no sha-256 fingerprint', async () => {
    const noCandidates = CHROME_OFFER.replace(/a=candidate:.*\r\n/g, '');
    await expectAsync(encodeSignal(noCandidates, 'offer')).toBeRejectedWithError(SignalCodeError, /No network address/);
    expect(() => sdpEssentials(CHROME_OFFER.replace('sha-256', 'sha-1'), 'offer')).toThrowError(SignalCodeError);
  });

  it('caps the candidates so the QR stays small, IPv4 first', () => {
    const many = Array.from({ length: 10 }, (_, i) => `a=candidate:${i} 1 udp 1 2001:db8::${i + 1} ${5000 + i} typ host`).join('\r\n');
    const sdp = CHROME_OFFER.replace('c=IN IP4 0.0.0.0', `c=IN IP4 0.0.0.0\r\n${many}`);
    const e = sdpEssentials(sdp, 'offer');
    expect(e.candidates.length).toBe(MAX_CANDIDATES);
    expect(e.candidates[0].address).toBe('192.168.43.12');
  });

  it('rebuilds an SDP Chrome accepts, and the compact code beats the whole SDP', async () => {
    const pc = new RTCPeerConnection({ iceServers: [] });
    try {
      const e = sdpEssentials(CHROME_OFFER, 'offer');
      await pc.setRemoteDescription({ type: 'offer', sdp: essentialsToSdp(e) });
      await pc.setLocalDescription(await pc.createAnswer());
      expect(pc.signalingState).toBe('stable');
    } finally {
      pc.close();
    }
    const sizes = await measureSignal(CHROME_OFFER, 'offer');
    expect(sizes.codeChars).toBeLessThan(sizes.fullCodeChars / 3);
  });
});

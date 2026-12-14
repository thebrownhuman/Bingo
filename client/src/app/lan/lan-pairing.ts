import type { ScanRequest } from '../components/qr-scanner/qr-scanner-dialog.component';
import { LinkStatus } from './lan-link';
import { looksLikeSignal, SignalCodeError, SignalKind } from './signal-codec';

/** What the host and join pages share: words, the scanner's setup, and styles. */

export const LINK_STATUS_TEXT: Record<LinkStatus, string> = {
  preparing: 'Making a code…',
  waiting: 'Waiting for their reply',
  connecting: 'Connecting…',
  open: 'Connected',
  lost: 'Lost the link',
  failed: "Couldn't connect",
};

export function scanRequest(kind: SignalKind): ScanRequest {
  const offer = kind === 'offer';
  return {
    heading: offer ? "Scan the host's code" : 'Scan the reply',
    intro: offer ? "Point the camera at the QR code on the host's phone." : "Point the camera at the reply QR code on your friend's phone.",
    prompt: offer ? "Point your camera at the QR code on the host's screen." : "Point your camera at the reply on your friend's screen.",
    accept: (v) => looksLikeSignal(v, kind),
    rejected: offer ? "That's not a host code. Scan the code on the host's phone." : "That's not a reply code. Scan the reply on your friend's phone.",
    insteadLabel: 'Paste the code instead',
    instead: 'paste the code instead',
  };
}

/** A pairing step that failed, in words for the screen. */
export function pairingProblem(err: unknown): string {
  if (err instanceof SignalCodeError) return err.message;
  const name = (err as { name?: string })?.name;
  if (name === 'OperationError' || name === 'InvalidAccessError' || name === 'InvalidStateError') {
    return "This phone couldn't use that code. Make a new code and try again.";
  }
  return (err as Error)?.message || 'Something went wrong. Try again with a new code.';
}

/**
 * Asks for the camera once and lets it go. Scanning needs it, and with it
 * granted Chrome puts the phone's real Wi-Fi address in its codes instead of
 * a private name that phones on a hotspot often can't look up.
 */
export async function allowCamera(nav: Navigator | undefined): Promise<boolean> {
  try {
    const stream = await nav!.mediaDevices.getUserMedia({ video: true, audio: false });
    for (const t of stream.getTracks()) t.stop();
    return true;
  } catch {
    return false;
  }
}

export const LAN_PAGE_STYLES = `
  .lan{max-width:560px;width:100%;margin:0 auto}
  .lan textarea{width:100%;min-height:76px;border-radius:12px;border:2px solid var(--ink-2);background:var(--inset);color:var(--ink);padding:10px;font:500 13px/1.3 ui-monospace,monospace;word-break:break-all;resize:vertical}
  .lan__qr{display:grid;place-items:center;padding:10px;background:#fff;border-radius:16px;border:2px solid var(--edge);justify-self:center}
  .lan__qr svg{display:block;width:min(300px,78vw);height:min(300px,78vw)}
  .lan__head{display:flex;justify-content:space-between;align-items:center;gap:8px}
  .lan__tag{font-weight:800;font-size:14px;padding:4px 10px;border-radius:99px;background:var(--inset)}
  .lan__tag--ok{background:var(--green,#1d7a3a);color:#fff}
  .lan__tag--bad{background:var(--red);color:var(--on-red)}
  .lan__err{color:var(--red-text);font-weight:700;margin:0}
  .lan__players{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
  .lan__players li{padding:4px 10px;border-radius:99px;background:var(--inset);font-weight:700;font-size:14px}
  .lan__players li.is-gone{opacity:.55;text-decoration:line-through}
`;

/** Quiet zone in modules, as the QR spec asks. */
const MARGIN = 4;

export interface LanQr {
  viewBox: string;
  path: string;
  /** QR version 1-40 (21 + 4 × (v − 1) modules a side). */
  version: number;
}

/**
 * Draws a pairing code as an SVG QR. Codes are base45, which is exactly the
 * QR alphanumeric alphabet, so alphanumeric mode packs them at 5.5 bits a
 * character instead of 8. Error correction M: phone cameras reading another
 * phone's screen cope with glare better than with tiny modules.
 */
export async function lanQr(text: string): Promise<LanQr> {
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Alphanumeric');
  qr.make();
  const n = qr.getModuleCount();
  let path = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
  }
  const size = n + MARGIN * 2;
  return { viewBox: `${-MARGIN} ${-MARGIN} ${size} ${size}`, path, version: (n - 17) / 4 };
}

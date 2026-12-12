import { InjectionToken } from '@angular/core';

/** Reads the QR codes in the video's current frame (empty if none, or the frame isn't ready yet). */
export type FrameDecoder = (video: HTMLVideoElement) => Promise<string[]>;

/** The parts of the Barcode Detection API used here (not in TypeScript's DOM lib yet). */
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}
interface BarcodeDetectorCtor {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats?(): Promise<string[]>;
}

/** Longest side of the frame handed to the JS decoder: enough for a phone-held QR, cheap per frame. */
const JS_FRAME_MAX = 640;

/**
 * Failed `BarcodeDetector.detect()` calls in a row, on frames that had data,
 * before the platform detector is given up on for the JS decoder.
 */
export const DETECTOR_FAILS_BEFORE_FALLBACK = 10;

/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the frame has pixels to read. */
const HAVE_CURRENT_DATA = 2;

/**
 * Picks the decoder: the browser's own `BarcodeDetector` when it exists and
 * reads `qr_code`, else the pure-JS `jsqr`, imported only now so it stays out
 * of every bundle that doesn't scan. Rejects if neither can be set up.
 *
 * A platform detector that keeps throwing on frames with data (some builds
 * list `qr_code` but can't read it) is swapped for `jsqr` for the rest of the
 * session after {@link DETECTOR_FAILS_BEFORE_FALLBACK} failures in a row.
 */
export async function loadFrameDecoder(win: Window): Promise<FrameDecoder> {
  const Detector = (win as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (typeof Detector === 'function') {
    try {
      const formats = (await Detector.getSupportedFormats?.()) ?? ['qr_code'];
      if (formats.includes('qr_code')) return withFallback(new Detector({ formats: ['qr_code'] }), win);
    } catch {
      /* unsupported here after all: use the JS decoder */
    }
  }
  return loadJsDecoder(win);
}

function withFallback(detector: BarcodeDetectorLike, win: Window): FrameDecoder {
  let failures = 0;
  let fallback: Promise<FrameDecoder> | null = null;
  return async (video) => {
    if (fallback) return (await fallback)(video);
    try {
      const found = await detector.detect(video);
      failures = 0;
      return found.map((code) => code.rawValue);
    } catch (err) {
      // Throwing before the first frame arrives is normal; only frames with data count.
      if (video.readyState < HAVE_CURRENT_DATA || ++failures < DETECTOR_FAILS_BEFORE_FALLBACK) throw err;
      const loading = (fallback = loadJsDecoder(win));
      loading.catch(() => {
        // jsqr didn't load: stay on the detector and count again before the next try.
        fallback = null;
        failures = 0;
      });
      return (await loading)(video);
    }
  };
}

async function loadJsDecoder(win: Window): Promise<FrameDecoder> {
  const { default: jsQR } = await import('jsqr');
  const canvas = win.document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No 2D canvas for the QR decoder');
  return async (video) => {
    const { videoWidth: w, videoHeight: h } = video;
    if (!w || !h) return [];
    const scale = Math.min(1, JS_FRAME_MAX / Math.max(w, h));
    const cw = Math.round(w * scale);
    const ch = Math.round(h * scale);
    canvas.width = cw;
    canvas.height = ch;
    ctx.drawImage(video, 0, 0, cw, ch);
    const found = jsQR(ctx.getImageData(0, 0, cw, ch).data, cw, ch, { inversionAttempts: 'attemptBoth' });
    return found ? [found.data] : [];
  };
}

/** How the scanner gets its decoder; specs swap in fakes (including one that fails to load). */
export const FRAME_DECODER_LOADER = new InjectionToken<(win: Window) => Promise<FrameDecoder>>('FRAME_DECODER_LOADER', {
  providedIn: 'root',
  factory: () => loadFrameDecoder,
});

/**
 * Square photo crop: pure geometry and encoding, kept apart from the dialog
 * so it can be tested. The crop is a square viewport of side `view` (CSS or
 * canvas pixels, any unit) over the image, drawn at `cover * zoom` scale and
 * shifted by `offset` (image centre relative to viewport centre). The image
 * always covers the viewport: offsets are clamped so no empty edge shows.
 */

export const PHOTO_SIZE = 256;
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
/** What the client aims for; the server's hard cap is 200 KB. */
export const PHOTO_TARGET_BYTES = 100 * 1024;
const QUALITIES = [0.86, 0.78, 0.68, 0.56, 0.44];

export interface CropState {
  zoom: number;
  /** Image centre minus viewport centre, in viewport units. */
  x: number;
  y: number;
}

/** The scale at which the image just covers a `view`-sized square. */
export function coverScale(width: number, height: number, view: number): number {
  return view / Math.max(1, Math.min(width, height));
}

export function clampZoom(zoom: number): number {
  return Number.isFinite(zoom) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) : MIN_ZOOM;
}

/** Keeps the image over the whole viewport. */
export function clampCrop(width: number, height: number, view: number, crop: CropState): CropState {
  const zoom = clampZoom(crop.zoom);
  const scale = coverScale(width, height, view) * zoom;
  const maxX = Math.max(0, (width * scale - view) / 2);
  const maxY = Math.max(0, (height * scale - view) / 2);
  const clamp = (v: number, m: number) => (Number.isFinite(v) ? Math.min(m, Math.max(-m, v)) + 0 : 0);
  return { zoom, x: clamp(crop.x, maxX), y: clamp(crop.y, maxY) };
}

/** Zooms around the viewport centre, keeping that point of the image in place. */
export function zoomCrop(width: number, height: number, view: number, crop: CropState, zoom: number): CropState {
  const next = clampZoom(zoom);
  const ratio = next / clampZoom(crop.zoom);
  return clampCrop(width, height, view, { zoom: next, x: crop.x * ratio, y: crop.y * ratio });
}

/** The square of the source image (in image pixels) the viewport shows. */
export function sourceRect(width: number, height: number, view: number, crop: CropState): { sx: number; sy: number; size: number } {
  const c = clampCrop(width, height, view, crop);
  const scale = coverScale(width, height, view) * c.zoom;
  const size = view / scale;
  const sx = width / 2 - c.x / scale - size / 2;
  const sy = height / 2 - c.y / scale - size / 2;
  return { sx, sy, size };
}

/** Draws the crop onto `ctx`, filling a `side`-pixel square. */
export function drawCrop(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  width: number,
  height: number,
  view: number,
  crop: CropState,
  side: number,
): void {
  const { sx, sy, size } = sourceRect(width, height, view, crop);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, side, side);
  ctx.drawImage(image, sx, sy, size, size, 0, 0, side, side);
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

/**
 * The 256 px crop as a small file: WebP where the browser can encode it,
 * else JPEG, stepping quality down until it fits the target (or the lowest
 * step, which is well under the server's cap at this size).
 */
export async function encodePhoto(canvas: HTMLCanvasElement, target = PHOTO_TARGET_BYTES): Promise<Blob> {
  // A browser without a WebP encoder (Safari before 16.4) hands back a PNG instead.
  const probe = await toBlob(canvas, 'image/webp', QUALITIES[0]);
  return encodeAs(canvas, probe?.type === 'image/webp' ? 'image/webp' : 'image/jpeg', target);
}

async function encodeAs(canvas: HTMLCanvasElement, type: string, target: number): Promise<Blob> {
  let last: Blob | null = null;
  for (const q of QUALITIES) {
    const blob = await toBlob(canvas, type, q);
    if (!blob) break;
    last = blob;
    if (blob.size <= target) return blob;
  }
  if (!last) throw new Error('This browser could not save the photo.');
  return last;
}

/**
 * Decodes a picked file without a blob: URL (the CSP allows only self and
 * data: images). createImageBitmap applies the photo's EXIF orientation.
 */
export async function decodeImage(file: Blob): Promise<{ image: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      return { image: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      // Fall through to the data: URL path.
    }
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the photo.'));
    reader.readAsDataURL(file);
  });
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  await img.decode();
  return { image: img, width: img.naturalWidth, height: img.naturalHeight, close: () => undefined };
}

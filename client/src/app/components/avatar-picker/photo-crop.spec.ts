import { MAX_ZOOM, PHOTO_SIZE, clampCrop, coverScale, drawCrop, encodePhoto, sourceRect, zoomCrop } from './photo-crop';

describe('photo crop', () => {
  it('covers the viewport with the short side at zoom 1', () => {
    expect(coverScale(1000, 500, 250)).toBe(0.5);
    expect(sourceRect(1000, 500, 250, { zoom: 1, x: 0, y: 0 })).toEqual({ sx: 250, sy: 0, size: 500 });
  });

  it('never lets an empty edge into view', () => {
    // Landscape at zoom 1: free to move sideways by half the overhang, not up or down.
    expect(clampCrop(1000, 500, 250, { zoom: 1, x: 999, y: 50 })).toEqual({ zoom: 1, x: 125, y: 0 });
    expect(clampCrop(1000, 500, 250, { zoom: 1, x: -999, y: -50 })).toEqual({ zoom: 1, x: -125, y: 0 });
    const r = sourceRect(1000, 500, 250, { zoom: 1, x: 125, y: 0 });
    expect(r.sx).toBe(0);
    expect(clampCrop(10, 10, 100, { zoom: 99, x: NaN, y: 0 }).zoom).toBe(MAX_ZOOM);
  });

  it('zooms around the centre', () => {
    const z = zoomCrop(1000, 1000, 100, { zoom: 1, x: 0, y: 0 }, 2);
    expect(z).toEqual({ zoom: 2, x: 0, y: 0 });
    expect(sourceRect(1000, 1000, 100, z)).toEqual({ sx: 250, sy: 250, size: 500 });
    const moved = zoomCrop(1000, 1000, 100, { zoom: 2, x: 20, y: -10 }, 4);
    expect(moved).toEqual({ zoom: 4, x: 40, y: -20 });
  });

  it('makes a 256 px WebP (or JPEG) under 100 KB', async () => {
    const src = document.createElement('canvas');
    src.width = 900;
    src.height = 600;
    const sctx = src.getContext('2d')!;
    for (let i = 0; i < 200; i++) {
      sctx.fillStyle = `hsl(${(i * 37) % 360} 80% 50%)`;
      sctx.fillRect((i * 53) % 900, (i * 29) % 600, 60, 40);
    }
    const out = document.createElement('canvas');
    out.width = PHOTO_SIZE;
    out.height = PHOTO_SIZE;
    drawCrop(out.getContext('2d')!, src, 900, 600, 300, { zoom: 1.5, x: 10, y: 0 }, PHOTO_SIZE);
    const blob = await encodePhoto(out);
    expect(['image/webp', 'image/jpeg']).toContain(blob.type);
    expect(blob.size).toBeGreaterThan(0);
    expect(blob.size).toBeLessThanOrEqual(100 * 1024);
  });
});

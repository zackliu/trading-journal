import { FabricImage, Point, util } from 'fabric';
import { detectCandles, nearestCandleLevel, parseHexColor, type Candle, type Rgb } from './candleSnap';

/** `xy` latches both coordinates to the candle point; `y` latches only the height (horizontal edges). */
export type MagnetMode = 'xy' | 'y';

/** How close (screen px) the pointer must come to a candle level before it latches, at any zoom. */
const MAGNET_RADIUS_PX = 12;

/**
 * Snaps a page point to the candle features of the screenshot under it. The candle index is derived
 * from the screenshot's pixels on first use and cached per image element — never persisted, never
 * part of the Entry, and dropped whenever the configured candle colours change.
 */
export class CandleMagnet {
  private candlesByElement = new WeakMap<object, Candle[]>();
  private colours: Rgb[] = [];
  private coloursKey = '';

  setColours(up: string | undefined, down: string | undefined): void {
    const key = `${up ?? ''}|${down ?? ''}`;
    if (key === this.coloursKey) return;
    this.coloursKey = key;
    this.colours = [parseHexColor(up), parseHexColor(down)].filter((c): c is Rgb => c !== null);
    this.candlesByElement = new WeakMap();
  }

  /**
   * The page point the pointer latches to, or null when no candle level is within reach. `images` are
   * candidates in paint order; the topmost one under the pointer decides (a covered chart never snaps).
   */
  snap(scene: Point, mode: MagnetMode, zoom: number, images: readonly FabricImage[]): Point | null {
    for (let i = images.length - 1; i >= 0; i -= 1) {
      const img = images[i];
      const matrix = img.calcTransformMatrix();
      const local = util.transformPoint(scene, util.invertTransform(matrix));
      const sx = local.x + img.width / 2 + img.cropX;
      const sy = local.y + img.height / 2 + img.cropY;
      if (sx < img.cropX || sy < img.cropY || sx > img.cropX + img.width || sy > img.cropY + img.height) continue;
      // Only candles wholly inside the visible crop count; a cropped-out wick end is not on screen.
      const visible = this.candlesOf(img).filter(
        (c) =>
          c.cx >= img.cropX &&
          c.cx <= img.cropX + img.width &&
          c.high >= img.cropY &&
          c.low <= img.cropY + img.height,
      );
      // Reach is a fixed screen distance; an unevenly stretched screenshot needs it per axis.
      const reach = (sx0: number, sx1: number): number =>
        MAGNET_RADIUS_PX / Math.max(1e-6, zoom * Math.hypot(sx0, sx1));
      const hit = nearestCandleLevel(visible, sx, sy, { x: reach(matrix[0], matrix[1]), y: reach(matrix[2], matrix[3]) });
      if (!hit) return null;
      const at = util.transformPoint(
        new Point((mode === 'xy' ? hit.x : sx) - img.width / 2 - img.cropX, hit.y - img.height / 2 - img.cropY),
        matrix,
      );
      return mode === 'xy' ? at : new Point(scene.x, at.y);
    }
    return null;
  }

  private candlesOf(img: FabricImage): Candle[] {
    const el = img.getElement() as HTMLImageElement | HTMLCanvasElement | undefined;
    if (!el) return [];
    const cached = this.candlesByElement.get(el);
    if (cached) return cached;
    const candles = readCandles(el, this.colours);
    // An image still decoding has no pixels yet; retry on a later move instead of caching "none".
    if (candles) this.candlesByElement.set(el, candles);
    return candles ?? [];
  }
}

function readCandles(el: HTMLImageElement | HTMLCanvasElement, colours: Rgb[]): Candle[] | null {
  if (el instanceof HTMLImageElement && !el.complete) return null;
  const width = el instanceof HTMLImageElement ? el.naturalWidth : el.width;
  const height = el instanceof HTMLImageElement ? el.naturalHeight : el.height;
  if (!width || !height) return null;
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = height;
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  try {
    ctx.drawImage(el, 0, 0);
    return detectCandles(ctx.getImageData(0, 0, width, height), colours);
  } catch {
    return []; // broken or unreadable pixels: this screenshot simply has no magnet
  }
}

/**
 * Candle magnet — approximate candlestick features (high / low / body top / body bottom) read from a
 * static chart screenshot's pixels, so a drawing gesture held with Alt can latch onto them.
 *
 * Pure and synchronous. Everything here is DERIVED from the image on demand: it is never persisted,
 * never bound to price or time, never part of a tag / query / statistic, and never exposed to AI.
 * Coordinates are source-image pixels; a level sits on its pixel's centre (row + 0.5).
 *
 * One classifier serves both modes. Each candle colour is a direction from the background colour;
 * a pixel belongs to that colour when it lies near that line. User-specified colours are used as
 * given (this also covers unsaturated themes, e.g. black / grey candles); otherwise the two dominant
 * saturated hues of tall, narrow structures are estimated first and then fed to the same classifier.
 */

export interface PixelImage {
  width: number;
  height: number;
  /** RGBA, row-major (the layout of `ImageData.data`). */
  data: Uint8ClampedArray | Uint8Array;
}

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Candle {
  /** Horizontal centre (source px). */
  cx: number;
  halfWidth: number;
  high: number;
  low: number;
  bodyTop: number;
  bodyBottom: number;
}

export type CandleLevel = 'high' | 'low' | 'bodyTop' | 'bodyBottom';

export interface CandleSnap {
  /** The candle's centre — the latched point's x. */
  x: number;
  y: number;
  level: CandleLevel;
}

/** Parse `#rrggbb` (case-insensitive); anything else is null. */
export function parseHexColor(value: string | null | undefined): Rgb | null {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) return null;
  const n = Number.parseInt(value.slice(1), 16);
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff };
}

// Auto colour estimation: what counts as a saturated "candle-like" pixel, and the tall-narrow
// structure that may vote (text, boxes and horizontal lines are excluded by these runs).
const COLOURED_MIN_DIST = 0.35 * 255 * 3;
const COLOURED_MIN_SAT = 0.35;
const COLOURED_MIN_VAL = 0.25 * 255;
const VOTE_MIN_VRUN = 12;
const HUE_BINS = 36;
const PEAK_MIN_BIN_GAP = 4; // 40°: the two candle hues must be clearly different
const PEAK_MIN_SHARE = 0.05; // the second hue needs at least this share of the first's votes
const PEAK_MIN_VOTES = 20;
const SAME_COLOUR_DIST = 60; // RGB distance under which an estimated hue duplicates a given colour

// Projection classifier (units: 0..255 RGB). `t` = how far along background→colour, `perp` = off-line.
const MIN_COLOUR_CONTRAST = 40;
const SOLID_MIN_T = 0.5;
const FAINT_MIN_T = 0.15;
const MAX_T = 1.6;
const SOLID_PERP = (len: number): number => 0.2 * len + 12;
const FAINT_PERP = (len: number): number => 0.3 * len + 15;

const MIN_CANDLE_PIXELS = 3;
const SYMMETRY_DRIFT = 0.2; // a row's centre may drift this share of the width from the candle's
const SYMMETRY_MIN_ROWS = 0.85; // share of rows that must be centred
const SIDE_PROBE_GAP = 2;
const SIDE_BG_DIST = 90; // a light zone tint over the chart still reads as background
const SIDE_MIN_SHARE = 0.6;
const SLIVER_MIN_MEDIAN = 5;
const SLIVER_RATIO = 0.4;
const DASH_MAX_HEIGHT = 6;
const WICK_GAP = 1; // pale wicks may skip one row

function maxCandleWidth(width: number): number {
  return Math.max(30, Math.round(width / 25));
}

/** The background is the most common colour (quantised to 4 bits per channel, then averaged). */
function estimateBackground(img: PixelImage): Rgb {
  const { data } = img;
  const n = img.width * img.height;
  const counts = new Uint32Array(4096);
  for (let i = 0; i < n; i += 1) {
    const o = i * 4;
    counts[((data[o] >> 4) << 8) | ((data[o + 1] >> 4) << 4) | (data[o + 2] >> 4)] += 1;
  }
  let bin = 0;
  for (let k = 1; k < 4096; k += 1) if (counts[k] > counts[bin]) bin = k;
  let r = 0;
  let g = 0;
  let b = 0;
  let c = 0;
  for (let i = 0; i < n; i += 1) {
    const o = i * 4;
    if ((((data[o] >> 4) << 8) | ((data[o + 1] >> 4) << 4) | (data[o + 2] >> 4)) !== bin) continue;
    r += data[o];
    g += data[o + 1];
    b += data[o + 2];
    c += 1;
  }
  return c ? { r: r / c, g: g / c, b: b / c } : { r: 255, g: 255, b: 255 };
}

/** Per-pixel run lengths of equal non-zero labels, horizontally and vertically. */
function runLengths(mask: Uint8Array, width: number, height: number, horiz: Uint16Array, vert: Uint16Array): void {
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let x = 0;
    while (x < width) {
      const v = mask[row + x];
      if (v === 0) {
        horiz[row + x] = 0;
        x += 1;
        continue;
      }
      const start = x;
      while (x < width && mask[row + x] === v) x += 1;
      const len = Math.min(x - start, 65535);
      horiz.fill(len, row + start, row + x);
    }
  }
  for (let x = 0; x < width; x += 1) {
    let y = 0;
    while (y < height) {
      const v = mask[y * width + x];
      if (v === 0) {
        vert[y * width + x] = 0;
        y += 1;
        continue;
      }
      const start = y;
      while (y < height && mask[y * width + x] === v) y += 1;
      const len = Math.min(y - start, 65535);
      for (let k = start; k < y; k += 1) vert[k * width + x] = len;
    }
  }
}

function hueOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function rgbDistance(a: Rgb, b: Rgb): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

/**
 * Estimate the candle colours: the dominant saturated hues among tall, narrow structures, ranked by
 * votes (circularly smoothed so red straddling 0°/360° still forms one peak). Returns up to two.
 */
function estimateCandleColours(img: PixelImage, bg: Rgb, horiz: Uint16Array, vert: Uint16Array): Rgb[] {
  const { width, height, data } = img;
  const n = width * height;
  const coloured = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    const o = i * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    if (Math.abs(r - bg.r) + Math.abs(g - bg.g) + Math.abs(b - bg.b) <= COLOURED_MIN_DIST) continue;
    const max = Math.max(r, g, b);
    if (max <= COLOURED_MIN_VAL) continue;
    if ((max - Math.min(r, g, b)) / max <= COLOURED_MIN_SAT) continue;
    coloured[i] = 1;
  }
  runLengths(coloured, width, height, horiz, vert);
  const maxW = maxCandleWidth(width);
  const votes = new Float64Array(HUE_BINS);
  const sums = new Float64Array(HUE_BINS * 3);
  for (let i = 0; i < n; i += 1) {
    if (!coloured[i] || vert[i] < VOTE_MIN_VRUN || horiz[i] > maxW) continue;
    const o = i * 4;
    const bin = Math.min(HUE_BINS - 1, Math.floor(hueOf(data[o], data[o + 1], data[o + 2]) / (360 / HUE_BINS)));
    votes[bin] += 1;
    sums[bin * 3] += data[o];
    sums[bin * 3 + 1] += data[o + 1];
    sums[bin * 3 + 2] += data[o + 2];
  }
  const smooth = (k: number): number =>
    votes[(k + HUE_BINS - 1) % HUE_BINS] + votes[k] + votes[(k + 1) % HUE_BINS];
  const colourAt = (k: number): Rgb => {
    let r = 0;
    let g = 0;
    let b = 0;
    let c = 0;
    for (const j of [(k + HUE_BINS - 1) % HUE_BINS, k, (k + 1) % HUE_BINS]) {
      r += sums[j * 3];
      g += sums[j * 3 + 1];
      b += sums[j * 3 + 2];
      c += votes[j];
    }
    return { r: r / c, g: g / c, b: b / c };
  };
  const peaks: number[] = [];
  for (let pick = 0; pick < 2; pick += 1) {
    let best = -1;
    for (let k = 0; k < HUE_BINS; k += 1) {
      const far = peaks.every((p) => {
        const d = Math.abs(k - p);
        return Math.min(d, HUE_BINS - d) >= PEAK_MIN_BIN_GAP;
      });
      if (far && (best < 0 || smooth(k) > smooth(best))) best = k;
    }
    if (best < 0) break;
    const score = smooth(best);
    if (score < PEAK_MIN_VOTES || (peaks.length > 0 && score < smooth(peaks[0]) * PEAK_MIN_SHARE)) break;
    peaks.push(best);
  }
  return peaks.map(colourAt);
}

/** The colours to classify with: the given ones, topped up by estimation when fewer than two. */
function resolveColours(img: PixelImage, bg: Rgb, given: Rgb[], horiz: Uint16Array, vert: Uint16Array): Rgb[] {
  const colours = given.slice(0, 2);
  if (colours.length < 2) {
    for (const est of estimateCandleColours(img, bg, horiz, vert)) {
      if (colours.length >= 2) break;
      if (colours.every((c) => rgbDistance(c, est) > SAME_COLOUR_DIST)) colours.push(est);
    }
  }
  return colours.filter((c) => rgbDistance(c, bg) >= MIN_COLOUR_CONTRAST);
}

/**
 * Detect candles. `colours` are optional user-specified candle colours (up to two); missing ones are
 * estimated from the image. Returns candles sorted by x.
 */
export function detectCandles(img: PixelImage, colours: Rgb[] = []): Candle[] {
  const { width, height, data } = img;
  const n = width * height;
  if (n === 0) return [];
  const bg = estimateBackground(img);
  const horiz = new Uint16Array(n);
  const vert = new Uint16Array(n);
  const palette = resolveColours(img, bg, colours, horiz, vert);
  if (palette.length === 0) return [];

  // Classify every pixel against each colour's background→colour line. Label = colour index + 1.
  const lines = palette.map((c) => {
    const v = { r: c.r - bg.r, g: c.g - bg.g, b: c.b - bg.b };
    const lenSq = v.r * v.r + v.g * v.g + v.b * v.b;
    const len = Math.sqrt(lenSq);
    return { v, lenSq, len, solidPerp: SOLID_PERP(len), faintPerp: FAINT_PERP(len) };
  });
  const solid = new Uint8Array(n);
  const faint = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    const o = i * 4;
    const dr = data[o] - bg.r;
    const dg = data[o + 1] - bg.g;
    const db = data[o + 2] - bg.b;
    const dSq = dr * dr + dg * dg + db * db;
    // A pixel belongs to the colour whose line it lies closest to (smallest off-line angle); a solid
    // match always wins over a faint one, so one colour's faint halo never erases another's exact pixel.
    let bestSolid = -1;
    let bestFaint = -1;
    let solidAngle = Infinity;
    let faintAngle = Infinity;
    for (let k = 0; k < lines.length; k += 1) {
      const { v, lenSq, len, solidPerp, faintPerp } = lines[k];
      const dot = dr * v.r + dg * v.g + db * v.b;
      const t = dot / lenSq;
      if (t < FAINT_MIN_T || t > MAX_T) continue;
      const perp = Math.sqrt(Math.max(0, dSq - (dot * dot) / lenSq));
      if (perp > faintPerp) continue;
      const angle = perp / (t * len);
      if (angle < faintAngle) {
        faintAngle = angle;
        bestFaint = k;
      }
      if (t >= SOLID_MIN_T && perp <= solidPerp && angle < solidAngle) {
        solidAngle = angle;
        bestSolid = k;
      }
    }
    solid[i] = bestSolid + 1;
    faint[i] = (bestSolid >= 0 ? bestSolid : bestFaint) + 1;
  }

  // Candle mask: solid pixels in narrow, at-least-2-tall structures (drops horizontal lines / boxes).
  runLengths(solid, width, height, horiz, vert);
  const maxW = maxCandleWidth(width);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    if (solid[i] && horiz[i] <= maxW && vert[i] >= 2) mask[i] = solid[i];
  }

  // 8-connected components of one colour each.
  const comp = new Int32Array(n);
  const stack = new Int32Array(n);
  const found: Array<{ x0: number; x1: number; y0: number; y1: number; count: number; label: number; id: number }> = [];
  let nextId = 0;
  for (let i = 0; i < n; i += 1) {
    if (!mask[i] || comp[i]) continue;
    nextId += 1;
    const label = mask[i];
    let top = 0;
    stack[top++] = i;
    comp[i] = nextId;
    let x0 = width;
    let x1 = -1;
    let y0 = height;
    let y1 = -1;
    let count = 0;
    while (top > 0) {
      const p = stack[--top];
      const px = p % width;
      const py = (p - px) / width;
      count += 1;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = py + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = px + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (mask[q] === label && !comp[q]) {
            comp[q] = nextId;
            stack[top++] = q;
          }
        }
      }
    }
    found.push({ x0, x1, y0, y1, count, label, id: nextId });
  }

  const candles: Candle[] = [];
  const sideIsBackground = (x: number, y0: number, y1: number): boolean => {
    if (x < 0 || x >= width) return true;
    let near = 0;
    for (let y = y0; y <= y1; y += 1) {
      const i = y * width + x;
      const o = i * 4;
      if (faint[i] || Math.hypot(data[o] - bg.r, data[o + 1] - bg.g, data[o + 2] - bg.b) <= SIDE_BG_DIST) near += 1;
    }
    return near >= SIDE_MIN_SHARE * (y1 - y0 + 1);
  };
  for (const c of found) {
    const w = c.x1 - c.x0 + 1;
    if (c.count < MIN_CANDLE_PIXELS || w > maxW) continue;
    // Body = rows filled across most of the candle's width (a hollow body's border rows also count).
    // A candle is mirror-symmetric about its wick: every row is centred on the same column. Glyphs
    // (bar-number text in the candle colour) are not, so rows drifting off-centre reject the shape.
    const need = w >= 3 ? Math.max(2, Math.ceil(0.6 * w)) : 1;
    const centre = (c.x0 + c.x1) / 2;
    const drift = Math.max(1, SYMMETRY_DRIFT * w);
    let bodyTop = -1;
    let bodyBottom = -1;
    let rows = 0;
    let centred = 0;
    for (let y = c.y0; y <= c.y1; y += 1) {
      let fill = 0;
      let minX = -1;
      let maxX = -1;
      for (let x = c.x0; x <= c.x1; x += 1) {
        if (comp[y * width + x] !== c.id) continue;
        fill += 1;
        if (minX < 0) minX = x;
        maxX = x;
      }
      if (fill === 0) continue;
      rows += 1;
      if (Math.abs((minX + maxX) / 2 - centre) <= drift) centred += 1;
      if (fill >= need) {
        if (bodyTop < 0) bodyTop = y;
        bodyBottom = y;
      }
    }
    if (centred < SYMMETRY_MIN_ROWS * rows) continue;
    // A candle stands on the chart background (possibly under a light zone tint); text inside a
    // filled note box stands on that box's strong fill. Probe a column just outside each side.
    if (!sideIsBackground(c.x0 - SIDE_PROBE_GAP, c.y0, c.y1) || !sideIsBackground(c.x1 + SIDE_PROBE_GAP, c.y0, c.y1)) {
      continue;
    }
    if (bodyTop < 0) {
      bodyTop = c.y0;
      bodyBottom = c.y1;
    }
    // Wick tracer: follow faint same-colour pixels beyond the component through the centre columns.
    const mid = Math.floor((c.x0 + c.x1) / 2);
    const cols = w >= 3 ? [mid - 1, mid, mid + 1] : Array.from({ length: w }, (_, k) => c.x0 + k);
    const hit = (y: number): boolean => cols.some((x) => faint[y * width + x] === c.label);
    let high = c.y0;
    for (let y = c.y0 - 1, gap = 0; y >= 0 && gap <= WICK_GAP; y -= 1) {
      if (hit(y)) {
        high = y;
        gap = 0;
      } else gap += 1;
    }
    let low = c.y1;
    for (let y = c.y1 + 1, gap = 0; y < height && gap <= WICK_GAP; y += 1) {
      if (hit(y)) {
        low = y;
        gap = 0;
      } else gap += 1;
    }
    candles.push({
      cx: (c.x0 + c.x1 + 1) / 2,
      halfWidth: w / 2,
      high: high + 0.5,
      low: low + 0.5,
      bodyTop: bodyTop + 0.5,
      bodyBottom: bodyBottom + 0.5,
    });
  }
  return dropContained(dropDashes(dropSlivers(candles)));
}

/**
 * A dashed horizontal guide breaks into a row of short coloured blocks that each look like a tiny
 * body. Real candles almost never repeat the exact same short high..low three times, so a short
 * candidate sharing its span with two or more others is a dash.
 */
function dropDashes(candles: Candle[]): Candle[] {
  const short = candles.filter((c) => c.low - c.high <= DASH_MAX_HEIGHT);
  const sameSpan = (a: Candle, b: Candle): boolean => Math.abs(a.high - b.high) <= 1 && Math.abs(a.low - b.low) <= 1;
  const dashes = new Set(short.filter((c) => short.filter((o) => o !== c && sameSpan(c, o)).length >= 2));
  return dashes.size ? candles.filter((c) => !dashes.has(c)) : candles;
}

/**
 * On a chart whose candles are clearly wide, a 1–2 px coloured column is a line fragment (a dashed
 * guide, a broken wick, a glyph stroke), not a candle. Thin-bar charts (median width small) keep all.
 */
function dropSlivers(candles: Candle[]): Candle[] {
  if (candles.length < 5) return candles;
  const widths = candles.map((c) => c.halfWidth * 2).sort((a, b) => a - b);
  const median = widths[Math.floor(widths.length / 2)];
  if (median < SLIVER_MIN_MEDIAN) return candles;
  return candles.filter((c) => c.halfWidth * 2 >= SLIVER_RATIO * median);
}

/**
 * A wick fragment detached from its body is its own component, but the body's wick tracer already
 * spans it. Keep the tallest candle and drop any smaller one sitting inside it (same column, within
 * its high..low).
 */
function dropContained(candles: Candle[]): Candle[] {
  const byHeight = [...candles].sort((a, b) => b.low - b.high - (a.low - a.high));
  const kept: Candle[] = [];
  for (const c of byHeight) {
    const inside = kept.some(
      (k) => Math.abs(c.cx - k.cx) <= k.halfWidth + 1 && c.high >= k.high - 1 && c.low <= k.low + 1,
    );
    if (!inside) kept.push(c);
  }
  return kept.sort((a, b) => a.cx - b.cx);
}

/**
 * The candle level nearest to (x, y), or null. `radius` is the reach in source px, optionally per axis
 * (`{ x, y }`) for an image stretched unevenly. Distance is the vertical gap plus half of how far x
 * overshoots the candle's body, both measured in reach units. Wick ends (high / low) are preferred:
 * they win over a body edge unless the pointer is clearly closer to that edge.
 */
export function nearestCandleLevel(
  candles: readonly Candle[],
  x: number,
  y: number,
  radius: number | { x: number; y: number },
): CandleSnap | null {
  const rx = typeof radius === 'number' ? radius : radius.x;
  const ry = typeof radius === 'number' ? radius : radius.y;
  const wickBias = 0.3 * ry;
  let best: CandleSnap | null = null;
  let bestScore = Infinity;
  for (const c of candles) {
    const dxOver = Math.max(0, Math.abs(x - c.cx) - c.halfWidth);
    if (dxOver > rx) continue;
    const levels: Array<[CandleLevel, number, boolean]> = [
      ['high', c.high, true],
      ['low', c.low, true],
    ];
    if (c.bodyTop > c.high) levels.push(['bodyTop', c.bodyTop, false]);
    if (c.bodyBottom < c.low) levels.push(['bodyBottom', c.bodyBottom, false]);
    for (const [level, ly, wick] of levels) {
      const dy = Math.abs(y - ly);
      if (dy > ry) continue;
      const score = dy + 0.5 * dxOver * (ry / rx) - (wick ? wickBias : 0);
      if (score < bestScore) {
        bestScore = score;
        best = { x: c.cx, y: ly, level };
      }
    }
  }
  return best;
}

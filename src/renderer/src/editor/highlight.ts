import { DEFAULT_APPEARANCE, type AppearanceSettings, type HighlightAccent, type HighlightStyle } from '../../../shared/appearance';

/**
 * The brief browse highlight, as a pure painter.
 *
 * Browsing a tag briefly haloes the annotations carrying it. That halo is a render transform: it is
 * computed from the active tag + the annotations' live bounds every frame, drawn on top of the
 * finished scene, and never becomes an object, a canvas-JSON entry, a history step or a thumbnail
 * pixel. This module owns only the *painting*; the canvas controller owns when it runs, and the
 * settings preview replays the exact same code so what the user previews is what they will see.
 *
 * Everything here is device-space (CSS pixels of the target context) so the feather, ring weight and
 * bracket arms stay constant at any zoom.
 */

/** An annotation's bounds in the target context's own pixel space. */
export interface HighlightRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Ink for each accent: a bright core the eye lands on, plus a dark casing so it reads on white charts. */
const ACCENT_RGB: Record<HighlightAccent, string> = {
  azure: '77, 124, 240',
  amber: '224, 158, 56',
  teal: '38, 168, 158',
  violet: '141, 108, 226',
  rose: '218, 90, 122',
};

/** Warm near-black, matching the app's ink — laid under the core so the halo never dissolves into a bright chart. */
const CASING_RGB = '26, 22, 16';

const DURATION_MS: Record<HighlightStyle, number> = {
  pulse: 1500,
  focus: 1400,
  trace: 1700,
  halo: 1300,
};

/** How long one play of `style` lasts. The controller uses it as the flash lifetime. */
export function highlightDurationMs(style: HighlightStyle): number {
  return DURATION_MS[style];
}

export function highlightAccentCss(accent: HighlightAccent): string {
  return `rgb(${ACCENT_RGB[accent]})`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Hermite ease between two edges, returning 0..1 (0 below edge0, 1 above edge1). */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Fast rise, hold, gentle fall — the shared "appear, register, dissolve" envelope. */
function envelope(t: number, rise: number, fall: number): number {
  if (t < rise) return smoothstep(0, rise, t);
  if (t > fall) return 1 - smoothstep(fall, 1, t);
  return 1;
}

/**
 * The halo frame for one annotation: its bounds, opened up by `pad` and floored to a minimum size so
 * a hairline (a horizontal line, a thin arrow) still gets a halo the eye can find.
 */
function frameOf(r: HighlightRect, pad: number): HighlightRect {
  const w = Math.max(r.w, 20);
  const h = Math.max(r.h, 20);
  return { x: r.x - (w - r.w) / 2 - pad, y: r.y - (h - r.h) / 2 - pad, w: w + pad * 2, h: h + pad * 2 };
}

function radiusOf(f: HighlightRect): number {
  return Math.min(12, f.w / 2, f.h / 2);
}

function roundRectPath(ctx: CanvasRenderingContext2D, f: HighlightRect, r: number): void {
  const rr = clamp(r, 0, Math.min(f.w / 2, f.h / 2));
  ctx.beginPath();
  ctx.moveTo(f.x + rr, f.y);
  ctx.arcTo(f.x + f.w, f.y, f.x + f.w, f.y + f.h, rr);
  ctx.arcTo(f.x + f.w, f.y + f.h, f.x, f.y + f.h, rr);
  ctx.arcTo(f.x, f.y + f.h, f.x, f.y, rr);
  ctx.arcTo(f.x, f.y, f.x + f.w, f.y, rr);
  ctx.closePath();
}

function strokeRing(
  ctx: CanvasRenderingContext2D,
  f: HighlightRect,
  radius: number,
  color: string,
  width: number,
  blur = 0,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.shadowBlur = blur;
  ctx.shadowColor = blur > 0 ? color : 'transparent';
  roundRectPath(ctx, f, radius);
  ctx.stroke();
}

/**
 * A ring with no edge at all: the stroke itself is Gaussian-blurred, so it reads as light rather than
 * as a second outline. `shadowBlur` cannot do this — it keeps the crisp source stroke underneath.
 */
function softRing(
  ctx: CanvasRenderingContext2D,
  f: HighlightRect,
  radius: number,
  color: string,
  width: number,
  blurPx: number,
): void {
  ctx.save();
  ctx.filter = `blur(${blurPx}px)`;
  ctx.shadowBlur = 0;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  roundRectPath(ctx, f, radius);
  ctx.stroke();
  ctx.restore();
}

/** Perimeter of a rounded rect — the path length the trace comet travels. */
function perimeterOf(f: HighlightRect, r: number): number {
  return 2 * (f.w + f.h) - 8 * r + 2 * Math.PI * r;
}

/**
 * A ring that lands on the annotation and sends two ripples outward. Reads instantly on a busy chart
 * without covering a single pixel of it.
 */
/**
 * A ring that lands on the annotation, breathes one diffuse pulse of light outward, and beats once
 * before letting go. One crisp line, no second outline: it catches the eye twice without adding
 * geometry, and never covers a pixel of the chart.
 */
function paintPulse(ctx: CanvasRenderingContext2D, r: HighlightRect, rgb: string, t: number): void {
  const swell = smoothstep(0, 0.78, t);
  if (swell > 0 && swell < 1) {
    const cloud = frameOf(r, 12 + 26 * swell);
    softRing(ctx, cloud, radiusOf(cloud), `rgba(${rgb}, ${(1 - swell) ** 1.5 * 0.42})`, 9, 11);
  }

  const a = envelope(t, 0.07, 0.55);
  if (a <= 0.001) return;
  const f = frameOf(r, 20 - 10 * smoothstep(0, 0.22, t));
  const radius = radiusOf(f);
  // One heartbeat: the core eases down and back up mid-life, so the halo pulses instead of just fading.
  const beat = 1 - 0.42 * smoothstep(0.2, 0.34, t) * (1 - smoothstep(0.34, 0.5, t));
  softRing(ctx, f, radius, `rgba(${rgb}, ${0.36 * a})`, 5, 6);
  strokeRing(ctx, f, radius, `rgba(${rgb}, ${0.95 * a * beat})`, 1.4, 5);
}

/** Four corner brackets that snap inward onto the annotation, camera-focus style: precise, quiet, exact. */
function paintFocus(ctx: CanvasRenderingContext2D, r: HighlightRect, rgb: string, t: number): void {
  const a = envelope(t, 0.08, 0.6);
  if (a <= 0.001) return;
  const f = frameOf(r, 26 - 14 * smoothstep(0, 0.28, t));
  const arm = clamp(Math.min(f.w, f.h) * 0.28, 12, 34);

  strokeRing(ctx, f, radiusOf(f), `rgba(${rgb}, ${0.13 * a})`, 1);

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, width, blur] of [
    [`rgba(${CASING_RGB}, ${0.1 * a})`, 4.2, 0],
    [`rgba(${rgb}, ${0.95 * a})`, 2, 9],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.shadowBlur = blur;
    ctx.shadowColor = blur > 0 ? color : 'transparent';
    const corners = [
      [f.x, f.y, 1, 1],
      [f.x + f.w, f.y, -1, 1],
      [f.x + f.w, f.y + f.h, -1, -1],
      [f.x, f.y + f.h, 1, -1],
    ] as const;
    for (const [cx, cy, sx, sy] of corners) {
      const bend = 4;
      ctx.beginPath();
      ctx.moveTo(cx + sx * arm, cy);
      ctx.lineTo(cx + sx * bend, cy);
      ctx.quadraticCurveTo(cx, cy, cx, cy + sy * bend);
      ctx.lineTo(cx, cy + sy * arm);
      ctx.stroke();
    }
  }
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
}

/** A comet that draws the outline around the annotation in one lap, then the whole ring glows and lets go. */
function paintTrace(ctx: CanvasRenderingContext2D, r: HighlightRect, rgb: string, t: number): void {
  const a = envelope(t, 0.05, 0.62);
  if (a <= 0.001) return;
  const f = frameOf(r, 12);
  const radius = radiusOf(f);
  const perimeter = perimeterOf(f, radius);

  const settled = smoothstep(0.62, 0.86, t); // the traced outline resolves into one complete ring
  strokeRing(ctx, f, radius, `rgba(${rgb}, ${(0.16 + 0.62 * settled) * a})`, 1.3, 14 * settled);

  const lap = clamp(t / 0.72, 0, 1);
  if (lap < 1) {
    const head = (1 - (1 - lap) ** 1.7) * perimeter;
    // Head, body and tail chase the same point, so the comet carries a fading trail behind it.
    const bands = [
      { span: 0.06, behind: 0, alpha: 1, width: 2.4, blur: 14 },
      { span: 0.13, behind: 0.06, alpha: 0.42, width: 1.8, blur: 7 },
      { span: 0.22, behind: 0.19, alpha: 0.16, width: 1.6, blur: 4 },
    ];
    ctx.save();
    for (const band of bands) {
      const length = perimeter * band.span;
      ctx.setLineDash([length, perimeter - length]);
      ctx.lineDashOffset = -(head - perimeter * band.behind - length);
      strokeRing(ctx, f, radius, `rgba(${rgb}, ${band.alpha * a})`, band.width, band.blur);
    }
    ctx.restore();
  }
}

/** The quietest option: a feathered band of light just outside the border, with no outline at all. */
function paintHalo(ctx: CanvasRenderingContext2D, r: HighlightRect, rgb: string, t: number): void {
  const a = t < 0.16 ? smoothstep(0, 0.16, t) : 1 - smoothstep(0.16, 1, t);
  if (a <= 0.001) return;
  const grow = 7 * smoothstep(0, 1, t);
  const f = frameOf(r, 14 + grow);
  const radius = radiusOf(f);
  softRing(ctx, f, radius, `rgba(${rgb}, ${0.46 * a})`, 5, 6);
  softRing(ctx, f, radius, `rgba(${rgb}, ${0.26 * a})`, 10, 13);
  softRing(ctx, f, radius, `rgba(${rgb}, ${0.13 * a})`, 16, 22);
}

const PAINTERS: Record<HighlightStyle, (ctx: CanvasRenderingContext2D, r: HighlightRect, rgb: string, t: number) => void> = {
  pulse: paintPulse,
  focus: paintFocus,
  trace: paintTrace,
  halo: paintHalo,
};

/**
 * Paint one frame of the highlight over `rects` (device space), at normalized progress `t` in [0, 1).
 * Pure drawing: it touches no state, so the canvas and the settings preview stay identical by
 * construction. Outside [0, 1) nothing is drawn.
 */
export function paintHighlight(
  ctx: CanvasRenderingContext2D,
  rects: readonly HighlightRect[],
  t: number,
  appearance: AppearanceSettings = DEFAULT_APPEARANCE,
): void {
  if (t < 0 || t >= 1 || rects.length === 0) return;
  const paint = PAINTERS[appearance.highlightStyle];
  const rgb = ACCENT_RGB[appearance.highlightAccent];
  ctx.save();
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  for (const rect of rects) {
    ctx.save();
    paint(ctx, rect, rgb, t);
    ctx.restore();
  }
  ctx.restore();
}

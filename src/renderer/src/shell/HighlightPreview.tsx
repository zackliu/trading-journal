import { useEffect, useRef } from 'react';
import type { AppearanceSettings } from '../../../shared/appearance';
import { highlightDurationMs, paintHighlight } from '../editor/highlight';

interface Props {
  appearance: AppearanceSettings;
  /** Bumped by the caller to replay the highlight from the start. */
  replayKey: number;
}

const IDLE_MS = 700; // breathing room between loops, so each play reads as one deliberate flash

/**
 * A live preview of the browse highlight, played over a miniature review page. It calls the exact
 * same painter the canvas uses, so the preview cannot drift from the real thing — pick a style here
 * and that is precisely what opening a review from a tag bucket will look like.
 */
export function HighlightPreview({ appearance, replayKey }: Props): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const life = highlightDurationMs(appearance.highlightStyle);
    const start = performance.now();
    let raf = 0;

    const frame = (): void => {
      const elapsed = (performance.now() - start) % (life + IDLE_MS);
      ctx.clearRect(0, 0, width, height);
      const marked = drawMiniPage(ctx, width, height);
      paintHighlight(ctx, marked, elapsed / life, appearance);
      raf = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [appearance, replayKey]);

  return (
    <canvas
      className="hlpreview__canvas"
      ref={canvasRef}
      data-testid="highlight-preview"
      data-style={appearance.highlightStyle}
      data-accent={appearance.highlightAccent}
    />
  );
}

/**
 * A miniature stand-in for a chart review: candles, a marked-up entry box and a note. Returns the
 * bounds the highlight plays over — the same shape the real halo receives from live annotations.
 */
function drawMiniPage(ctx: CanvasRenderingContext2D, width: number, height: number): Array<{ x: number; y: number; w: number; h: number }> {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const baseline = height * 0.62;
  const bars = 26;
  const step = width / (bars + 2);
  ctx.lineWidth = 1;
  for (let i = 0; i < bars; i += 1) {
    const x = step * (i + 1.5);
    const wave = Math.sin(i * 0.55) * height * 0.13 + Math.sin(i * 0.21) * height * 0.09;
    const mid = baseline - wave - i * height * 0.006;
    const body = height * 0.07 + ((i * 37) % 11) * height * 0.006;
    const up = i % 3 !== 1;
    ctx.strokeStyle = up ? 'rgba(63, 156, 90, 0.85)' : 'rgba(209, 84, 79, 0.85)';
    ctx.fillStyle = up ? 'rgba(63, 156, 90, 0.18)' : 'rgba(209, 84, 79, 0.5)';
    ctx.beginPath();
    ctx.moveTo(x, mid - body * 0.9);
    ctx.lineTo(x, mid + body * 0.9);
    ctx.stroke();
    ctx.fillRect(x - step * 0.28, mid - body / 2, step * 0.56, body);
    ctx.strokeRect(x - step * 0.28, mid - body / 2, step * 0.56, body);
  }

  // The annotation being browsed: an entry box drawn by the user, plus a quiet trend line.
  ctx.strokeStyle = 'rgba(140, 133, 122, 0.7)';
  ctx.beginPath();
  ctx.moveTo(step * 1.2, baseline + height * 0.12);
  ctx.lineTo(width - step * 1.2, baseline - height * 0.26);
  ctx.stroke();

  const box = { x: width * 0.6, y: height * 0.3, w: width * 0.16, h: height * 0.2 };
  ctx.strokeStyle = '#d1544f';
  ctx.lineWidth = 2;
  ctx.strokeRect(box.x, box.y, box.w, box.h);
  ctx.restore();

  return [box];
}

import { describe, expect, it } from 'vitest';
import { detectCandles, nearestCandleLevel, parseHexColor, type Candle, type Rgb } from '../../src/renderer/src/editor/candleSnap';

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const UP: Rgb = { r: 38, g: 166, b: 154 };
const DOWN: Rgb = { r: 239, g: 83, b: 80 };

interface Bar {
  cx: number;
  high: number;
  bodyTop: number;
  bodyBottom: number;
  low: number;
  colour: Rgb;
}

/** A synthetic chart screenshot: 7 px bodies with a 1 px centre wick, drawn on a flat background. */
function chart(bars: Bar[], extra?: (paint: (x: number, y: number, c: Rgb) => void) => void, bg = WHITE) {
  const width = 240;
  const height = 140;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x: number, y: number, c: Rgb): void => {
    const o = (y * width + x) * 4;
    data[o] = c.r;
    data[o + 1] = c.g;
    data[o + 2] = c.b;
    data[o + 3] = 255;
  };
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) paint(x, y, bg);
  for (const b of bars) {
    for (let y = b.high; y <= b.low; y += 1) paint(b.cx, y, b.colour);
    for (let y = b.bodyTop; y <= b.bodyBottom; y += 1) for (let x = b.cx - 3; x <= b.cx + 3; x += 1) paint(x, y, b.colour);
  }
  extra?.(paint);
  return { width, height, data };
}

const BARS: Bar[] = [0, 1, 2, 3, 4, 5].map((i) => ({
  cx: 20 + i * 16,
  high: 20 + i * 2,
  bodyTop: 35 + i * 2,
  bodyBottom: 60 + i,
  low: 80 + i,
  colour: i % 2 ? DOWN : UP,
}));

/** Detected levels sit on pixel centres; the synthetic bar's rows are integers. */
function expectBar(found: Candle, bar: Bar): void {
  expect(found.cx).toBeCloseTo(bar.cx + 0.5, 5);
  expect(Math.abs(found.high - (bar.high + 0.5))).toBeLessThanOrEqual(1);
  expect(Math.abs(found.low - (bar.low + 0.5))).toBeLessThanOrEqual(1);
  expect(Math.abs(found.bodyTop - (bar.bodyTop + 0.5))).toBeLessThanOrEqual(1);
  expect(Math.abs(found.bodyBottom - (bar.bodyBottom + 0.5))).toBeLessThanOrEqual(1);
}

describe('candle magnet detection', () => {
  it('finds every up and down candle with its wick ends and body edges, estimating the colours', () => {
    const candles = detectCandles(chart(BARS));
    expect(candles).toHaveLength(BARS.length);
    candles.forEach((c, i) => expectBar(c, BARS[i]));
  });

  it('ignores a solid horizontal line and a dashed guide drawn in a candle colour', () => {
    const img = chart(BARS, (paint) => {
      for (let x = 0; x < 240; x += 1) paint(x, 110, DOWN);
      for (let x = 2; x < 230; x += 9) {
        for (let dx = 0; dx < 5; dx += 1) for (let y = 120; y < 123; y += 1) paint(x + dx, y, UP);
      }
    });
    const candles = detectCandles(img);
    expect(candles).toHaveLength(BARS.length);
    expect(candles.every((c) => c.low < 100)).toBe(true);
  });

  it('reads unsaturated (black / grey) candles only when their colours are specified', () => {
    const black: Rgb = { r: 0, g: 0, b: 0 };
    const grey: Rgb = { r: 120, g: 120, b: 120 };
    const mono = BARS.map((b, i) => ({ ...b, colour: i % 2 ? grey : black }));
    expect(detectCandles(chart(mono))).toHaveLength(0);
    const colours = [parseHexColor('#000000'), parseHexColor('#787878')].filter((c): c is Rgb => c !== null);
    const candles = detectCandles(chart(mono), colours);
    expect(candles).toHaveLength(mono.length);
    candles.forEach((c, i) => expectBar(c, mono[i]));
  });

  it('works on a dark chart background', () => {
    const candles = detectCandles(chart(BARS, undefined, { r: 19, g: 23, b: 34 }));
    expect(candles).toHaveLength(BARS.length);
    candles.forEach((c, i) => expectBar(c, BARS[i]));
  });

  it('keeps both colours when one candle colour lies between the background and the other', () => {
    // Teal sits close to the white→blue line, so a blue pixel projects past teal's own (t > 1).
    const blue: Rgb = { r: 21, g: 101, b: 192 };
    const bars = BARS.map((b, i) => ({ ...b, colour: i % 2 ? blue : UP }));
    for (const given of [[], [UP, blue]]) {
      const candles = detectCandles(chart(bars), given);
      expect(candles).toHaveLength(bars.length);
      candles.forEach((c, i) => expectBar(c, bars[i]));
    }
  });
});

describe('candle magnet latch', () => {
  const candle: Candle = { cx: 50, halfWidth: 3.5, high: 20, low: 80, bodyTop: 30, bodyBottom: 60 };

  it('prefers the wick end when the pointer is between it and the body edge', () => {
    expect(nearestCandleLevel([candle], 50, 25, 12)).toEqual({ x: 50, y: 20, level: 'high' });
    expect(nearestCandleLevel([candle], 52, 76, 12)).toEqual({ x: 50, y: 80, level: 'low' });
  });

  it('latches to a body edge when the pointer is right on it', () => {
    expect(nearestCandleLevel([candle], 50, 31, 12)).toEqual({ x: 50, y: 30, level: 'bodyTop' });
    expect(nearestCandleLevel([candle], 49, 59, 12)).toEqual({ x: 50, y: 60, level: 'bodyBottom' });
  });

  it('lets go beyond the reach radius', () => {
    expect(nearestCandleLevel([candle], 50, 45, 12)).toBeNull();
    expect(nearestCandleLevel([candle], 70, 20, 12)).toBeNull();
  });

  it('measures reach per axis for a screenshot stretched unevenly', () => {
    expect(nearestCandleLevel([candle], 62, 20, 12)).toEqual({ x: 50, y: 20, level: 'high' });
    expect(nearestCandleLevel([candle], 62, 20, { x: 6, y: 12 })).toBeNull();
    expect(nearestCandleLevel([candle], 50, 13, 12)).toEqual({ x: 50, y: 20, level: 'high' });
    expect(nearestCandleLevel([candle], 50, 13, { x: 12, y: 6 })).toBeNull();
  });
});

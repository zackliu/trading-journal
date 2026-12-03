import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, store } from './electronApp';
import { BASE_CANVAS_LAYER_ID } from '../../src/shared/domain';

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'tj-magnet-'));
}

const CANVAS = '.canvas-container';
// The one surface: page[0..2900] + gap(12) + strip[2912..3482]; height 1600. Must match the controller.
const SCENE_W = 3482;
const SCENE_H = 1600;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
type Scene = [number, number];

/** A synthetic candle, in chart-image pixels (the image sits at page (0,0), unscaled, so these are page pixels). */
interface Bar {
  cx: number;
  high: number;
  bodyTop: number;
  bodyBottom: number;
  low: number;
  up: boolean;
}

const BARS: Bar[] = [0, 1, 2, 3, 4, 5].map((i) => ({
  cx: 150 + i * 100,
  high: 100 + i * 10,
  bodyTop: 160 + i * 10,
  bodyBottom: 260 + i * 5,
  low: 340 + i * 5,
  up: i % 2 === 0,
}));

/** A 900×500 white chart screenshot with 15 px bodies and 1 px centre wicks, as a PNG base64. */
async function chartPngB64(page: Page, colours: Colours): Promise<string> {
  return page.evaluate(({ bars, colours }) => {
    const c = document.createElement('canvas');
    c.width = 900;
    c.height = 500;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 900, 500);
    for (const b of bars) {
      ctx.fillStyle = b.up ? colours.up : colours.down;
      ctx.fillRect(b.cx, b.high, 1, b.low - b.high + 1);
      ctx.fillRect(b.cx - 7, b.bodyTop, 15, b.bodyBottom - b.bodyTop + 1);
    }
    return c.toDataURL('image/png').split(',')[1];
  }, { bars: BARS, colours });
}

type Colours = { up: string; down: string };
const TRADINGVIEW: Colours = { up: '#26a69a', down: '#ef5350' };
// Unsaturated candles the automatic palette deliberately refuses to guess (black / grey look like text and grid).
const MONO: Colours = { up: '#000000', down: '#787878' };

async function openChartReview(page: Page, colours: Colours = TRADINGVIEW): Promise<string> {
  const { hash } = await store.storeImage(page, await chartPngB64(page, colours));
  const entry = await store.createEntry(page, {
    image: { hash },
    canvasJson: JSON.stringify({
      version: '6.9.1',
      objects: [
        {
          type: 'Image',
          src: `tj-image://${hash}`,
          originX: 'left',
          originY: 'top',
          left: 0,
          top: 0,
          width: 900,
          height: 500,
          scaleX: 1,
          scaleY: 1,
          strokeWidth: 0,
          tjLayerId: BASE_CANVAS_LAYER_ID,
        },
      ],
      tjPage: { width: 2900, height: 1600 },
    }),
    entryTags: [{ group: 'date', value: '2026-07-11' }],
    annotations: [],
  });
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.locator(`[data-testid="entry-item"][data-entry-id="${entry.id}"]`).click();
  await expect(page.getByTestId('editor')).toHaveAttribute('aria-busy', 'false');
  return entry.id;
}

async function canvasBox(page: Page): Promise<Box> {
  const c = page.locator(CANVAS);
  await expect(c).toBeVisible();
  await page.waitForTimeout(300);
  const b = await c.boundingBox();
  if (!b) throw new Error('canvas has no bounding box');
  return b;
}

function pos(box: Box, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx / SCENE_W) * box.width, y: (sy / SCENE_H) * box.height };
}

async function dragScene(page: Page, box: Box, from: Scene, to: Scene): Promise<void> {
  await page.locator(CANVAS).hover({ position: pos(box, from[0], from[1]), force: true });
  await page.mouse.down();
  await page.locator(CANVAS).hover({ position: pos(box, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2), force: true });
  await page.locator(CANVAS).hover({ position: pos(box, to[0], to[1]), force: true });
  await page.mouse.up();
}

type Pt = { x: number; y: number };

/** The two-point segments (lines / arrows / horizontal lines) saved on the page, in creation order. */
async function segments(page: Page, id: string): Promise<Pt[][]> {
  const parsed = JSON.parse((await store.getEntry(page, id))?.canvasJson ?? '{}') as {
    objects?: { points?: Pt[] }[];
  };
  return (parsed.objects ?? []).flatMap((o) => (Array.isArray(o.points) && o.points.length === 2 ? [o.points] : []));
}

async function menuBarVisible(page: Page, app: Awaited<ReturnType<typeof launchApp>>['app']): Promise<boolean> {
  await page.waitForTimeout(150);
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMenuBarVisible() ?? false);
}

/**
 * An Alt key event through Electron's native input path. Unlike Playwright's CDP keyboard, an event
 * the page leaves unhandled here reaches the window's own Alt-toggles-menu-bar logic.
 */
async function nativeAlt(app: Awaited<ReturnType<typeof launchApp>>['app'], type: 'keyDown' | 'keyUp'): Promise<void> {
  await app.evaluate(({ BrowserWindow }, t) => {
    BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({ type: t, keyCode: 'Alt' });
  }, type);
}

// Detected levels sit on pixel centres: a wick end at row r reads as r + 0.5, the wick column as cx + 0.5.
const near = (actual: number, expected: number): void => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1.5);

test('holding Alt latches line endpoints to candle wick ends; without Alt they land where the cursor is', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const id = await openChartReview(page);
  const box = await canvasBox(page);
  const [a, , c] = BARS;

  await page.getByTestId('tab-draw').click();
  await page.getByTestId('tool-line').click();

  // Press a little above-right of bar A's high and release a little below-right of bar C's low — with Alt held.
  // The native Alt events drive the window's menu-bar logic; the CDP ones give the mouse events their altKey.
  await nativeAlt(app, 'keyDown');
  await page.keyboard.down('Alt');
  await dragScene(page, box, [a.cx + 6, a.high - 9], [c.cx + 6, c.low + 9]);
  await nativeAlt(app, 'keyUp');
  await page.keyboard.up('Alt');
  // A magnet gesture's Alt release must not pop the auto-hidden menu bar.
  expect(await menuBarVisible(page, app)).toBe(false);
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await segments(page, id)).length).toBe(1);
  const [snapped] = await segments(page, id);
  near(snapped[0].x, a.cx + 0.5);
  near(snapped[0].y, a.high + 0.5);
  near(snapped[1].x, c.cx + 0.5);
  near(snapped[1].y, c.low + 0.5);

  // The same gesture without Alt is free: the endpoints keep the cursor's offset from the candle.
  await page.keyboard.press('Escape');
  await page.getByTestId('tool-line').click();
  await dragScene(page, box, [a.cx + 6, a.high - 9], [c.cx + 6, c.low + 9]);
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await segments(page, id)).length).toBe(2);
  const free = (await segments(page, id))[1];
  expect(Math.abs(free[0].y - (a.high + 0.5))).toBeGreaterThan(4);
  expect(Math.abs(free[1].y - (c.low + 0.5))).toBeGreaterThan(4);

  await app.close();
});

test('a horizontal line drawn with Alt snaps to the nearest candle level and stays level', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const id = await openChartReview(page);
  const box = await canvasBox(page);
  const bar = BARS[3];

  await page.getByTestId('tab-draw').click();
  await page.getByTestId('tool-hline').click();
  await page.keyboard.down('Alt');
  await dragScene(page, box, [bar.cx - 4, bar.low + 8], [bar.cx + 400, bar.low + 60]);
  await page.keyboard.up('Alt');
  await page.keyboard.press('Control+s');

  await expect.poll(async () => (await segments(page, id)).length).toBe(1);
  const [line] = await segments(page, id);
  near(line[0].y, bar.low + 0.5);
  near(line[1].y, bar.low + 0.5);

  await app.close();
});

type MM = { type?: string; left?: number; top?: number; width?: number; height?: number; mmFlipX?: boolean; mmFlipY?: boolean };

/** A measured move's anchors: A at the base edge's own end, B on the middle line's opposite end. */
function mmAnchors(mm: MM): { a: Pt; b: Pt } {
  const left = mm.left ?? 0;
  const top = mm.top ?? 0;
  const w = mm.width ?? 0;
  const h = mm.height ?? 0;
  return {
    a: { x: mm.mmFlipX ? left + w : left, y: mm.mmFlipY ? top + h : top },
    b: { x: mm.mmFlipX ? left : left + w, y: top + h / 2 },
  };
}

async function measuredMove(page: Page, id: string): Promise<MM | undefined> {
  const parsed = JSON.parse((await store.getEntry(page, id))?.canvasJson ?? '{}') as { objects?: MM[] };
  return (parsed.objects ?? []).find((o) => o.type === 'MeasuredMove');
}

test('Ctrl keeps a measured move\'s latched leg and only stretches its lines sideways, while drawing and editing', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const id = await openChartReview(page);
  const box = await canvasBox(page);
  const [a, , c] = BARS;
  const hover = (s: Scene): Promise<void> => page.locator(CANVAS).hover({ position: pos(box, s[0], s[1]), force: true });

  // Alt latches A to bar A's high and B to bar C's low; adding Ctrl then freezes that leg while the drag
  // carries on to the right, well below the candle — the lines only grow longer.
  await page.getByTestId('tab-draw').click();
  await page.getByTestId('tool-mm').click();
  await page.keyboard.down('Alt');
  await hover([a.cx + 6, a.high - 9]);
  await page.mouse.down();
  await hover([(a.cx + c.cx) / 2, (a.high + c.low) / 2]);
  await hover([c.cx + 6, c.low + 9]);
  await page.keyboard.down('Control');
  await hover([c.cx + 200, c.low + 60]);
  await hover([c.cx + 400, c.low + 90]);
  await page.mouse.up();
  await page.keyboard.up('Control');
  await page.keyboard.up('Alt');
  await page.keyboard.press('Control+s');

  await expect.poll(async () => (await measuredMove(page, id)) !== undefined).toBe(true);
  const drawn = mmAnchors((await measuredMove(page, id))!);
  near(drawn.a.x, a.cx + 0.5);
  near(drawn.a.y, a.high + 0.5);
  near(drawn.b.y, c.low + 0.5);
  expect(Math.abs(drawn.b.x - (c.cx + 400))).toBeLessThan(4);

  // Ctrl on the selected measured move's A handle stretches the lines to the left at A's own height;
  // the leg and the untouched B stay exactly put.
  await hover([drawn.a.x, drawn.a.y]);
  await page.mouse.down();
  await page.keyboard.down('Control');
  await hover([drawn.a.x - 40, drawn.a.y + 30]);
  await hover([drawn.a.x - 90, drawn.a.y + 70]);
  await page.mouse.up();
  await page.keyboard.up('Control');
  await page.keyboard.press('Control+s');

  await expect.poll(async () => mmAnchors((await measuredMove(page, id))!).a.x).toBeLessThan(drawn.a.x - 60);
  const edited = mmAnchors((await measuredMove(page, id))!);
  expect(Math.abs(edited.a.x - (drawn.a.x - 90))).toBeLessThan(4);
  expect(edited.a.y).toBeCloseTo(drawn.a.y, 6);
  expect(edited.b.x).toBeCloseTo(drawn.b.x, 6);
  expect(edited.b.y).toBeCloseTo(drawn.b.y, 6);

  await app.close();
});

test('candle colours picked in Settings let the magnet read black / grey candles, and persist machine-locally', async () => {
  const dataDir = tempDataDir();
  const userData = mkdtempSync(join(tmpdir(), 'tj-ud-'));
  let launched = await launchApp(dataDir, userData);
  const { page } = launched;
  const id = await openChartReview(page, MONO);
  const box = await canvasBox(page);
  const bar = BARS[2];
  const drawHline = async (): Promise<void> => {
    await page.keyboard.press('Escape');
    await page.getByTestId('tab-draw').click();
    await page.getByTestId('tool-hline').click();
    await page.keyboard.down('Alt');
    await dragScene(page, box, [bar.cx - 4, bar.high - 8], [bar.cx + 400, bar.high + 40]);
    await page.keyboard.up('Alt');
    await page.keyboard.press('Control+s');
  };

  // Automatic recognition leaves unsaturated candles alone, so the line stays where the cursor pressed.
  await drawHline();
  await expect.poll(async () => (await segments(page, id)).length).toBe(1);
  expect(Math.abs((await segments(page, id))[0][0].y - (bar.high + 0.5))).toBeGreaterThan(4);

  await page.keyboard.press('Escape');
  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-general').click();
  await page.getByTestId('settings-tab-appearance').click();
  await expect(page.getByTestId('candle-color-up')).toHaveAttribute('data-color', 'auto');
  await page.getByTestId('candle-color-up-input').fill(MONO.up, { force: true });
  await page.getByTestId('candle-color-down-input').fill(MONO.down, { force: true });
  await expect(page.getByTestId('candle-color-down')).toHaveAttribute('data-color', MONO.down);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('general-settings')).toHaveCount(0);

  // The same gesture now latches onto the black candle's high.
  await drawHline();
  await expect.poll(async () => (await segments(page, id)).length).toBe(2);
  near((await segments(page, id))[1][0].y, bar.high + 0.5);
  await expect
    .poll(async () => {
      const a = await store.getAppearance(page);
      return [a.candleUpColor, a.candleDownColor];
    })
    .toEqual([MONO.up, MONO.down]);

  await launched.app.close();

  // Machine-local app config: the colours come back on relaunch; "auto" removes the key again.
  launched = await launchApp(dataDir, userData);
  expect(await store.getAppearance(launched.page)).toMatchObject({ candleUpColor: MONO.up, candleDownColor: MONO.down });
  await launched.page.getByTestId('ribbon-general').click();
  await launched.page.getByTestId('settings-tab-appearance').click();
  await launched.page.getByTestId('candle-color-up-auto').click();
  await expect(launched.page.getByTestId('candle-color-up')).toHaveAttribute('data-color', 'auto');
  await expect.poll(async () => (await store.getAppearance(launched.page)).candleUpColor).toBeUndefined();

  await launched.app.close();
});

test('a bare Alt tap still toggles the auto-hidden menu bar, even while a drawing tool hovers a candle', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await openChartReview(page);
  const box = await canvasBox(page);
  const bar = BARS[0];

  // Pressing Alt over a candle previews the latch, but a preview alone is not a magnet gesture.
  await page.getByTestId('tab-draw').click();
  await page.getByTestId('tool-line').click();
  await page.locator(CANVAS).hover({ position: pos(box, bar.cx + 4, bar.high - 6), force: true });

  expect(await menuBarVisible(page, app)).toBe(false);
  await nativeAlt(app, 'keyDown');
  await nativeAlt(app, 'keyUp');
  expect(await menuBarVisible(page, app)).toBe(true);

  await app.close();
});

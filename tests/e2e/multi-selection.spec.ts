import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, store } from './electronApp';

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'tj-multisel-'));
}

const CANVAS = '.canvas-container';
const SCENE_W = 3482;
const SCENE_H = 1600;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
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

async function drag(page: Page, box: Box, from: [number, number], to: [number, number]): Promise<void> {
  await page.locator(CANVAS).hover({ position: pos(box, from[0], from[1]), force: true });
  await page.mouse.down();
  await page.locator(CANVAS).hover({ position: pos(box, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2), force: true });
  await page.locator(CANVAS).hover({ position: pos(box, to[0], to[1]), force: true });
  await page.mouse.up();
}

async function newReview(page: Page): Promise<string> {
  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-new').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  const id = (await store.listEntries(page))[0]?.id;
  if (!id) throw new Error('expected an open review');
  return id;
}

interface Shape {
  type: string;
  left: number;
  top: number;
  strokeDashArray: number[] | null;
}

/** The two drawn shapes as persisted, ordered left to right. */
async function shapes(page: Page, entryId: string): Promise<Shape[]> {
  const entry = await store.getEntry(page, entryId);
  const data = JSON.parse(entry?.canvasJson ?? '{}') as { objects?: Array<Record<string, unknown>> };
  return (data.objects ?? [])
    .filter((o) => o.type === 'Rect' || o.type === 'Polyline')
    .map((o) => o as unknown as Shape)
    .sort((a, b) => a.left - b.left);
}

/** Draw a rectangle and a line, then select both with a marquee. */
async function drawPairAndSelect(page: Page, entryId: string, box: Box): Promise<Shape[]> {
  await page.getByTestId('tool-rect').click();
  await drag(page, box, [400, 320], [700, 540]);
  await page.getByTestId('tool-line').click();
  await drag(page, box, [900, 340], [1200, 520]);
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await shapes(page, entryId)).length).toBe(2);
  const before = await shapes(page, entryId);

  await page.getByTestId('tool-select').click();
  await drag(page, box, [340, 260], [1260, 600]);
  return before;
}

test('styling several selected drawings at once never moves them', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const entry = await newReview(page);
  const box = await canvasBox(page);
  const before = await drawPairAndSelect(page, entry, box);

  await page.getByTestId('dash-dashed').click();
  await page.keyboard.press('Control+s');
  await expect
    .poll(async () => (await shapes(page, entry)).every((s) => (s.strokeDashArray?.length ?? 0) > 0))
    .toBe(true);

  // The style applied to both, and the saved page coordinates are untouched: a multi-selection is a
  // transient UI grouping, never a change of coordinate space in the stored review.
  const after = await shapes(page, entry);
  expect(after).toHaveLength(2);
  after.forEach((shape, i) => {
    expect(Math.abs(shape.left - before[i].left)).toBeLessThan(1);
    expect(Math.abs(shape.top - before[i].top)).toBeLessThan(1);
  });

  // Reopening the review must render them in the same place.
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  const reopened = await shapes(page, entry);
  reopened.forEach((shape, i) => {
    expect(Math.abs(shape.left - before[i].left)).toBeLessThan(1);
    expect(Math.abs(shape.top - before[i].top)).toBeLessThan(1);
  });

  await app.close();
});

test('dragging several selected drawings at once is saved, as one undo step', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const entry = await newReview(page);
  const box = await canvasBox(page);
  const before = await drawPairAndSelect(page, entry, box);

  await drag(page, box, [550, 430], [550, 710]);
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await shapes(page, entry))[0].top).toBeGreaterThan(before[0].top + 200);

  // Both moved together by the same amount; neither drifted sideways.
  const moved = await shapes(page, entry);
  const delta = moved[0].top - before[0].top;
  moved.forEach((shape, i) => {
    expect(Math.abs(shape.left - before[i].left)).toBeLessThan(1);
    expect(Math.abs(shape.top - before[i].top - delta)).toBeLessThan(2);
  });

  // The drag is exactly one history step, so a single undo puts both back.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Math.abs((await shapes(page, entry))[0].top - before[0].top)).toBeLessThan(2);
  const undone = await shapes(page, entry);
  undone.forEach((shape, i) => {
    expect(Math.abs(shape.top - before[i].top)).toBeLessThan(2);
  });

  await app.close();
});

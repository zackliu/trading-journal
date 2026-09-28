import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, store } from './electronApp';
import { BASE_CANVAS_LAYER_ID, type Annotation, type CreateEntryInput } from '../../src/shared/domain';

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'tj-search-'));
}

// The one fit-to-viewport surface: page[0..2900] + gap + stamp strip = 3482 × 1600 scene px.
const SCENE_W = 3482;
const SCENE_H = 1600;
const BOX_W = 420;
const BOX_H = 60;

interface TextSpec {
  id: string;
  text: string;
  left: number;
  top: number;
}

function textBox(spec: TextSpec): Record<string, unknown> {
  return {
    type: 'TextBoxAnnotation',
    originX: 'left',
    originY: 'top',
    left: spec.left,
    top: spec.top,
    width: BOX_W,
    fontSize: 32,
    fill: '#222222',
    text: spec.text,
    boxStroke: '#333333',
    boxStrokeWidth: 2,
    boxFill: 'transparent',
    tjId: spec.id,
    tjLayerId: BASE_CANVAS_LAYER_ID,
  };
}

function textAnnotation(spec: TextSpec): Annotation {
  return { id: spec.id, bounds: { x: spec.left, y: spec.top, width: BOX_W, height: BOX_H }, tags: [] };
}

function entryInput(date: string, title: string | null, texts: TextSpec[], extra: Record<string, unknown>[] = [], extraAnnotations: Annotation[] = []): CreateEntryInput {
  const objects: Record<string, unknown>[] = [];
  if (title !== null) {
    objects.push({ type: 'TextBoxAnnotation', tjRole: 'title', text: title, left: 40, top: 40, originY: 'center', width: 2800, fontSize: 40 });
  }
  objects.push(...texts.map(textBox), ...extra);
  return {
    canvasJson: JSON.stringify({ version: '6', tjPage: { width: 2900, height: 1600 }, objects }),
    entryTags: [{ group: 'date', value: date }],
    annotations: [...texts.map(textAnnotation), ...extraAnnotations],
  };
}

const ALPHA: TextSpec = { id: 'a1', text: 'alpha: wait for the pullback', left: 300, top: 400 };
const BETA_A: TextSpec = { id: 'a2', text: 'beta: failed breakout,\nthen the second leg', left: 1700, top: 1100 };
const BETA_B: TextSpec = { id: 'b1', text: 'Beta squeeze into the close', left: 500, top: 500 };
// Top-right of the page: on screen it sits under the floating search panel.
const CORNER_B: TextSpec = { id: 'b2', text: 'corner note', left: 2400, top: 200 };

const TAGGED_RECT = {
  type: 'Rect',
  left: 1200,
  top: 300,
  width: 200,
  height: 120,
  fill: 'transparent',
  stroke: '#f85149',
  strokeWidth: 3,
  tjId: 'r1',
  tjLayerId: BASE_CANVAS_LAYER_ID,
  tjTags: [{ group: 'setup', value: 'beta' }],
};

async function seed(page: Page): Promise<{ a: string; b: string }> {
  const a = await store.createEntry(page, entryInput('2026-07-01', 'Opening drive', [ALPHA, BETA_A]));
  const b = await store.createEntry(
    page,
    entryInput('2026-07-03', null, [BETA_B, CORNER_B], [TAGGED_RECT], [
      { id: 'r1', bounds: { x: 1200, y: 300, width: 200, height: 120 }, tags: [{ group: 'setup', value: 'beta' }] },
    ]),
  );
  return { a: a.id, b: b.id };
}

type Region = { x: number; y: number; w: number; h: number };

function around(spec: TextSpec, margin = 70): Region {
  return { x: spec.left - margin, y: spec.top - margin, w: BOX_W + margin * 2, h: BOX_H + margin * 2 };
}

/**
 * Count, every frame for `ms`, the highlight-accent (default azure) pixels in two scene regions of the
 * loaded editor's canvas. Page content here is black / grey / red on white, so accent ink can only be
 * the halo. Each frame records which canvas element it came from, so frames of a page being navigated
 * away from can be discarded.
 */
function sampleRegions(page: Page, ms: number, target: Region, control: Region): Promise<Array<[number, number, number]>> {
  return page.evaluate(
    async ({ ms, target, control, sceneW, sceneH }) => {
      const ids = new WeakMap<HTMLCanvasElement, number>();
      let nextId = 0;
      const frames: Array<[number, number, number]> = [];
      const end = performance.now() + ms;
      const accentPixels = (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, r: typeof target): number => {
        const sx = canvas.width / sceneW;
        const sy = canvas.height / sceneH;
        const data = ctx.getImageData(Math.round(r.x * sx), Math.round(r.y * sy), Math.round(r.w * sx), Math.round(r.h * sy)).data;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          const [red, green, blue] = [data[i], data[i + 1], data[i + 2]];
          if (blue > 150 && blue - red > 60 && blue - green > 30) count += 1;
        }
        return count;
      };
      while (performance.now() < end) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const editor = document.querySelector('[data-testid="editor"]');
        if (!editor || editor.getAttribute('aria-busy') !== 'false') continue;
        const canvas = editor.querySelector<HTMLCanvasElement>('canvas.lower-canvas');
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) continue;
        if (!ids.has(canvas)) ids.set(canvas, ++nextId);
        frames.push([ids.get(canvas) as number, accentPixels(ctx, canvas, target), accentPixels(ctx, canvas, control)]);
      }
      return frames;
    },
    { ms, target, control, sceneW: SCENE_W, sceneH: SCENE_H },
  );
}

/** The halo played over `target` and nowhere near `control`, on the page that ended up open — then left. */
function expectFlashOnTargetOnly(frames: Array<[number, number, number]>): void {
  expect(frames.length).toBeGreaterThan(10);
  const lastCanvas = frames[frames.length - 1][0];
  const settled = frames.filter((frame) => frame[0] === lastCanvas);
  expect(Math.max(...settled.map((frame) => frame[1]))).toBeGreaterThan(20);
  expect(Math.max(...settled.map((frame) => frame[2]))).toBe(0);
  // Derived and transient: once the halo ends no accent ink remains on the page.
  expect(settled[settled.length - 1][1]).toBe(0);
}

function railThumb(page: Page, entryId: string) {
  return page.locator(`[data-testid="entry-item"][data-entry-id="${entryId}"]`);
}

// ---- Contract: literal text search over titles + text boxes, derived at query time ----

test('text search finds titles and text boxes across reviews, newest first, with context, and tracks every edit', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const { a, b } = await seed(page);
  const beforeA = await store.getEntry(page, a);

  const beta = await store.searchText(page, '  BETA ');
  expect(beta.query).toBe('BETA');
  expect(beta.totalHits).toBe(2);
  expect(beta.truncated).toBe(false);
  expect(beta.unreadableEntries).toBe(0);
  // Newest review first; a tag value that happens to read "beta" is classification, not text.
  expect(beta.entries.map((group) => group.entryId)).toEqual([b, a]);
  expect(beta.entries[0].hits.map((hit) => hit.source)).toEqual([{ kind: 'annotation', annotationId: 'b1' }]);
  expect(beta.entries[1]).toMatchObject({ date: '2026-07-01', title: 'Opening drive' });
  expect(beta.entries[1].hits).toEqual([
    {
      source: { kind: 'annotation', annotationId: 'a2' },
      snippet: { before: '', match: 'beta', after: ': failed breakout, then the second leg', clippedStart: false, clippedEnd: false },
      matchCount: 1,
    },
  ]);

  // Whitespace in the query matches any whitespace (a line break included); the title is searchable.
  const leg = await store.searchText(page, 'breakout, then');
  expect(leg.entries.map((group) => group.hits.map((hit) => hit.source))).toEqual([[{ kind: 'annotation', annotationId: 'a2' }]]);
  const title = await store.searchText(page, 'opening');
  expect(title.entries).toHaveLength(1);
  expect(title.entries[0].hits[0].source).toEqual({ kind: 'entry-title' });

  // Within a page: title first, then text boxes in reading order (top → bottom).
  const the = await store.searchText(page, 'the');
  expect(the.entries.find((group) => group.entryId === a)?.hits.map((hit) => hit.source)).toEqual([
    { kind: 'annotation', annotationId: 'a1' },
    { kind: 'annotation', annotationId: 'a2' },
  ]);

  expect((await store.searchText(page, '   ')).entries).toEqual([]);
  await expect(store.searchText(page, 'x'.repeat(201))).rejects.toThrow();

  // Searching never writes the journal.
  expect((await store.getEntry(page, a))?.updatedAt).toBe(beforeA?.updatedAt);

  // An edit is searchable at once: the old text is gone, the new text is found.
  await store.updateEntry(page, a, entryInput('2026-07-01', 'Opening drive', [ALPHA, { ...BETA_A, text: 'gamma retest' }]));
  expect((await store.searchText(page, 'beta')).entries.map((group) => group.entryId)).toEqual([b]);
  expect((await store.searchText(page, 'GAMMA')).entries.map((group) => group.entryId)).toEqual([a]);

  // A deleted review leaves no search residue.
  await store.deleteEntry(page, b);
  expect((await store.searchText(page, 'beta')).totalHits).toBe(0);

  await app.close();
});

// ---- UI: Ctrl+F panel → context → open the page and replay the highlight ----

test('Ctrl+F opens a floating search whose results open their page and flash the matched text box', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const { a, b } = await seed(page);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await expect(railThumb(page, a)).toBeVisible();

  await page.keyboard.press('Control+f');
  const panel = page.getByTestId('search-panel');
  const input = page.getByTestId('search-input');
  await expect(panel).toBeVisible();
  await expect(input).toBeFocused();
  await expect(page.getByTestId('search-hint')).toBeVisible();

  await input.fill('beta');
  const hits = page.getByTestId('search-hit');
  await expect(hits).toHaveCount(2);
  await expect(page.getByTestId('search-summary')).toHaveText('2 matches in 2 reviews');
  await expect(page.getByTestId('search-group')).toHaveCount(2);
  await expect(page.getByTestId('search-group').nth(1)).toContainText('Opening drive');
  await expect(hits.nth(1)).toContainText('beta: failed breakout, then the second leg');
  await expect(hits.nth(1).locator('mark')).toHaveText('beta');
  // Typing alone never navigates.
  await expect(page.getByTestId('editor')).toHaveCount(0);

  // Enter opens the first result's page.
  await input.press('Enter');
  await expect(railThumb(page, b)).toHaveClass(/is-active/);
  await expect(page.getByTestId('search-position')).toHaveText('1 / 2');
  await expect(input).toBeFocused();

  // Clicking a result on another page switches to it and haloes that text box — not its neighbour.
  const crossPage = sampleRegions(page, 3200, around(BETA_A), around(ALPHA));
  await hits.nth(1).click();
  await expect(railThumb(page, a)).toHaveClass(/is-active/);
  expectFlashOnTargetOnly(await crossPage);
  await expect(panel).toBeVisible();
  await expect(panel).not.toHaveClass(/is-yielding/);
  await expect(page.getByTestId('search-position')).toHaveText('2 / 2');

  // Picking a result on the page already open replays the halo in place.
  const samePage = sampleRegions(page, 2800, around(BETA_A), around(ALPHA));
  await hits.nth(1).click();
  expectFlashOnTargetOnly(await samePage);

  // The field stays the keyboard home after a click: Enter steps on from the result just opened
  // (wrapping around to the first).
  await expect(input).toBeFocused();
  await input.press('Enter');
  await expect(railThumb(page, b)).toHaveClass(/is-active/);

  // A title hit opens its page.
  await input.fill('opening');
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText('Opening drive');
  await expect(hits.first()).toHaveAttribute('data-source', 'entry-title');
  await hits.first().click();
  await expect(railThumb(page, a)).toHaveClass(/is-active/);

  // A found text box hidden under the panel: the panel turns see-through while its halo plays.
  await input.fill('corner');
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText('corner note');
  await hits.first().click();
  await expect(railThumb(page, b)).toHaveClass(/is-active/);
  await expect(panel).toHaveClass(/is-yielding/);
  await expect(panel).not.toHaveClass(/is-yielding/);

  // Esc closes; Ctrl+F brings it back with the last query selected, ready to be replaced.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('Control+f');
  await expect(panel).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('corner');
  expect(await input.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 6]);
  await expect(hits).toHaveCount(1);

  // The ribbon button is the visible toggle for the same panel.
  await expect(page.getByTestId('ribbon-search')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('ribbon-search').click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('ribbon-search')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('ribbon-search').click();
  await expect(panel).toBeVisible();
  await expect(input).toBeFocused();

  // An open dialog owns the keyboard: Ctrl+F does not open search underneath it.
  await page.getByTestId('search-close').click();
  await expect(panel).toHaveCount(0);
  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-settings').click();
  await page.keyboard.press('Control+f');
  await expect(panel).toHaveCount(0);

  await app.close();
});

test('an open search re-runs as the open page is edited', async () => {
  const { app, page } = await launchApp(tempDataDir());
  const { a } = await seed(page);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await railThumb(page, a).click();
  await expect(page.getByTestId('editor')).toHaveAttribute('aria-busy', 'false');

  await page.keyboard.press('Control+f');
  await page.getByTestId('search-input').fill('alpha');
  await expect(page.getByTestId('search-hit')).toHaveCount(1);

  // Select the found text box on the page and delete it: the auto-save refreshes the open results.
  const canvas = page.locator('.canvas-container');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('canvas has no bounding box');
  await canvas.click({
    position: { x: ((ALPHA.left + 40) / SCENE_W) * box.width, y: ((ALPHA.top + 20) / SCENE_H) * box.height },
    force: true,
  });
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('search-summary')).toHaveText('No text matches “alpha”');
  await expect(page.getByTestId('search-hit')).toHaveCount(0);

  // Focus is on the page now (not in a field): Esc still dismisses the panel.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('search-panel')).toHaveCount(0);

  await app.close();
});

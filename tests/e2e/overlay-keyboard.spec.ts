import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, store } from './electronApp';

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'tj-overlay-'));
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

async function newReview(page: Page): Promise<string> {
  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-new').click();
  await expect(page.getByTestId('editor')).toBeVisible();
  const id = (await store.listEntries(page))[0]?.id;
  if (!id) throw new Error('expected an open review');
  return id;
}

/** Draw one page rectangle (it stays selected afterwards) and persist the review. */
async function drawAndSave(page: Page, entryId: string): Promise<void> {
  const box = await canvasBox(page);
  await page.getByTestId('tool-rect').click();
  await page.locator(CANVAS).hover({ position: pos(box, 400, 320), force: true });
  await page.mouse.down();
  await page.locator(CANVAS).hover({ position: pos(box, 720, 540), force: true });
  await page.mouse.up();
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await store.getEntry(page, entryId))?.annotations.length ?? 0).toBe(1);
}

// ---- Escape belongs to the topmost overlay only ----

test('Escape cancels the confirmation without also closing the Settings dialog behind it', async () => {
  const { app, page } = await launchApp(tempDataDir());

  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'trend' });
  const entry = await newReview(page);
  await store.setEntryTags(page, entry, [{ group: 'setup', value: 'trend' }]);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');

  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-settings').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();

  // The value is in use, so deleting it asks first.
  await page.getByTestId('settings-del-value-setup-trend').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  // Escape belongs to the confirmation only — Settings must survive it.
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  expect((await store.listGroups(page)).find((g) => g.id === 'setup')?.values.length).toBe(1);

  // A second Escape now closes Settings itself.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);

  await app.close();
});

test('Escape closes the View filter builder and the Result types dialog', async () => {
  const { app, page } = await launchApp(tempDataDir());

  await page.getByTestId('tab-view').click();
  await page.getByTestId('view-edit').click();
  await expect(page.getByTestId('view-builder')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('view-builder')).toHaveCount(0);

  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-result-settings').click();
  await expect(page.getByTestId('result-settings')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('result-settings')).toHaveCount(0);

  await app.close();
});

// ---- A dialog owns the keyboard: canvas shortcuts must not edit the page behind it ----

test('Backspace with a dialog open never deletes the annotation hidden behind it', async () => {
  const { app, page } = await launchApp(tempDataDir());

  const entry = await newReview(page);
  await drawAndSave(page, entry);

  // Select the rectangle for real, then bury it under a dialog.
  await page.locator(CANVAS).click({ position: pos(await canvasBox(page), 560, 430), force: true });
  await expect(page.getByTestId('tab-annotation')).toBeVisible();
  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-settings').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  await expect(page.getByTestId('tab-annotation')).toBeVisible(); // still selected behind the dialog

  await page.keyboard.press('Backspace');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);

  await page.keyboard.press('Control+s');
  await page.waitForTimeout(300);
  expect((await store.getEntry(page, entry))?.annotations.length).toBe(1);

  // The same keys still delete once the dialog is out of the way.
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await store.getEntry(page, entry))?.annotations.length ?? -1).toBe(0);

  await app.close();
});

test('Ctrl+N with a dialog open does not switch the review underneath it', async () => {
  const { app, page } = await launchApp(tempDataDir());

  const entry = await newReview(page);
  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-general').click();
  await expect(page.getByTestId('general-settings')).toBeVisible();

  await page.keyboard.press('Control+n');
  await page.waitForTimeout(300);
  expect((await store.listEntries(page)).length).toBe(1);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('general-settings')).toHaveCount(0);
  await page.keyboard.press('Control+n');
  await expect.poll(async () => (await store.listEntries(page)).length).toBe(2);
  expect((await store.listEntries(page))[0].id).not.toBe(entry);

  await app.close();
});

// ---- The left-rail pivot dropdown is a popover, not a sticky panel ----

test('the pivot dropdown closes on Escape and on a press outside it', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await newReview(page);

  await page.getByTestId('pivot-selector').click();
  await expect(page.getByTestId('pivot-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('pivot-menu')).toHaveCount(0);

  await page.getByTestId('pivot-selector').click();
  await expect(page.getByTestId('pivot-menu')).toBeVisible();
  await page.locator('.main').click({ position: { x: 8, y: 8 }, force: true });
  await expect(page.getByTestId('pivot-menu')).toHaveCount(0);

  await app.close();
});

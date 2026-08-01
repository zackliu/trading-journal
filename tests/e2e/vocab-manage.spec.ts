import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp, store } from './electronApp';

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'tj-vocab-manage-'));
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function canvasBox(page: Page): Promise<Box> {
  const c = page.locator('.canvas-container');
  await expect(c).toBeVisible();
  await page.waitForTimeout(300);
  const b = await c.boundingBox();
  if (!b) throw new Error('canvas has no bounding box');
  return b;
}

async function drag(page: Page, box: Box, x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await page.mouse.move(box.x + x1, box.y + y1);
  await page.mouse.down();
  await page.mouse.move(box.x + x2, box.y + y2, { steps: 6 });
  await page.mouse.up();
}

async function reload(page: Page): Promise<void> {
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
}

// ---- Rename (display label only; the stable id never changes) ----

test('renaming a group or value in Settings changes only the display label, keeping the id', async () => {
  const { app, page } = await launchApp(tempDataDir());

  await page.getByTestId('ribbon-settings').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  await page.getByTestId('settings-group-name').fill('Setup');
  await page.getByTestId('settings-add-group').click();
  await page.getByTestId('settings-add-value-setup').fill('Trend');
  await page.getByTestId('settings-add-value-setup').press('Enter');
  await expect(page.getByTestId('settings-value-setup-trend')).toBeVisible();

  // Rename the group: pencil → input → Enter.
  await page.getByTestId('settings-group-name-setup-edit').click();
  await page.getByTestId('settings-group-name-setup-input').fill('Entry Setup');
  await page.getByTestId('settings-group-name-setup-input').press('Enter');
  await expect(page.getByTestId('settings-group-setup')).toContainText('Entry Setup');

  // Rename the value the same way.
  await page.getByTestId('settings-value-name-setup-trend-edit').click();
  await page.getByTestId('settings-value-name-setup-trend-input').fill('Pullback Trend');
  await page.getByTestId('settings-value-name-setup-trend-input').press('Enter');
  await expect(page.getByTestId('settings-value-setup-trend')).toContainText('Pullback Trend');

  // The ids are untouched — only the labels moved.
  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  expect(group?.label).toBe('Entry Setup');
  expect(group?.values.find((v) => v.value === 'trend')?.label).toBe('Pullback Trend');

  await app.close();
});

// ---- Symbols in labels (slugify strips them from the derived id; a resulting collision is rejected) ----

test('symbols like + and & are preserved in labels but stripped from ids, and a resulting collision is rejected', async () => {
  const { app, page } = await launchApp(tempDataDir());

  await page.getByTestId('ribbon-settings').click();
  await page.getByTestId('settings-group-name').fill('Setup');
  await page.getByTestId('settings-add-group').click();
  await expect(page.getByTestId('settings-group-setup')).toBeVisible();

  // "Setup+" slugifies to the same id ("setup") as the existing group -> rejected, not silently
  // relabeled/re-pinned onto the existing one.
  await page.getByTestId('settings-group-name').fill('Setup+');
  await page.getByTestId('settings-add-group').click();
  await expect(page.getByTestId('settings-dialog')).toContainText('already exists');
  await expect(page.getByTestId('settings-group-setup')).toContainText('Setup');
  expect((await store.listGroups(page)).map((g) => g.id)).toEqual(['setup']);

  // A genuinely distinct name creates a real second group; the symbol survives verbatim in its
  // label even though it is stripped from the derived id.
  await page.getByTestId('settings-group-name').fill('R&D');
  await page.getByTestId('settings-add-group').click();
  const rdGroup = (await store.listGroups(page)).find((g) => g.label === 'R&D');
  expect(rdGroup?.id).toBe('rd');

  // Same rule one level down, inside a group's values.
  await page.getByTestId('settings-add-value-setup').fill('TRD');
  await page.getByTestId('settings-add-value-setup').press('Enter');
  await page.getByTestId('settings-add-value-setup').fill('TRD+');
  await page.getByTestId('settings-add-value-setup').press('Enter');
  await expect(page.getByTestId('settings-group-setup')).toContainText('already exists');
  expect((await store.listGroups(page)).find((g) => g.id === 'setup')?.values.map((v) => v.value)).toEqual(['trd']);

  await app.close();
});

// ---- Soft-delete: an unused entry archives without a prompt and can be restored ----

test('deleting an unused value archives it silently, and Archived can restore it', async () => {
  const { app, page } = await launchApp(tempDataDir());

  await page.getByTestId('ribbon-settings').click();
  await page.getByTestId('settings-group-name').fill('Setup');
  await page.getByTestId('settings-add-group').click();
  await page.getByTestId('settings-add-value-setup').fill('Trend');
  await page.getByTestId('settings-add-value-setup').press('Enter');
  await expect(page.getByTestId('settings-value-setup-trend')).toBeVisible();

  // Unused (count 0) → deletes straight away, no confirmation.
  await page.getByTestId('settings-del-value-setup-trend').click();
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  await expect(page.getByTestId('settings-value-setup-trend')).toHaveCount(0);

  // It is archived, not destroyed — Archived lists it and restores it.
  await page.getByTestId('settings-archived-toggle').click();
  await expect(page.getByTestId('settings-archived-value-setup-trend')).toBeVisible();
  await page.getByTestId('settings-restore-value-setup-trend').click();
  await expect(page.getByTestId('settings-value-setup-trend')).toBeVisible();
  expect((await store.listGroups(page)).find((g) => g.id === 'setup')?.values.map((v) => v.value)).toEqual(['trend']);

  await app.close();
});

// ---- Soft-delete: an in-use entry asks first, then archives (restorable) ----

test('deleting an in-use value confirms first, then archives it (recoverable)', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'h2' });
  await reload(page);

  // Put the value in use: tag an annotation with setup:h2.
  await page.getByTestId('ribbon-new').click();
  const box = await canvasBox(page);
  await page.getByTestId('tool-rect').click();
  await drag(page, box, 40, 40, 240, 160);
  await expect(page.getByTestId('tab-annotation')).toBeVisible();
  await page.getByTestId('tab-annotation').click();
  await page.getByTestId('qtag-setup-h2').click();
  await expect.poll(async () => (await store.queryByTag(page, { group: 'setup', value: 'h2' })).length).toBe(1);

  await page.getByTestId('tab-home').click();
  await page.getByTestId('ribbon-settings').click();
  await expect(page.getByTestId('settings-value-setup-h2').locator('.svalue__count')).toHaveText('1');

  // In use (count 1) → a confirmation appears; cancelling keeps the value.
  await page.getByTestId('settings-del-value-setup-h2').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await expect(page.getByTestId('confirm-dialog')).toContainText('1 review');
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('settings-value-setup-h2')).toBeVisible();

  // Confirming archives it — hidden from the active list but kept and restorable.
  await page.getByTestId('settings-del-value-setup-h2').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('settings-value-setup-h2')).toHaveCount(0);
  await page.getByTestId('settings-archived-toggle').click();
  await expect(page.getByTestId('settings-archived-value-setup-h2')).toBeVisible();
  await page.getByTestId('settings-restore-value-setup-h2').click();
  await expect(page.getByTestId('settings-value-setup-h2')).toBeVisible();

  // The tag usage was never touched by archiving/restoring the registry entry.
  expect((await store.queryByTag(page, { group: 'setup', value: 'h2' })).length).toBe(1);

  await app.close();
});

// ---- Permanently delete an archived tag ("empty from recycle bin") ----

test('permanently deleting an archived value drops the record, never the tag usage (no cascade)', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'h2' });

  // An entry uses setup:h2, then the value is archived.
  await store.createEntry(page, { canvasJson: '{}', entryTags: [{ group: 'setup', value: 'h2' }], annotations: [] });
  await store.deleteValue(page, 'setup', 'h2');
  expect((await store.listArchivedGroups(page)).values.map((v) => `${v.groupId}:${v.value}`)).toContain('setup:h2');

  // Purge = empty from recycle bin: the archived declaration is gone from the registry entirely.
  await store.purgeValue(page, 'setup', 'h2');
  expect((await store.listArchivedGroups(page)).values.map((v) => `${v.groupId}:${v.value}`)).not.toContain('setup:h2');
  expect((await store.listGroups(page)).find((g) => g.id === 'setup')?.values.map((v) => v.value)).toEqual([]);

  // ...but the entry's tag usage is untouched — it still queries under setup:h2.
  expect((await store.queryEntriesByTag(page, { group: 'setup', value: 'h2' })).length).toBe(1);

  await app.close();
});

test('permanently deleting an archived group drops the group, not the usage', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'h2' });
  await store.createEntry(page, { canvasJson: '{}', entryTags: [{ group: 'setup', value: 'h2' }], annotations: [] });

  await store.deleteGroup(page, 'setup'); // archive the whole group
  expect((await store.listArchivedGroups(page)).groups.map((g) => g.id)).toContain('setup');

  await store.purgeGroup(page, 'setup');
  expect((await store.listArchivedGroups(page)).groups.map((g) => g.id)).not.toContain('setup');
  expect((await store.listGroups(page)).find((g) => g.id === 'setup')).toBeUndefined();

  // The entry is still tagged setup:h2 (no cascade into usage).
  expect((await store.queryEntriesByTag(page, { group: 'setup', value: 'h2' })).length).toBe(1);

  await app.close();
});

test('the Archived section can permanently delete a tag via its trash button', async () => {
  const { app, page } = await launchApp(tempDataDir());

  await page.getByTestId('ribbon-settings').click();
  await page.getByTestId('settings-group-name').fill('Setup');
  await page.getByTestId('settings-add-group').click();
  await page.getByTestId('settings-add-value-setup').fill('Trend');
  await page.getByTestId('settings-add-value-setup').press('Enter');
  await expect(page.getByTestId('settings-value-setup-trend')).toBeVisible();

  // Archive it (unused → straight to Archived), then permanently delete it from there.
  await page.getByTestId('settings-del-value-setup-trend').click();
  await page.getByTestId('settings-archived-toggle').click();
  await expect(page.getByTestId('settings-archived-value-setup-trend')).toBeVisible();
  await page.getByTestId('settings-purge-value-setup-trend').click();

  // Gone from Archived and from the registry entirely.
  await expect(page.getByTestId('settings-archived-value-setup-trend')).toHaveCount(0);
  expect((await store.listArchivedGroups(page)).values.map((v) => `${v.groupId}:${v.value}`)).not.toContain('setup:trend');

  await app.close();
});

// ---- Slice 11: cascading tag values (folder = organizational only, string = the appliable leaf) ----

test('a cascading value declares its kind at creation, nesting up to 3 levels deep', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Reversal' });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'bear-leg', label: 'Bear Leg', parentValue: 'rev' });
  await store.defineValue(page, {
    kind: 'string',
    groupId: 'setup',
    value: 'bear-leg-2',
    label: 'Bear Leg 2',
    parentValue: 'bear-leg',
  });

  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  expect(group?.values).toHaveLength(1); // one root: rev
  const rev = group!.values[0];
  expect(rev.kind).toBe('folder');
  expect(rev.children).toHaveLength(1);
  const bearLeg = rev.children[0];
  expect(bearLeg.kind).toBe('folder');
  expect(bearLeg.children).toHaveLength(1);
  expect(bearLeg.children[0]).toMatchObject({ value: 'bear-leg-2', kind: 'string' });
  expect(bearLeg.children[0].children).toEqual([]);

  await app.close();
});

test("a folder's count is the deduped union of its string descendants, not a naive sum", async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Reversal' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bull-leg', label: 'Bull Leg', parentValue: 'rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bear-leg', label: 'Bear Leg', parentValue: 'rev' });

  // One entry carries BOTH leaf strings (on two different annotations) -> the folder's count must be
  // 1 (the deduped union), never a naive 2 (each child's own count summed).
  await store.createEntry(page, {
    canvasJson: '{}',
    entryTags: [],
    annotations: [
      { id: 'a1', bounds: { x: 0, y: 0, width: 10, height: 10 }, tags: [{ group: 'setup', value: 'bull-leg' }] },
      { id: 'a2', bounds: { x: 0, y: 0, width: 10, height: 10 }, tags: [{ group: 'setup', value: 'bear-leg' }] },
    ],
  });

  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  const rev = group!.values[0];
  expect(rev.count).toBe(1);
  expect(rev.children.map((c) => c.count)).toEqual([1, 1]);

  // Querying the folder resolves to the union of its descendants, returning the same single entry.
  expect((await store.queryEntriesByTag(page, { group: 'setup', value: 'rev' })).length).toBe(1);

  await app.close();
});

test("a value's kind never changes via relabel, even if a different kind is passed back", async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Reversal' });

  // Relabeling passes back a DIFFERENT kind — the upsert must ignore it; kind is fixed at creation.
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'rev', label: 'Reversal!' });

  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  const rev = group!.values.find((v) => v.value === 'rev');
  expect(rev?.kind).toBe('folder');
  expect(rev?.label).toBe('Reversal!');

  await app.close();
});

test('a folder cannot be created at the deepest cascade level (it could never gain children)', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'bear-leg', label: 'Bear Leg', parentValue: 'rev' });

  // bear-leg is already at depth 2 (a folder's cap) -> a folder child here would sit at depth 3.
  await expect(
    store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'too-deep', label: 'Too Deep', parentValue: 'bear-leg' }),
  ).rejects.toThrow();

  // A string at depth 3 is fine — only folders are capped one level shallower.
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'ok-leaf', label: 'OK', parentValue: 'bear-leg' });
  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  expect(group!.values[0].children[0].children.map((c) => c.value)).toEqual(['ok-leaf']);

  await app.close();
});

test('reparenting validates the target: not a string, not itself, not archived, not its own descendant', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'trend', label: 'Trend' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'other', label: 'Other' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bull-leg', label: 'Bull Leg', parentValue: 'rev' });

  await expect(store.reparentValue(page, 'setup', 'trend', 'trend')).rejects.toThrow(); // itself
  await expect(store.reparentValue(page, 'setup', 'other', 'trend')).rejects.toThrow(); // target is a string
  await expect(store.reparentValue(page, 'setup', 'rev', 'bull-leg')).rejects.toThrow(); // target is its own descendant

  await store.deleteValue(page, 'setup', 'rev'); // archive the folder
  await expect(store.reparentValue(page, 'setup', 'other', 'rev')).rejects.toThrow(); // target is archived

  await app.close();
});

test("reparenting rejects a move that would push a node in the moved subtree past its kind's depth cap", async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'a', label: 'A' });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'b', label: 'B', parentValue: 'a' }); // depth 2
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'c', label: 'C' }); // separate root, depth 1
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'leaf', label: 'Leaf', parentValue: 'c' }); // height 1

  // Moving 'c' under 'b' (already at depth 2) would push 'leaf' to depth 4 — rejected even though
  // 'c' has only one string child (not just a raw scalar "subtree height" check).
  await expect(store.reparentValue(page, 'setup', 'c', 'b')).rejects.toThrow();

  // A valid move (to top level, then under 'a') succeeds and is reflected in the tree.
  await store.reparentValue(page, 'setup', 'c', 'a');
  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  expect(group!.values[0].children.map((v) => v.value).sort()).toEqual(['b', 'c']);

  await app.close();
});

test('archiving every child of a folder leaves it empty, never reverting its kind', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bull-leg', label: 'Bull Leg', parentValue: 'rev' });

  await store.deleteValue(page, 'setup', 'bull-leg'); // archive the only child

  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  const rev = group!.values.find((v) => v.value === 'rev');
  expect(rev?.kind).toBe('folder'); // never reverts to string
  expect(rev?.children).toEqual([]); // empty, not a leaf
  expect(rev?.count).toBe(0);

  await app.close();
});

test('deleting a folder confirms based on whether it has children, not its aggregate usage count', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bull-leg', label: 'Bull Leg', parentValue: 'rev' });
  // bull-leg is never tagged anywhere -> the folder's aggregate count is 0, but it HAS a child.
  await reload(page);

  await page.getByTestId('ribbon-settings').click();
  await expect(page.getByTestId('settings-value-setup-rev').locator('.svalue__count')).toHaveText('0');

  // The count alone would skip confirmation — but a folder confirms on having children instead.
  await page.getByTestId('settings-del-value-setup-rev').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await expect(page.getByTestId('confirm-dialog')).toContainText('sub-value');
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('settings-value-setup-rev')).toBeVisible();

  // Confirming archives the folder; its child promotes to the top level in the active tree.
  await page.getByTestId('settings-del-value-setup-rev').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('settings-value-setup-rev')).toHaveCount(0);
  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  expect(group!.values.map((v) => v.value)).toEqual(['bull-leg']);

  await app.close();
});

test('deleting a group confirms using a deduped usage count, not a naive per-value sum', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bull-leg', label: 'Bull Leg', parentValue: 'rev' });

  // One entry tags bull-leg -> rev's own aggregate count is ALSO 1 (same entry). A naive sum of every
  // value's own count would read 2 (rev:1 + bull-leg:1); the true distinct usage is 1 review.
  await store.createEntry(page, { canvasJson: '{}', entryTags: [{ group: 'setup', value: 'bull-leg' }], annotations: [] });
  await reload(page);

  await page.getByTestId('ribbon-settings').click();
  await page.getByTestId('settings-del-group-setup').click();
  await expect(page.getByTestId('confirm-dialog')).toContainText('1 review');

  await app.close();
});

test('creating a value whose slug already exists elsewhere in the group shows an inline error, not a silent move', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'trend', label: 'Trend' });
  await reload(page);

  await page.getByTestId('ribbon-settings').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();

  // "+ sub-value" under Rev, typing a name that slugifies to 'trend' (already used at the top level).
  await page.getByTestId('settings-add-value-setup-rev').fill('Trend');
  await page.getByTestId('settings-add-value-btn-setup-rev').click();

  await expect(page.getByTestId('settings-group-setup')).toContainText('already exists');
  const group = (await store.listGroups(page)).find((g) => g.id === 'setup');
  expect(group!.values.find((v) => v.value === 'rev')?.children).toEqual([]);

  await app.close();
});

test('the ribbon quick-pick expands a folder value without toggling it, and toggles a leaf inside', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bull-leg', label: 'Bull Leg', parentValue: 'rev' });
  await reload(page);

  await page.getByTestId('ribbon-new').click();
  const box = await canvasBox(page);
  await page.getByTestId('tool-rect').click();
  await drag(page, box, 40, 40, 240, 160);
  await page.getByTestId('tab-annotation').click();

  // The folder chip only expands a flyout; it never itself becomes an on/applied chip.
  await page.getByTestId('qtag-setup-rev').click();
  await expect(page.getByTestId('qtag-setup-bull-leg')).toBeVisible();
  await expect(page.getByTestId('qtag-setup-rev')).not.toHaveClass(/is-on/);

  // Clicking the leaf inside the flyout applies the tag to the selected annotation.
  await page.getByTestId('qtag-setup-bull-leg').click();
  await expect.poll(async () => (await store.queryByTag(page, { group: 'setup', value: 'bull-leg' })).length).toBe(1);

  // Querying the folder also finds it (aggregate resolution), confirming the folder/string link.
  expect((await store.queryEntriesByTag(page, { group: 'setup', value: 'rev' })).length).toBe(1);

  await app.close();
});

test("the browse rail nests a folder's aggregate gallery above its children's own buckets", async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bull-leg', label: 'Bull Leg', parentValue: 'rev' });
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'bear-leg', label: 'Bear Leg', parentValue: 'rev' });
  await store.createEntry(page, { canvasJson: '{}', entryTags: [{ group: 'setup', value: 'bull-leg' }], annotations: [] });
  await store.createEntry(page, { canvasJson: '{}', entryTags: [{ group: 'setup', value: 'bear-leg' }], annotations: [] });
  await reload(page);

  await page.getByTestId('pivot-selector').click();
  await page.getByTestId('pivot-group-setup').click();

  // The Rev bucket aggregates both (2) and nests both leaf buckets (1 each) inside it.
  await expect(page.getByTestId('bucket-head-rev')).toContainText('2');
  const nestedBull = page.locator('[data-testid="bucket-rev"] [data-testid="bucket-head-bull-leg"]');
  const nestedBear = page.locator('[data-testid="bucket-rev"] [data-testid="bucket-head-bear-leg"]');
  await expect(nestedBull).toContainText('1');
  await expect(nestedBear).toContainText('1');

  await app.close();
});

test('a folder value can never be written into entry_tags or annotation_tags, even via a direct write', async () => {
  const { app, page } = await launchApp(tempDataDir());
  await store.defineGroup(page, { id: 'setup', label: 'Setup', pinned: true });
  await store.defineValue(page, { kind: 'folder', groupId: 'setup', value: 'rev', label: 'Rev' });

  // Entry-level: neither create nor a later setEntryTags may write the folder id.
  await expect(
    store.createEntry(page, { canvasJson: '{}', entryTags: [{ group: 'setup', value: 'rev' }], annotations: [] }),
  ).rejects.toThrow();
  const entry = await store.createEntry(page, { canvasJson: '{}', entryTags: [], annotations: [] });
  await expect(store.setEntryTags(page, entry.id, [{ group: 'setup', value: 'rev' }])).rejects.toThrow();

  // Annotation-level: the projection rejects it too.
  await expect(
    store.createEntry(page, {
      canvasJson: '{}',
      entryTags: [],
      annotations: [
        { id: 'a1', bounds: { x: 0, y: 0, width: 10, height: 10 }, tags: [{ group: 'setup', value: 'rev' }] },
      ],
    }),
  ).rejects.toThrow();

  // A registered string is unaffected, and an undeclared value still passes through untouched
  // (registry declaration stays independent of usage).
  await store.defineValue(page, { kind: 'string', groupId: 'setup', value: 'trend', label: 'Trend' });
  await expect(store.setEntryTags(page, entry.id, [{ group: 'setup', value: 'trend' }])).resolves.toBeTruthy();
  await expect(store.setEntryTags(page, entry.id, [{ group: 'setup', value: 'never-declared' }])).resolves.toBeTruthy();

  await app.close();
});



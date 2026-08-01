import type { Db } from '../db';
import type { ArchivedVocab, TagGroup, TagGroupView, TagValue, TagValueKind, TagValueView } from '../../shared/domain';
import { countEntriesForGroup, countEntriesForTag } from './tagQuery';
import { MAX_TAG_VALUE_DEPTH, buildTagValueTree, depthOf, isDescendant, maxDepthForKind } from '../../shared/tagValueTree';

// The vocabulary registry (Tag & query-engine boundary). Groups and values are declared here
// independently of usage, so the pivot browse dropdown, the Review/Annotation quick-pick, and
// Settings all read one source of truth. `date` is never stored here — it stays structural.
// Registry writes never touch entry_tags / annotation_tags (the actual usage); reconciling a
// rename/merge with existing usage is the vocabulary-evolution slice, not this one.
//
// Slice 11 cascading values: a value may optionally cascade under another value in the SAME group
// (`parent_value`), at most MAX_TAG_VALUE_DEPTH levels. Every value's `kind` ('string' | 'folder') is
// fixed at creation and never changes — the same rule as `ResultDimension.type` — so `defineValue`'s
// upsert never writes `kind` / `parent_value` on conflict; moving a value to a new parent is only
// ever done through `reparentValue`.

interface GroupRow {
  id: string;
  label: string;
  pinned: number;
}

interface ValueRow {
  value: string;
  label: string | null;
  kind: TagValueKind;
  parent_value: string | null;
  archived: number;
}

/**
 * Guard for the one place every tag write ultimately goes through (`entryStore.insertEntryTags`,
 * `annotationIndex.projectEntryAnnotations`): a value registered as a folder can never be tagged
 * directly, even with zero children — `entry_tags` / `annotation_tags` must never contain a folder
 * id, or every read path's resolution (which only ever expands a folder to its string descendants,
 * never matches the folder's own id literally) would silently treat it as invisible. A value that
 * isn't registered at all is left untouched (registry declaration stays independent of usage, as
 * everywhere else in this module) — this only rejects a value positively confirmed to be a folder.
 */
export function assertTaggableValue(db: Db, group: string, value: string): void {
  const row = db.prepare('SELECT kind FROM tag_values WHERE group_id = ? AND value = ?').get(group, value) as
    | { kind: TagValueKind }
    | undefined;
  if (row?.kind === 'folder') {
    throw new Error(`"${value}" is a folder in "${group}" and cannot be tagged directly`);
  }
}


/** Declare (or relabel / re-pin) a group. `id` is the stable kebab key; new groups append to the end. */
export function defineGroup(db: Db, group: TagGroup): void {
  db.prepare(
    'INSERT INTO tag_groups (id, label, pinned, sort) ' +
      'VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort), -1) + 1 FROM tag_groups)) ' +
      'ON CONFLICT(id) DO UPDATE SET label = excluded.label, pinned = excluded.pinned, archived = 0',
  ).run(group.id, group.label, group.pinned ? 1 : 0);
}

/** Soft-delete a group: archive it (hidden from quick-pick / pivot / active Settings). Usage is kept; restorable. */
export function deleteGroup(db: Db, id: string): void {
  db.prepare('UPDATE tag_groups SET archived = 1 WHERE id = ?').run(id);
}

/** Restore an archived group. */
export function restoreGroup(db: Db, id: string): void {
  db.prepare('UPDATE tag_groups SET archived = 0 WHERE id = ?').run(id);
}

/**
 * Permanently remove an archived group (the "empty from recycle bin" action). Registry-only: the group
 * declaration and its value declarations go (FK cascade within the registry), but existing tag usage in
 * `entry_tags` / `annotation_tags` is never touched (no cascade). Only applies to already-archived groups.
 */
export function purgeGroup(db: Db, id: string): void {
  db.prepare('DELETE FROM tag_groups WHERE id = ? AND archived = 1').run(id);
}

function fetchGroupValueRows(db: Db, groupId: string): ValueRow[] {
  return db
    .prepare('SELECT value, label, kind, parent_value, archived FROM tag_values WHERE group_id = ?')
    .all(groupId) as ValueRow[];
}

function toActiveViews(rows: ValueRow[]): TagValueView[] {
  return rows
    .filter((row) => row.archived === 0)
    .map((row) => ({
      value: row.value,
      label: row.label ?? undefined,
      kind: row.kind,
      parentValue: row.parent_value ?? undefined,
      count: 0,
    }));
}

/** Validates a brand-new value's requested initial parent before its first INSERT. A no-op for
 *  top-level values (`parentValue === undefined`) and for relabels of an already-existing value
 *  (the caller, `defineValue`, only invokes this before the row exists). */
function assertValidNewParent(
  db: Db,
  groupId: string,
  value: string,
  kind: TagValueKind,
  parentValue: string | undefined,
): void {
  if (parentValue === undefined) return;
  if (parentValue === value) throw new Error('a value cannot be its own parent');
  const rows = fetchGroupValueRows(db, groupId);
  const target = rows.find((row) => row.value === parentValue);
  if (!target) throw new Error(`"${parentValue}" does not exist in this group`);
  if (target.archived) throw new Error(`"${parentValue}" is archived and cannot receive new values`);
  if (target.kind !== 'folder') throw new Error(`"${parentValue}" is a string value and cannot receive children`);
  const newDepth = depthOf(toActiveViews(rows), parentValue) + 1;
  if (newDepth > MAX_TAG_VALUE_DEPTH) throw new Error('maximum cascade depth (3 levels) exceeded');
  if (newDepth > maxDepthForKind(kind)) {
    throw new Error(`a folder cannot be created at depth ${newDepth} (folders are capped at depth ${maxDepthForKind('folder')})`);
  }
}

/**
 * Declare (or relabel) a value within a group; new values append to the end of that group. `kind`
 * and `parentValue` are only honored for a brand-new value — an existing value's upsert never
 * touches them (relabel callers pass back the value's own current `kind` / no-op `parentValue`,
 * kept for interface consistency only, same convention as `TagGroup.pinned` today). Reparenting an
 * existing value is only ever done through `reparentValue`.
 */
export function defineValue(db: Db, value: TagValue): void {
  const existing = db
    .prepare('SELECT 1 FROM tag_values WHERE group_id = ? AND value = ?')
    .get(value.groupId, value.value);
  if (!existing) assertValidNewParent(db, value.groupId, value.value, value.kind, value.parentValue);
  db.prepare(
    'INSERT INTO tag_values (group_id, value, label, kind, parent_value, sort) ' +
      'VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort), -1) + 1 FROM tag_values WHERE group_id = ?)) ' +
      'ON CONFLICT(group_id, value) DO UPDATE SET label = excluded.label, archived = 0',
  ).run(value.groupId, value.value, value.label ?? null, value.kind, value.parentValue ?? null, value.groupId);
}

/** Re-validate every node in `rootValue`'s own current subtree against the depth it would land at
 *  if the subtree's root moved to `rootNewDepth` — a folder descendant must not land at the deepest
 *  level, even when the raw depth budget alone would allow it for a plain leaf. */
function assertSubtreeKindDepths(active: TagValueView[], rootValue: string, rootNewDepth: number): void {
  const childrenOf = new Map<string, TagValueView[]>();
  for (const v of active) {
    if (!v.parentValue) continue;
    const bucket = childrenOf.get(v.parentValue);
    if (bucket) bucket.push(v);
    else childrenOf.set(v.parentValue, [v]);
  }
  const root = active.find((v) => v.value === rootValue);
  if (!root) return;
  const walk = (id: string, kind: TagValueKind, depth: number): void => {
    if (depth > maxDepthForKind(kind)) {
      throw new Error(
        kind === 'folder'
          ? `moving this value would push "${id}" (a folder) to depth ${depth}, past the folder depth cap`
          : `moving this value would push "${id}" to depth ${depth}, past the maximum cascade depth`,
      );
    }
    for (const child of childrenOf.get(id) ?? []) walk(child.value, child.kind, depth + 1);
  };
  walk(root.value, root.kind, rootNewDepth);
}

/**
 * Move an existing value under a new parent (or to top-level when `newParentValue` is null). Only
 * this function may change a value's `parent_value` — `defineValue`'s upsert never does. Validates:
 * the target exists, is not archived, is a folder, is not the value itself, and is not one of the
 * value's own descendants (would create a cycle); then re-checks every node in the moved subtree
 * against its own kind's depth cap at the new position (not just a single scalar height number,
 * since a childless folder's height looks like 0 but the folder itself still can't go to depth 3).
 */
export function reparentValue(db: Db, groupId: string, value: string, newParentValue: string | null): void {
  const rows = fetchGroupValueRows(db, groupId);
  const self = rows.find((row) => row.value === value);
  if (!self) throw new Error(`"${value}" does not exist in this group`);
  const active = toActiveViews(rows);

  if (newParentValue !== null) {
    if (newParentValue === value) throw new Error('a value cannot be its own parent');
    const target = rows.find((row) => row.value === newParentValue);
    if (!target) throw new Error(`"${newParentValue}" does not exist in this group`);
    if (target.archived) throw new Error(`"${newParentValue}" is archived and cannot receive new values`);
    if (target.kind !== 'folder') throw new Error(`"${newParentValue}" is a string value and cannot receive children`);
    if (isDescendant(active, newParentValue, value)) {
      throw new Error('cannot move a value under its own descendant');
    }
  }

  const newDepth = newParentValue === null ? 1 : depthOf(active, newParentValue) + 1;
  assertSubtreeKindDepths(active, value, newDepth);

  db.prepare('UPDATE tag_values SET parent_value = ? WHERE group_id = ? AND value = ?').run(
    newParentValue,
    groupId,
    value,
  );
}

/** Soft-delete a value: archive it (kept + restorable). Does not touch existing tag usage. A
 *  folder's `kind` never changes even when every child ends up archived/purged — it stays a
 *  permanently-empty folder, never "reverting" to string. */
export function deleteValue(db: Db, groupId: string, value: string): void {
  db.prepare('UPDATE tag_values SET archived = 1 WHERE group_id = ? AND value = ?').run(groupId, value);
}

/** Restore an archived value. */
export function restoreValue(db: Db, groupId: string, value: string): void {
  db.prepare('UPDATE tag_values SET archived = 0 WHERE group_id = ? AND value = ?').run(groupId, value);
}

/**
 * Permanently remove an archived value ("empty from recycle bin"). Registry-only; existing tag usage in
 * `entry_tags` / `annotation_tags` is never touched. Only applies to already-archived values.
 */
export function purgeValue(db: Db, groupId: string, value: string): void {
  db.prepare('DELETE FROM tag_values WHERE group_id = ? AND value = ? AND archived = 1').run(groupId, value);
}

/** Pin / unpin a group for the ribbon quick-pick. */
export function setGroupPinned(db: Db, id: string, pinned: boolean): void {
  db.prepare('UPDATE tag_groups SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
}

/** Persist a new group order (the full id list, top-to-bottom) from a Settings drag. */
export function reorderGroups(db: Db, ids: string[]): void {
  const update = db.prepare('UPDATE tag_groups SET sort = ? WHERE id = ?');
  const write = db.transaction(() => {
    ids.forEach((id, index) => update.run(index, id));
  });
  write();
}

/** Persist a new value order within a group (a sibling list, top-to-bottom) from a Settings drag.
 *  `values` is one parent's children (or the top-level list) — only those rows' `sort` changes, so
 *  reordering one branch never touches another branch's own relative order. */
export function reorderValues(db: Db, groupId: string, values: string[]): void {
  const update = db.prepare('UPDATE tag_values SET sort = ? WHERE group_id = ? AND value = ?');
  const write = db.transaction(() => {
    values.forEach((value, index) => update.run(index, groupId, value));
  });
  write();
}

/** All declared groups with their values (nested into a tree) and per-value / per-group distinct-entry
 *  counts, in user-set order (active only). A leaf's count is exact; a folder's is the deduped union
 *  of every string descendant in its subtree (`countEntriesForTag` resolves this internally). */
export function listGroups(db: Db): TagGroupView[] {
  const groups = db
    .prepare('SELECT id, label, pinned FROM tag_groups WHERE archived = 0 ORDER BY sort, rowid')
    .all() as GroupRow[];
  const valuesStmt = db.prepare(
    'SELECT value, label, kind, parent_value, archived FROM tag_values WHERE group_id = ? AND archived = 0 ORDER BY sort, rowid',
  );
  return groups.map((group) => {
    const flat: TagValueView[] = (valuesStmt.all(group.id) as ValueRow[]).map((row) => ({
      value: row.value,
      label: row.label ?? undefined,
      kind: row.kind,
      parentValue: row.parent_value ?? undefined,
      count: countEntriesForTag(db, group.id, row.value),
    }));
    return {
      id: group.id,
      label: group.label,
      pinned: group.pinned !== 0,
      entryCount: countEntriesForGroup(db, group.id),
      values: buildTagValueTree(flat),
    };
  });
}

/** Archived groups + archived values (of still-active groups) — the Settings “Archived” section. */
export function listArchivedGroups(db: Db): ArchivedVocab {
  const groups = db
    .prepare('SELECT id, label FROM tag_groups WHERE archived = 1 ORDER BY sort, rowid')
    .all() as Array<{ id: string; label: string }>;
  const values = db
    .prepare(
      'SELECT tv.group_id AS groupId, tg.label AS groupLabel, tv.value AS value, tv.label AS label ' +
        'FROM tag_values tv JOIN tag_groups tg ON tg.id = tv.group_id ' +
        'WHERE tv.archived = 1 AND tg.archived = 0 ORDER BY tv.sort, tv.rowid',
    )
    .all() as Array<{ groupId: string; groupLabel: string; value: string; label: string | null }>;
  return {
    groups,
    values: values.map((v) => ({
      groupId: v.groupId,
      groupLabel: v.groupLabel,
      value: v.value,
      label: v.label ?? undefined,
    })),
  };
}


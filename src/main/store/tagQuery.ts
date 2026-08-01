import type { Db } from '../db';
import type { TagValueKind, TagValueView } from '../../shared/domain';
import { resolveValueIds } from '../../shared/tagValueTree';

// Browse reads: an Entry belongs to a `group:value` bucket if it carries the tag at the ENTRY level
// OR on any of its ANNOTATIONS (union). Both reads hit only the denormalized index tables
// (entry_tags / annotation_tags) — never the canvas JSON. `UNION` deduplicates entry ids.
//
// Slice 11: `entry_tags` / `annotation_tags` only ever hold `kind === 'string'` value ids (a folder
// can never be tagged directly). Every read here first resolves the requested value(s) into the set
// of matchable string-value ids — a string resolves to itself, a folder to every string descendant
// anywhere in its subtree (empty if it currently has none) — so callers never special-case `kind`.

interface RegistryValueRow {
  value: string;
  parent_value: string | null;
  kind: TagValueKind;
}

/** One value (string or folder) -> the set of string-value ids it matches. A value absent from the
 *  active registry (archived / purged / never declared) is treated as a literal string match, same
 *  as today's behavior when the registry doesn't know a value. */
export function resolveTagPredicateValues(db: Db, group: string, values: string[]): string[] {
  const rows = db
    .prepare('SELECT value, parent_value, kind FROM tag_values WHERE group_id = ? AND archived = 0')
    .all(group) as RegistryValueRow[];
  const views: TagValueView[] = rows.map((row) => ({
    value: row.value,
    kind: row.kind,
    parentValue: row.parent_value ?? undefined,
    count: 0,
  }));
  const known = new Set(views.map((v) => v.value));
  const resolved = new Set<string>();
  for (const value of values) {
    if (!known.has(value)) {
      resolved.add(value);
      continue;
    }
    for (const id of resolveValueIds(views, value)) resolved.add(id);
  }
  return [...resolved];
}

function resolveMatchableValues(db: Db, group: string, value: string): string[] {
  return resolveTagPredicateValues(db, group, [value]);
}

/** Distinct entry ids carrying `group:value` (or, for a folder, any of its string descendants) at
 *  entry level or on any annotation. */
export function entryIdsForTag(db: Db, group: string, value: string): string[] {
  const values = resolveMatchableValues(db, group, value);
  if (values.length === 0) return [];
  const placeholders = values.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT entry_id FROM entry_tags WHERE "group" = ? AND value IN (${placeholders}) ` +
        `UNION SELECT entry_id FROM annotation_tags WHERE "group" = ? AND value IN (${placeholders})`,
    )
    .all(group, ...values, group, ...values) as Array<{ entry_id: string }>;
  return rows.map((row) => row.entry_id);
}

/** Count of distinct entries carrying `group:value` (entry-level ∪ annotation-level). For a folder
 *  this is the deduped union across every string descendant in its subtree — never a naive sum. */
export function countEntriesForTag(db: Db, group: string, value: string): number {
  const values = resolveMatchableValues(db, group, value);
  if (values.length === 0) return 0;
  const placeholders = values.map(() => '?').join(',');
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n FROM (' +
        `SELECT entry_id FROM entry_tags WHERE "group" = ? AND value IN (${placeholders}) ` +
        `UNION SELECT entry_id FROM annotation_tags WHERE "group" = ? AND value IN (${placeholders}))`,
    )
    .get(group, ...values, group, ...values) as { n: number };
  return row.n;
}

/** Distinct-entry count across every value in a group (any kind/depth), entry-level ∪
 *  annotation-level — the group-level delete confirmation. `entry_tags` / `annotation_tags` only
 *  ever hold string-value ids, so this is a plain group-scoped query; no per-value resolution
 *  needed, and (unlike summing each value's own `count`) it never double-counts a folder's
 *  aggregate against its own descendants' exact counts. */
export function countEntriesForGroup(db: Db, group: string): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n FROM (' +
        'SELECT entry_id FROM entry_tags WHERE "group" = ? ' +
        'UNION SELECT entry_id FROM annotation_tags WHERE "group" = ?)',
    )
    .get(group, group) as { n: number };
  return row.n;
}


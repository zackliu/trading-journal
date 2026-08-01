// Pure tree logic for cascading tag values (Slice 11). No Electron / SQLite dependency, so this is
// usable from both main (fed by a flat SQL SELECT of one group's rows) and the renderer (fed by an
// already-built tree). See the tagging-conventions skill for the folder/string model this encodes.
import type { TagValueKind, TagValueNode, TagValueView } from './domain';

/** Max nesting depth for a cascading tag value tree (root = 1). */
export const MAX_TAG_VALUE_DEPTH = 3;

/** The deepest depth a value of this kind may occupy. A folder is capped one level shallower than
 *  the overall tree limit — a folder at the deepest level could never gain children (the tree is
 *  already at its cap) and would be a permanent dead end: organizational, yet unappliable. */
export function maxDepthForKind(kind: TagValueKind): number {
  return kind === 'folder' ? MAX_TAG_VALUE_DEPTH - 1 : MAX_TAG_VALUE_DEPTH;
}

/**
 * Nest a flat, already-ordered value list into a tree (root values first; each node recursively
 * carries its own children in the same relative order). A value whose declared parent is missing
 * from the list (archived, purged, or simply not present in this slice) renders as top-level — the
 * graceful degradation that lets an archived/purged folder's children "promote" with zero writes.
 */
export function buildTagValueTree(values: TagValueView[]): TagValueNode[] {
  const byValue = new Map(values.map((v) => [v.value, v]));
  const childrenOf = new Map<string | undefined, TagValueView[]>();
  for (const v of values) {
    const key = v.parentValue && byValue.has(v.parentValue) ? v.parentValue : undefined;
    const bucket = childrenOf.get(key);
    if (bucket) bucket.push(v);
    else childrenOf.set(key, [v]);
  }
  const build = (parent: string | undefined, depth: number): TagValueNode[] =>
    (childrenOf.get(parent) ?? []).map((v) => ({ ...v, depth, children: build(v.value, depth + 1) }));
  return build(undefined, 1);
}

/** Tree -> flat, depth-first, keeping every node's own `kind` / `depth` (folders included) — the
 *  shared source for consumers that don't (yet) render the nested tree, e.g. ViewBuilder predicate
 *  pickers (which want folders too, as coarse scope filters) or Stats (which filters to strings only). */
export function flattenTagValueTree(nodes: TagValueNode[]): TagValueNode[] {
  const out: TagValueNode[] = [];
  const walk = (list: TagValueNode[]): void => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/** Breadcrumb label for a value, e.g. "Rev › Bear Leg 2" — only meaningful when a value is shown
 *  outside its tree context (an applied chip floated to the top level, a saved-view predicate chip). */
export function tagValuePath(values: TagValueView[], value: string, separator = ' › '): string {
  const byValue = new Map(values.map((v) => [v.value, v]));
  const chain: string[] = [];
  const seen = new Set<string>();
  let current = byValue.get(value);
  while (current && !seen.has(current.value)) {
    seen.add(current.value);
    chain.push(current.label ?? current.value);
    current = current.parentValue ? byValue.get(current.parentValue) : undefined;
  }
  return chain.reverse().join(separator);
}

/**
 * A node's matchable string-value ids, computed directly over an already-built tree node: a string
 * node resolves to itself; a folder resolves to every string descendant anywhere in its subtree
 * (empty if it currently has none). Renderer-side convenience over an already-loaded tree — NOT the
 * authoritative query/count source (that is `resolveValueIds` below, run against the DB in main).
 */
export function leafDescendants(node: TagValueNode): string[] {
  if (node.kind === 'string') return [node.value];
  const out: string[] = [];
  for (const child of node.children) out.push(...leafDescendants(child));
  return out;
}

/**
 * The same resolution as `leafDescendants`, but over a FLAT value list with parent pointers rather
 * than an already-nested tree — what main's query engine uses after fetching one group's rows once.
 * Returns [] if `value` isn't in the list at all.
 */
export function resolveValueIds(values: TagValueView[], value: string): string[] {
  const row = values.find((v) => v.value === value);
  if (!row) return [];
  if (row.kind === 'string') return [row.value];
  const childrenOf = new Map<string, TagValueView[]>();
  for (const v of values) {
    if (!v.parentValue) continue;
    const bucket = childrenOf.get(v.parentValue);
    if (bucket) bucket.push(v);
    else childrenOf.set(v.parentValue, [v]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const child of childrenOf.get(id) ?? []) {
      if (child.kind === 'string') out.push(child.value);
      else walk(child.value);
    }
  };
  walk(row.value);
  return out;
}

/** A value's 1-based depth (root = 1), walking up `parentValue` pointers. A dangling parent (missing
 *  from `values`) is treated as top-level from that point, matching `buildTagValueTree`. */
export function depthOf(values: TagValueView[], value: string): number {
  const byValue = new Map(values.map((v) => [v.value, v]));
  let depth = 1;
  let current = byValue.get(value);
  const seen = new Set<string>();
  while (current?.parentValue) {
    if (seen.has(current.value)) throw new Error(`tagValueTree: cycle detected at "${current.value}"`);
    seen.add(current.value);
    const parent = byValue.get(current.parentValue);
    if (!parent) break;
    depth += 1;
    current = parent;
  }
  return depth;
}

/** The height of a value's own subtree (0 if it currently has no children, regardless of kind). */
export function subtreeHeight(values: TagValueView[], value: string): number {
  const childrenOf = new Map<string, TagValueView[]>();
  for (const v of values) {
    if (!v.parentValue) continue;
    const bucket = childrenOf.get(v.parentValue);
    if (bucket) bucket.push(v);
    else childrenOf.set(v.parentValue, [v]);
  }
  const height = (id: string, seen: Set<string>): number => {
    if (seen.has(id)) throw new Error(`tagValueTree: cycle detected at "${id}"`);
    const children = childrenOf.get(id) ?? [];
    if (children.length === 0) return 0;
    const nextSeen = new Set(seen).add(id);
    return 1 + Math.max(...children.map((c) => height(c.value, nextSeen)));
  };
  return height(value, new Set());
}

/** Is `candidate` a descendant of `of` (walking up candidate's parent chain)? Used to reject
 *  reparenting a value under one of its own descendants (would create a cycle). */
export function isDescendant(values: TagValueView[], candidate: string, of: string): boolean {
  const byValue = new Map(values.map((v) => [v.value, v]));
  let current = byValue.get(candidate);
  const seen = new Set<string>();
  while (current?.parentValue) {
    if (seen.has(current.value)) return false;
    seen.add(current.value);
    if (current.parentValue === of) return true;
    current = byValue.get(current.parentValue);
  }
  return false;
}

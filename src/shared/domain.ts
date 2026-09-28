// Slice 1 domain contracts. Pure types only (no runtime), so both the Electron
// main process and the renderer can import them across the typed IPC boundary.
//
// Invariants encoded here:
// - A Tag is a grouped classification: `group:value` (kebab-case), stored as two fields.
// - An annotation's `result` is a typed, multi-dimensional measurement — NOT a tag,
//   never in the browse navigation. Each dimension's value is a string or a number;
//   its type is governed by a user-predefined ResultDimension.
// - An Entry is the durable artifact: image ref + opaque canvas JSON + entry tags +
//   the annotation projections. It is stored once and never duplicated for a view.

export interface ImageRef {
  hash: string;
}

/** Stable identity of the permanent bottom layer in every journal. */
export const BASE_CANVAS_LAYER_ID = 'base';

/** A journal-global paint layer. Rows are returned from bottom to top. */
export interface CanvasLayer {
  id: string;
  name: string;
  isBase: boolean;
}

/** Layer-management status. Usage spans every Entry page and the global stamp library. */
export interface CanvasLayerUsage extends CanvasLayer {
  entryCount: number;
  objectCount: number;
  stampCount: number;
}

/** Journal-wide impact shown before an irreversible layer merge. */
export interface CanvasLayerDeletionImpact {
  layer: CanvasLayer;
  mergeInto: CanvasLayer;
  entryCount: number;
  objectCount: number;
  stampCount: number;
}

/**
 * Where the app looks for the active journal data folder, and whether it is usable. `ready` means the
 * folder exists, is writable, and the database is open on it; the other states drive the setup gate.
 * `source` records how the path was resolved (env override / config pointer / nothing configured).
 */
export type WorkspaceStatus = 'ready' | 'unset' | 'missing' | 'unwritable';

export interface WorkspaceState {
  status: WorkspaceStatus;
  dataDir: string | null;
  source: 'env' | 'config' | 'none';
}

export interface Tag {
  group: string;
  value: string;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResultValueType = 'string' | 'number';

/** A user-predefined outcome dimension. Its `type` governs how values are stored. */
export interface ResultDimension {
  id: string;
  label: string;
  type: ResultValueType;
}

/** A preset value for a (string) result dimension — the value half plus an optional display label. */
export interface ResultDimensionValue {
  value: string;
  label?: string;
  /** How many distinct reviews have recorded this value (for the delete-confirm + Settings). */
  count: number;
}

/** A result dimension plus its declared preset values (empty for number dimensions) — the registry read. */
export interface ResultDimensionView {
  id: string;
  label: string;
  type: ResultValueType;
  /** How many distinct reviews have recorded any value for this dimension. */
  count: number;
  values: ResultDimensionValue[];
}

/** Archived (soft-deleted) classification vocabulary, shown in the Settings “Archived” section. */
export interface ArchivedGroup {
  id: string;
  label: string;
}
export interface ArchivedValue {
  groupId: string;
  groupLabel: string;
  value: string;
  label?: string;
}
export interface ArchivedVocab {
  groups: ArchivedGroup[];
  values: ArchivedValue[];
}

/** Archived (soft-deleted) result vocabulary, shown in the Result Settings “Archived” section. */
export interface ArchivedResultDimension {
  id: string;
  label: string;
}
export interface ArchivedResultValue {
  dimensionId: string;
  dimensionLabel: string;
  value: string;
}
export interface ArchivedResults {
  dimensions: ArchivedResultDimension[];
  values: ArchivedResultValue[];
}

/** An annotation's optional outcome: dimensionId -> typed value. Stats-only. */
export type Result = Record<string, string | number>;

export type InternalLinkTarget =
  | { kind: 'entry'; id: string }
  | { kind: 'annotation'; id: string };

export interface InternalLinkAddress {
  journalId: string;
  target: InternalLinkTarget;
}

export interface InternalLinkResolution {
  entryId: string;
  annotationId?: string;
}

export interface TextLinkSpan {
  start: number;
  end: number;
  target: InternalLinkTarget;
}

export interface TextEditOperation {
  from: number;
  to: number;
  insertedGraphemes: string[];
}

/** Where a piece of editable text lives on a page: the Entry's title, or one text-box annotation. */
export type TextSource = { kind: 'entry-title' } | { kind: 'annotation'; annotationId: string };

export interface TextLinkSourceProjection {
  source: TextSource;
  text: string;
  textLinks: TextLinkSpan[];
}

/**
 * Ctrl+F text search (Slice 12). A literal, case-insensitive match over every page title and text-box
 * annotation in the journal. Derived at query time from the stored canvas text — never persisted.
 */
export interface TextSearchSnippet {
  /** Context before the first match (whitespace collapsed to single spaces). */
  before: string;
  match: string;
  after: string;
  /** True when `before` / `after` were cut short, so the UI shows an ellipsis. */
  clippedStart: boolean;
  clippedEnd: boolean;
}

export interface TextSearchHit {
  source: TextSource;
  /** Snippet around the first occurrence in this text. */
  snippet: TextSearchSnippet;
  /** Occurrences of the query inside this one text (a text box is one result, however many times it matches). */
  matchCount: number;
}

export interface TextSearchEntryGroup {
  entryId: string;
  /** The Entry's structural `date` value (YYYY-MM-DD), when present. */
  date?: string;
  /** The page title (whitespace collapsed), shown as the group's heading even when it did not match. */
  title?: string;
  hits: TextSearchHit[];
}

export interface TextSearchResult {
  query: string;
  /** Pages newest-first (same order as the rail); within a page the title, then text boxes top→bottom, left→right. */
  entries: TextSearchEntryGroup[];
  /** Every matching text across the journal, including any beyond the returned cap. */
  totalHits: number;
  truncated: boolean;
  /** Pages whose stored canvas could not be read for text; they are reported, never silently skipped. */
  unreadableEntries: number;
}

export interface Annotation {
  id: string;
  bounds: Bounds;
  tags: Tag[];
  result?: Result;
}

export interface Entry {
  id: string;
  image?: ImageRef;
  canvasJson: string;
  entryTags: Tag[];
  annotations: Annotation[];
  createdAt: number;
  updatedAt: number;
}

export interface CreateEntryInput {
  image?: ImageRef;
  canvasJson: string;
  entryTags: Tag[];
  annotations: Annotation[];
}

/** A denormalized annotation row returned by index queries (never reads canvas JSON). */
export interface AnnotationHit {
  annotationId: string;
  entryId: string;
  bounds: Bounds;
  tags: Tag[];
  result?: Result;
}

export interface SavedView {
  id: string;
  name: string;
  queryJson: string;
  createdAt: number;
}

/** One classification predicate: the group must carry at least one of these values (OR within). */
export interface TagPredicate {
  group: string;
  values: string[];
}

/**
 * A typed result predicate (annotation dimension only). A string dimension matches by membership in
 * `in`; a number dimension matches the range `gte`..`lte` (either bound optional). `result` is never
 * a tag — this only lets a view filter on a measured outcome.
 */
export interface ResultPredicate {
  dimension: string;
  in?: string[];
  gte?: number;
  lte?: number;
}

/**
 * A two-dimension view query. `entry` predicates must EXIST at the Entry level; the `annotation` tag
 * predicates + `results` predicates must ALL co-occur on a SINGLE annotation. An Entry matches when
 * the entry dimension holds AND at least one annotation satisfies the whole annotation dimension.
 * Level is chosen here (per view), never declared on the group.
 */
export interface ViewQuery {
  entry: TagPredicate[];
  annotation: TagPredicate[];
  results: ResultPredicate[];
}

/** A matched Entry plus the annotation ids that satisfied the annotation dimension (drives highlight). */
export interface ViewMatch {
  entryId: string;
  annotationIds: string[];
}

export interface StatsDateRange {
  from: string;
  to: string;
}

export type StatsPopulation =
  | { kind: 'matching-annotations'; predicates: TagPredicate[] }
  | { kind: 'active-result-bearing' };

export interface StatsScope {
  entry: TagPredicate[];
  population: StatsPopulation;
  dateRange?: StatsDateRange;
}

export interface StatsThreshold {
  op: 'gte' | 'lte';
  value: number;
}

export interface StatsCompareBy {
  level: 'entry' | 'annotation';
  group: string;
}

export interface StatsQuery {
  scope: StatsScope;
  dimension: string;
  threshold?: StatsThreshold;
  compareBy?: StatsCompareBy;
}

export interface StatsSampleCounts {
  contributingEntryCount: number;
  populationCount: number;
  recordedCount: number;
  missingCount: number;
  coverage: number | null;
}

export interface NumberAggregate {
  kind: 'number';
  mean: number | null;
  median: number | null;
  threshold?: StatsThreshold & {
    matchCount: number;
    rate: number | null;
  };
}

export interface StringSegment {
  value: string;
  label?: string;
  archivedOrUnregistered: boolean;
  count: number;
  rate: number | null;
}

export interface StringAggregate {
  kind: 'string';
  segments: StringSegment[];
}

export type StatsAggregate = NumberAggregate | StringAggregate;

export interface StatsCohort extends StatsSampleCounts {
  value: string | null;
  label: string;
  archivedOrUnregistered: boolean;
  aggregate: StatsAggregate;
}

export interface StatsReport {
  measure: ResultDimension;
  scopeEntryCount: number;
  counts: StatsSampleCounts;
  overall: StatsAggregate;
  cohorts?: StatsCohort[];
  overlap?: {
    multiAssignedPopulationCount: number;
    unassignedPopulationCount: number;
  };
}

export type StatsExamplesSegment =
  | { kind: 'all' }
  | { kind: 'recorded' }
  | { kind: 'missing' }
  | { kind: 'string-value'; value: string }
  | { kind: 'threshold-match' }
  | { kind: 'threshold-miss' };

export interface StatsExamplesQuery {
  stats: StatsQuery;
  cohortValue?: string | null;
  segment: StatsExamplesSegment;
}

export interface StatsExamplesEntry {
  entryId: string;
  annotationIds: string[];
}

/**
 * A user-declared classification group in the vocabulary registry. Groups (and their
 * values) exist independently of whether any review uses them — this registry feeds the
 * pivot browse dropdown, the Review/Annotation quick-pick, and Settings. `date` is NOT a
 * registry group: it is structural, system-maintained, and never a tagging option.
 */
export interface TagGroup {
  id: string;
  label: string;
  /** Pinned groups render as quick-pick controls on the Review / Annotation ribbon tabs. */
  pinned: boolean;
}

/** A value's kind is fixed at creation and never changes — the same rule as `ResultDimension.type`.
 *  'folder': organizational only, can never be tagged directly, even with zero children.
 *  'string': an ordinary leaf, directly appliable, can never itself gain children. */
export type TagValueKind = 'string' | 'folder';

/** A user-declared value within a group (the `value` half of a `group:value` tag). May cascade
 *  under another value in the SAME group via `parentValue` (see shared/tagValueTree.ts). */
export interface TagValue {
  groupId: string;
  value: string;
  label?: string;
  kind: TagValueKind;
  /** Another value's `value` in the same group; the target must have kind === 'folder'.
   *  Undefined = top-level. Changing an EXISTING value's parent goes through `reparentValue`. */
  parentValue?: string;
}

/** A registry value plus its distinct-entry hit count (entry-level ∪ annotation-level). A string's
 *  count is exact; a folder's is the deduped union of every string value anywhere in its subtree. */
export interface TagValueView {
  value: string;
  label?: string;
  kind: TagValueKind;
  count: number;
  parentValue?: string;
}

/** Derived, not stored: a flat TagValueView nested into a tree, root-first (shared/tagValueTree.ts). */
export interface TagValueNode extends TagValueView {
  depth: number;
  children: TagValueNode[];
}

/** A group with its declared values and counts — the read shape for browse + Settings. */
export interface TagGroupView {
  id: string;
  label: string;
  pinned: boolean;
  /** Deduplicated distinct-entry count across every value in this group (any kind/depth) — for the
   *  group-level delete confirmation; never a naive sum of each value's own `count`. */
  entryCount: number;
  values: TagValueNode[];
}

/** A compact entry row for the Daily list (no canvas JSON, no annotations). */
export interface EntrySummary {
  id: string;
  /** Rendered snapshot of the page (JPEG data URL); reflects the latest saved edits. */
  thumbnail?: string;
  /** Cover screenshot hash, used only as a fallback before the page is first rendered. */
  imageHash?: string;
  createdAt: number;
  date?: string;
}

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { EntrySummary, Tag, TagGroupView } from '../../../shared/domain';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { Icon } from './icons';
import { useOverlay } from './overlays';
import { Thumbnails } from './Thumbnails';

/** One accordion bucket in the pivot browse: a group value (with `tag`) or a year-month (no `tag`).
 *  A cascading value's bucket nests its child values' buckets below its own gallery (`children`);
 *  its own `entries` are already the aggregate (deduped union of every string descendant) computed
 *  by the caller — this component only ever renders whatever it's given, agnostic to how. */
export interface Bucket {
  key: string;
  label: string;
  entries: EntrySummary[];
  tag?: Tag;
  children?: Bucket[];
}

/** One concrete thumbnail position in the current browse rail. */
export interface BrowseOccurrence {
  pivot: string;
  bucketKey: string;
  entryId: string;
  tag?: Tag;
}

interface Props {
  groups: TagGroupView[];
  /** Active pivot dimension: `'all'` (year-month) or a group id. */
  pivot: string;
  onPivot: (id: string) => void;
  buckets: Bucket[];
  totalCount: number;
  /** Date order of the reviews in every bucket: 'desc' = newest first, 'asc' = oldest first. */
  sortDir: 'desc' | 'asc';
  onToggleSort: () => void;
  /** The exact active thumbnail occurrence; null when the open review is outside the current rail. */
  selectedOccurrence: BrowseOccurrence | null;
  /** Activate a thumbnail occurrence. Click and wheel navigation share the same App path. */
  onOpen: (occurrence: BrowseOccurrence) => void;
  onContextMenu: (id: string, x: number, y: number) => void;
  /** Current pivot/filter/sort is waiting for its matching atomic rail snapshot. */
  loading: boolean;
  /** Current rail query failed; old results stay unavailable until an explicit retry succeeds. */
  error: string | null;
  onRetry: () => void;
  /** The active view filter as compact chips (empty = no filter); each is scoped entry vs annotation. */
  filterChips: Array<{ text: string; scope: 'entry' | 'annotation' }>;
  onClearFilter: () => void;
}

/** Every key in a bucket list, any depth — used so "Collapse/Expand all" affects nested buckets too. */
function allBucketKeys(list: Bucket[]): string[] {
  return list.flatMap((bucket) => [bucket.key, ...(bucket.children ? allBucketKeys(bucket.children) : [])]);
}

/** The root-to-target key path for a bucket, any depth — or null if `targetKey` isn't in the tree. */
function bucketAncestorChain(list: Bucket[], targetKey: string): string[] | null {
  for (const bucket of list) {
    if (bucket.key === targetKey) return [bucket.key];
    const nested = bucket.children ? bucketAncestorChain(bucket.children, targetKey) : null;
    if (nested) return [bucket.key, ...nested];
  }
  return null;
}

/** Imperative handle so the wheel-nav (which lives over the editor) can reveal a review the rail is
 *  currently hiding inside a collapsed bucket. */
export interface GroupBrowserHandle {
  /** Expand every ancestor bucket containing the wheel target (any nesting depth). No-op if already open. */
  revealBucket: (bucketKey: string) => void;
}

/**
 * The left-rail browse: pick ONE group dimension from the selector (or "All reviews"), then the
 * library is bucketed into a collapsible accordion — value buckets for a group, year-month buckets
 * for "All reviews". A review appears in every bucket it belongs to with zero copies. The same
 * gallery renders each bucket; opening from a value bucket flashes the carrying annotations.
 */
export const GroupBrowser = forwardRef<GroupBrowserHandle, Props>(function GroupBrowser(
  props,
  ref,
): JSX.Element {
  const { groups, pivot, buckets } = props;
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const pivotRef = useRef<HTMLDivElement>(null);

  // A fresh pivot starts fully expanded.
  useEffect(() => setCollapsed(new Set()), [pivot]);

  // The pivot dropdown is a popover: Escape or any press outside it puts it away, so it can never be
  // left hanging over the rail after the user's attention has moved on.
  useOverlay(() => setOpen(false), { active: open, blocking: false });
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!pivotRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  // Reveal a wheel target that sits in a collapsed bucket: expand every ancestor along its path (a
  // nested value's bucket may be hidden because an ancestor folder bucket is collapsed, not just itself).
  useImperativeHandle(
    ref,
    () => ({
      revealBucket: (bucketKey: string): void => {
        const chain = bucketAncestorChain(buckets, bucketKey);
        if (!chain) return;
        setCollapsed((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const key of chain) if (next.delete(key)) changed = true;
          return changed ? next : prev;
        });
      },
    }),
    [buckets],
  );

  // Keep the exact active occurrence in view after a wheel step or rail click (minimal scroll).
  useEffect(() => {
    if (!props.selectedOccurrence) return;
    railRef.current?.querySelector('.thumb.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [
    props.selectedOccurrence?.pivot,
    props.selectedOccurrence?.bucketKey,
    props.selectedOccurrence?.entryId,
  ]);

  const activeLabel = pivot === 'all' ? 'All reviews' : (groups.find((g) => g.id === pivot)?.label ?? 'All reviews');

  const toggle = (key: string): void =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const collapseAll = (): void => {
    setCollapsed(new Set(allBucketKeys(buckets)));
    setMenu(null);
  };
  const expandAll = (): void => {
    setCollapsed(new Set());
    setMenu(null);
  };

  const menuItems: MenuItem[] = [
    { label: 'Collapse all', icon: 'sendtoback', testId: 'browse-collapse-all', onClick: collapseAll },
    { label: 'Expand all', icon: 'front', testId: 'browse-expand-all', onClick: expandAll },
  ];

  return (
    <div className="browse" data-testid="group-browser">
      {props.filterChips.length > 0 ? (
        <div className="filterbar" data-testid="filter-bar">
          <div className="filterbar__chips">
            {props.filterChips.map((c) => (
              <span key={`${c.scope}-${c.text}`} className={`fchip fchip--${c.scope}`} title={`${c.scope} condition`}>
                {c.text}
              </span>
            ))}
          </div>
          <button
            type="button"
            className="filterbar__clear"
            data-testid="filter-clear"
            onClick={props.onClearFilter}
          >
            Clear
          </button>
        </div>
      ) : null}
      <div className="pivot" ref={pivotRef}>
        <button
          type="button"
          className="pivot__btn"
          data-testid="pivot-selector"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="pivot__label">{activeLabel}</span>
          {pivot === 'all' ? <span className="pivot__count">{props.totalCount}</span> : null}
          <span className="pivot__caret" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="pivot__sort"
          data-testid="sort-toggle"
          data-dir={props.sortDir}
          title={props.sortDir === 'desc' ? 'Newest first' : 'Oldest first'}
          aria-label={
            props.sortDir === 'desc'
              ? 'Reviews sorted newest first — click for oldest first'
              : 'Reviews sorted oldest first — click for newest first'
          }
          onClick={props.onToggleSort}
        >
          <Icon name={props.sortDir === 'desc' ? 'sortdesc' : 'sortasc'} />
        </button>
        {open ? (
          <div className="pivot__menu" data-testid="pivot-menu">
            <button
              type="button"
              className={`pivot__item${pivot === 'all' ? ' is-active' : ''}`}
              data-testid="pivot-all"
              onClick={() => {
                props.onPivot('all');
                setOpen(false);
              }}
            >
              All reviews
            </button>
            {groups.map((g) => (
              <button
                type="button"
                key={g.id}
                className={`pivot__item${pivot === g.id ? ' is-active' : ''}`}
                data-testid={`pivot-group-${g.id}`}
                onClick={() => {
                  props.onPivot(g.id);
                  setOpen(false);
                }}
              >
                {g.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="buckets" data-testid="buckets" ref={railRef}>
        {props.error ? (
          <div className="thumbs__empty" data-testid="buckets-error" role="alert">
            <p>Couldn’t update reviews.</p>
            <button type="button" className="filterbar__clear" onClick={props.onRetry}>
              Retry
            </button>
          </div>
        ) : props.loading ? (
          <p className="thumbs__empty" data-testid="buckets-loading">Updating…</p>
        ) : buckets.length === 0 ? (
          <p className="thumbs__empty">No reviews yet.</p>
        ) : (
          buckets.map((bucket) => (
            <BucketSection
              key={bucket.key}
              bucket={bucket}
              collapsed={collapsed}
              toggle={toggle}
              pivot={pivot}
              selectedOccurrence={props.selectedOccurrence}
              onOpen={props.onOpen}
              onContextMenu={props.onContextMenu}
              setMenu={setMenu}
            />
          ))
        )}
      </div>

      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} /> : null}
    </div>
  );
});

/** One bucket's header + gallery, plus (if it has children) their buckets nested below \u2014 recursive,
 *  so a root value bucket and every nested cascaded-value bucket share exactly one rendering path.
 *  Collapsing a bucket hides everything nested inside it for free (structural containment). */
function BucketSection({
  bucket,
  collapsed,
  toggle,
  pivot,
  selectedOccurrence,
  onOpen,
  onContextMenu,
  setMenu,
}: {
  bucket: Bucket;
  collapsed: Set<string>;
  toggle: (key: string) => void;
  pivot: string;
  selectedOccurrence: BrowseOccurrence | null;
  onOpen: (occurrence: BrowseOccurrence) => void;
  onContextMenu: (id: string, x: number, y: number) => void;
  setMenu: (pos: { x: number; y: number } | null) => void;
}): JSX.Element {
  const isCollapsed = collapsed.has(bucket.key);
  return (
    <section className="pbucket" key={bucket.key} data-testid={`bucket-${bucket.key}`}>
      <button
        type="button"
        className={`pbucket__head${isCollapsed ? ' is-collapsed' : ''}`}
        data-testid={`bucket-head-${bucket.key}`}
        onClick={() => toggle(bucket.key)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <span className="pbucket__chev" aria-hidden="true" />
        <span className="pbucket__label">{bucket.label}</span>
        <span className="pbucket__count">{bucket.entries.length}</span>
      </button>
      {isCollapsed ? null : (
        <div className="pbucket__body">
          <Thumbnails
            entries={bucket.entries}
            selectedId={
              selectedOccurrence?.pivot === pivot && selectedOccurrence.bucketKey === bucket.key
                ? selectedOccurrence.entryId
                : null
            }
            onOpen={(entryId) => onOpen({ pivot, bucketKey: bucket.key, entryId, tag: bucket.tag })}
            onContextMenu={onContextMenu}
          />
          {bucket.children && bucket.children.length > 0 ? (
            <div className="pbucket__children">
              {bucket.children.map((child) => (
                <BucketSection
                  key={child.key}
                  bucket={child}
                  collapsed={collapsed}
                  toggle={toggle}
                  pivot={pivot}
                  selectedOccurrence={selectedOccurrence}
                  onOpen={onOpen}
                  onContextMenu={onContextMenu}
                  setMenu={setMenu}
                />
              ))}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { EntrySummary, TextSearchHit, TextSearchResult } from '../../../shared/domain';
import { compileTextQuery } from '../../../shared/textSearch';
import { Icon } from './icons';

/** Where activating a result takes the user: a page, and (for a text box) the annotation to flash. */
export interface SearchTarget {
  entryId: string;
  annotationId?: string;
}

interface Props {
  query: string;
  onQueryChange: (query: string) => void;
  /** Bumped on every open / Ctrl+F: focus the field and select its text so typing replaces it. */
  focusSignal: number;
  /** True while the panel plays its exit (the owner unmounts it right after); it no longer takes input. */
  leaving: boolean;
  /** The found text box sits under the panel while its halo plays: turn see-through until it ends. */
  yielding: boolean;
  onClose: () => void;
  /** Changes whenever stored journal content may have changed, so an open search re-runs. */
  dataRevision: string;
  /** Rail summaries — the thumbnail + display date for each result page. */
  entries: EntrySummary[];
  /** The page currently open on the canvas. */
  openEntryId: string | null;
  onActivate: (target: SearchTarget) => void;
}

const QUERY_DEBOUNCE_MS = 110;

interface FlatHit {
  key: string;
  entryId: string;
  annotationId?: string;
}

function hitKey(entryId: string, hit: TextSearchHit): string {
  return hit.source.kind === 'annotation' ? `${entryId}::${hit.source.annotationId}` : `${entryId}::#title`;
}

function displayDate(summary: EntrySummary | undefined, fallback: string | undefined): string {
  if (summary?.date) return summary.date;
  if (summary) {
    return new Date(summary.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  return fallback ?? '';
}

/**
 * Ctrl+F: a right-side floating search over every page title and text box in the journal. It never
 * reflows the canvas, keeps the last query across close / reopen, and only navigates when the user
 * picks a result (click, Enter, ↑/↓) — typing alone never flips pages under them.
 */
export function SearchPanel(props: Props): JSX.Element {
  const { query, focusSignal, dataRevision, onActivate, onClose } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<TextSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const requestRef = useRef(0);
  const normalized = compileTextQuery(query).normalized;

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusSignal]);

  useEffect(() => {
    const requestId = ++requestRef.current;
    if (!normalized) {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(() => {
      void window.api.searchText(normalized).then(
        (next) => {
          if (requestRef.current !== requestId) return;
          setResult(next);
          setError(null);
          setLoading(false);
        },
        (err: unknown) => {
          if (requestRef.current !== requestId) return;
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        },
      );
    }, QUERY_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [normalized, dataRevision]);

  // A result only counts once it answers the query in the field; an older answer stays visible (no
  // flicker) while the new one is in flight, but it is never offered as the current one.
  const current = result && result.query === normalized ? result : null;
  const shown = normalized ? result : null;
  const flat = useMemo<FlatHit[]>(
    () =>
      (current?.entries ?? []).flatMap((group) =>
        group.hits.map((hit) => ({
          key: hitKey(group.entryId, hit),
          entryId: group.entryId,
          annotationId: hit.source.kind === 'annotation' ? hit.source.annotationId : undefined,
        })),
      ),
    [current],
  );
  const activeIndex = activeKey ? flat.findIndex((hit) => hit.key === activeKey) : -1;
  const summaries = useMemo(() => new Map(props.entries.map((entry) => [entry.id, entry])), [props.entries]);

  // The field is the panel's keyboard home: after a click, Enter / ↑ / ↓ keep stepping from the
  // result just opened, and typing refines the query.
  const activate = useCallback(
    (hit: FlatHit, refocus = false) => {
      setActiveKey(hit.key);
      if (refocus) inputRef.current?.focus({ preventScroll: true });
      onActivate({ entryId: hit.entryId, annotationId: hit.annotationId });
    },
    [onActivate],
  );

  const step = useCallback(
    (dir: 1 | -1) => {
      if (flat.length === 0) return;
      const next =
        activeIndex < 0 ? (dir > 0 ? 0 : flat.length - 1) : (activeIndex + dir + flat.length) % flat.length;
      activate(flat[next]);
    },
    [activate, activeIndex, flat],
  );

  useEffect(() => {
    if (!activeKey) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-hit-key="${CSS.escape(activeKey)}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [activeKey, current]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      step(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Enter' && event.target === inputRef.current) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  };

  const hitCount = shown?.totalHits ?? 0;
  const shownHitCount = shown?.entries.reduce((count, group) => count + group.hits.length, 0) ?? 0;
  const pageCount = shown?.entries.length ?? 0;
  const position = current && activeIndex >= 0 ? `${activeIndex + 1} / ${flat.length}` : current ? `${flat.length}` : '';

  return (
    <aside
      className={`search-panel${props.leaving ? ' is-leaving' : ''}${props.yielding ? ' is-yielding' : ''}`}
      role="search"
      aria-label="Search text in reviews"
      data-testid="search-panel"
      aria-hidden={props.leaving || undefined}
      onKeyDown={onKeyDown}
    >
      <div className="search-panel__head">
        <span className="search-panel__icon">
          <Icon name="search" />
        </span>
        <input
          ref={inputRef}
          className="search-panel__input"
          data-testid="search-input"
          type="text"
          spellCheck={false}
          placeholder="Search titles and text boxes"
          value={query}
          maxLength={200}
          onChange={(event) => props.onQueryChange(event.target.value)}
        />
        <span className="search-panel__position" data-testid="search-position">
          {position}
        </span>
        <button
          type="button"
          className="search-panel__btn"
          title="Previous result (Shift+Enter)"
          aria-label="Previous result"
          data-testid="search-prev"
          disabled={flat.length === 0}
          onClick={() => step(-1)}
        >
          <Icon name="chevronup" />
        </button>
        <button
          type="button"
          className="search-panel__btn"
          title="Next result (Enter)"
          aria-label="Next result"
          data-testid="search-next"
          disabled={flat.length === 0}
          onClick={() => step(1)}
        >
          <Icon name="chevrondown" />
        </button>
        <button
          type="button"
          className="search-panel__btn"
          title="Close (Esc)"
          aria-label="Close search"
          data-testid="search-close"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>

      {normalized ? (
        <div className={`search-panel__summary${loading ? ' is-loading' : ''}`} data-testid="search-summary">
          {error
            ? `Search failed: ${error}`
            : !shown
              ? 'Searching…'
              : hitCount === 0
                ? `No text matches “${shown.query}”`
                : `${hitCount} match${hitCount === 1 ? '' : 'es'} in ${pageCount} review${pageCount === 1 ? '' : 's'}${
                    shown.truncated ? ` · showing the first ${shownHitCount} — refine to narrow` : ''
                  }`}
          {!error && shown && shown.unreadableEntries > 0
            ? ` · ${shown.unreadableEntries} review${shown.unreadableEntries === 1 ? '' : 's'} could not be searched`
            : ''}
        </div>
      ) : (
        <div className="search-panel__hint" data-testid="search-hint">
          Finds text in every review’s title and text boxes.
          <span>Enter / ↓ next · Shift+Enter / ↑ previous · Esc close</span>
        </div>
      )}

      {shown && shown.entries.length > 0 ? (
        <div className={`search-panel__results${current ? '' : ' is-stale'}`} ref={listRef} data-testid="search-results">
          {shown.entries.map((group) => {
            const summary = summaries.get(group.entryId);
            const src = summary?.thumbnail ?? (summary?.imageHash ? `tj-image://${summary.imageHash}` : null);
            return (
              <section
                key={group.entryId}
                className={`search-group${group.entryId === props.openEntryId ? ' is-open' : ''}`}
                data-testid="search-group"
                data-entry-id={group.entryId}
              >
                <button
                  type="button"
                  className="search-group__head"
                  data-testid="search-group-head"
                  title="Open this review"
                  onClick={() => {
                    inputRef.current?.focus({ preventScroll: true });
                    onActivate({ entryId: group.entryId });
                  }}
                >
                  {src ? (
                    <img className="search-group__thumb" src={src} alt="" />
                  ) : (
                    <span className="search-group__thumb" aria-hidden="true" />
                  )}
                  <span className="search-group__meta">
                    <span className="search-group__date">{displayDate(summary, group.date)}</span>
                    <span className="search-group__title">{group.title ?? 'Untitled review'}</span>
                  </span>
                  <span className="search-group__count">{group.hits.length}</span>
                </button>
                {group.hits.map((hit) => {
                  const key = hitKey(group.entryId, hit);
                  const flatHit: FlatHit = {
                    key,
                    entryId: group.entryId,
                    annotationId: hit.source.kind === 'annotation' ? hit.source.annotationId : undefined,
                  };
                  return (
                    <button
                      type="button"
                      key={key}
                      className={`search-hit${key === activeKey ? ' is-active' : ''}`}
                      data-testid="search-hit"
                      data-hit-key={key}
                      data-source={hit.source.kind}
                      onClick={() => activate(flatHit, true)}
                    >
                      {hit.source.kind === 'entry-title' ? <span className="search-hit__kind">Title</span> : null}
                      <span className="search-hit__text">
                        {hit.snippet.clippedStart ? '…' : ''}
                        {hit.snippet.before}
                        <mark>{hit.snippet.match}</mark>
                        {hit.snippet.after}
                        {hit.snippet.clippedEnd ? '…' : ''}
                      </span>
                      {hit.matchCount > 1 ? (
                        <span className="search-hit__more" title="More matches in this text">
                          ×{hit.matchCount}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </section>
            );
          })}
        </div>
      ) : null}
    </aside>
  );
}

import type { Db } from '../db';
import type { TextSearchEntryGroup, TextSearchHit, TextSearchResult, TextSource } from '../../shared/domain';
import { buildSnippet, compileTextQuery, matchText, singleLine } from '../../shared/textSearch';
import { collectCanvasTextBoxes } from './textLinks';

/** Most hits returned to the panel; the total is still reported so the user knows to refine. */
export const MAX_TEXT_SEARCH_HITS = 200;

interface SearchableText {
  source: TextSource;
  text: string;
  /** The title leads its page (0); text boxes follow (1) in reading order. */
  rank: 0 | 1;
  /** Reading position (page pixels) — text boxes are listed top→bottom, then left→right. */
  y: number;
  x: number;
}

interface EntryText {
  updatedAt: number;
  createdAt: number;
  date?: string;
  title?: string;
  texts: SearchableText[];
  /** This revision's canvas could not be read (e.g. a pre-validation page past the size limits). */
  unreadable: boolean;
}

/**
 * The searchable text of each Entry, memoized per open journal and keyed by the Entry's `updated_at`
 * revision (the same revision identity AI evidence is bound to). Every Entry write bumps `updated_at`,
 * so a search re-reads exactly the pages that changed since the last search and nothing else: there is
 * no persisted index, no invalidation hook to forget, and a new journal gets a fresh memo.
 */
const memos = new WeakMap<Db, Map<string, EntryText>>();

function readEntryText(db: Db, entryId: string, updatedAt: number): EntryText {
  const row = db.prepare('SELECT canvas_json, created_at FROM entries WHERE id = ?').get(entryId) as
    | { canvas_json: string; created_at: number }
    | undefined;
  if (!row) throw new Error(`entry disappeared during text search: ${entryId}`);
  const dateRow = db
    .prepare('SELECT value FROM entry_tags WHERE entry_id = ? AND "group" = \'date\' ORDER BY value DESC LIMIT 1')
    .get(entryId) as { value: string } | undefined;
  const positions = new Map(
    (
      db.prepare('SELECT id, x, y FROM annotations WHERE entry_id = ?').all(entryId) as Array<{
        id: string;
        x: number;
        y: number;
      }>
    ).map((annotation) => [annotation.id, annotation]),
  );

  let title: string | undefined;
  const texts: SearchableText[] = [];
  let boxes: Array<Record<string, unknown>>;
  try {
    boxes = collectCanvasTextBoxes(row.canvas_json);
  } catch {
    // Every save validates the canvas, but a page last written before that validation existed may
    // exceed its limits. It still opens on the canvas; search reports it as unreadable instead of
    // letting one page fail the whole journal's search.
    return { updatedAt, createdAt: row.created_at, date: dateRow?.value, texts, unreadable: true };
  }
  for (const box of boxes) {
    if (typeof box.text !== 'string' || box.text.trim() === '') continue;
    if (box.tjRole === 'title') {
      title = box.text;
      texts.push({ source: { kind: 'entry-title' }, text: box.text, rank: 0, y: 0, x: 0 });
    } else if (typeof box.tjId === 'string' && box.tjId) {
      // Every saved text box has an index row (projected in the same transaction); a journal page last
      // written before that projection existed simply lists its unpositioned boxes after the rest.
      const position = positions.get(box.tjId);
      texts.push({
        source: { kind: 'annotation', annotationId: box.tjId },
        text: box.text,
        rank: 1,
        y: position?.y ?? Number.MAX_VALUE,
        x: position?.x ?? Number.MAX_VALUE,
      });
    }
  }
  texts.sort((a, b) => a.rank - b.rank || a.y - b.y || a.x - b.x);
  return {
    updatedAt,
    createdAt: row.created_at,
    date: dateRow?.value,
    title: title === undefined ? undefined : singleLine(title),
    texts,
    unreadable: false,
  };
}

function currentEntryTexts(db: Db): Map<string, EntryText> {
  let memo = memos.get(db);
  if (!memo) {
    memo = new Map();
    memos.set(db, memo);
  }
  const revisions = db.prepare('SELECT id, updated_at FROM entries').all() as Array<{ id: string; updated_at: number }>;
  const live = new Set<string>();
  for (const { id, updated_at: updatedAt } of revisions) {
    live.add(id);
    if (memo.get(id)?.updatedAt !== updatedAt) memo.set(id, readEntryText(db, id, updatedAt));
  }
  for (const id of memo.keys()) if (!live.has(id)) memo.delete(id);
  return memo;
}

/** The rail's order: newest `date` first, then newest created within the same day. */
function dayOf(entry: EntryText): string {
  return entry.date ?? new Date(entry.createdAt).toISOString().slice(0, 10);
}

/** Literal, case-insensitive search over every page title and text-box annotation in the journal. */
export function searchText(db: Db, rawQuery: string): TextSearchResult {
  const query = compileTextQuery(rawQuery);
  if (!query.pattern) return { query: query.normalized, entries: [], totalHits: 0, truncated: false, unreadableEntries: 0 };

  const ordered = [...currentEntryTexts(db).entries()].sort(([idA, a], [idB, b]) => {
    const dayA = dayOf(a);
    const dayB = dayOf(b);
    if (dayA !== dayB) return dayA < dayB ? 1 : -1;
    return b.createdAt - a.createdAt || (idA < idB ? 1 : idA > idB ? -1 : 0);
  });

  const entries: TextSearchEntryGroup[] = [];
  let totalHits = 0;
  let returned = 0;
  let unreadableEntries = 0;
  for (const [entryId, entry] of ordered) {
    if (entry.unreadable) unreadableEntries += 1;
    const hits: TextSearchHit[] = [];
    for (const item of entry.texts) {
      const match = matchText(item.text, query);
      if (!match) continue;
      totalHits += 1;
      if (returned >= MAX_TEXT_SEARCH_HITS) continue;
      returned += 1;
      hits.push({ source: item.source, snippet: buildSnippet(item.text, match), matchCount: match.count });
    }
    if (hits.length > 0) entries.push({ entryId, date: entry.date, title: entry.title, hits });
  }
  return { query: query.normalized, entries, totalHits, truncated: totalHits > returned, unreadableEntries };
}

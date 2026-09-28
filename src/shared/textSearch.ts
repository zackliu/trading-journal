import type { TextSearchSnippet } from './domain';

/** Longest query accepted at the IPC boundary. */
export const MAX_TEXT_SEARCH_QUERY_LENGTH = 200;
/** Code points of context kept before / after the match in a snippet. */
export const SNIPPET_BEFORE = 32;
export const SNIPPET_AFTER = 72;
const MAX_COUNTED_MATCHES = 999;

/** A compiled literal query: case-insensitive, and any run of whitespace matches any run of whitespace. */
export interface TextQuery {
  /** The normalized query (trimmed, whitespace collapsed); empty means "no search". */
  normalized: string;
  pattern: RegExp | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ');
}

export function compileTextQuery(raw: string): TextQuery {
  const normalized = collapseWhitespace(raw).trim();
  if (!normalized) return { normalized, pattern: null };
  const source = normalized.split(' ').map(escapeRegExp).join('\\s+');
  return { normalized, pattern: new RegExp(source, 'giu') };
}

export interface TextMatch {
  /** UTF-16 offsets of the first occurrence in the original text. */
  start: number;
  end: number;
  count: number;
}

/** First occurrence + total occurrences of `query` in `text`, or null when it does not match. */
export function matchText(text: string, query: TextQuery): TextMatch | null {
  const pattern = query.pattern;
  if (!pattern) return null;
  pattern.lastIndex = 0;
  const first = pattern.exec(text);
  if (!first) return null;
  let count = 1;
  while (count < MAX_COUNTED_MATCHES && pattern.exec(text)) count += 1;
  pattern.lastIndex = 0;
  return { start: first.index, end: first.index + first[0].length, count };
}

/**
 * The context a reader needs to judge a hit: a short, single-line window around the match. Cuts are
 * made on code points (never splitting a surrogate pair) and whitespace — including line breaks — is
 * collapsed so the snippet reads as one line of prose.
 */
export function buildSnippet(text: string, match: Pick<TextMatch, 'start' | 'end'>): TextSearchSnippet {
  const beforeText = collapseWhitespace(text.slice(0, match.start)).trimStart();
  const afterText = collapseWhitespace(text.slice(match.end)).trimEnd();
  const beforePoints = Array.from(beforeText);
  const afterPoints = Array.from(afterText);
  const clippedStart = beforePoints.length > SNIPPET_BEFORE;
  const clippedEnd = afterPoints.length > SNIPPET_AFTER;
  return {
    before: (clippedStart ? beforePoints.slice(-SNIPPET_BEFORE) : beforePoints).join(''),
    match: collapseWhitespace(text.slice(match.start, match.end)),
    after: (clippedEnd ? afterPoints.slice(0, SNIPPET_AFTER) : afterPoints).join(''),
    clippedStart,
    clippedEnd,
  };
}

/** A title / heading shown on one line. */
export function singleLine(text: string): string {
  return collapseWhitespace(text).trim();
}

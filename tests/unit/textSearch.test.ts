import { describe, expect, it } from 'vitest';
import { buildSnippet, compileTextQuery, matchText, SNIPPET_AFTER, SNIPPET_BEFORE } from '../../src/shared/textSearch';

function snippetFor(text: string, query: string): ReturnType<typeof buildSnippet> | null {
  const match = matchText(text, compileTextQuery(query));
  return match ? buildSnippet(text, match) : null;
}

describe('Ctrl+F literal text matching', () => {
  it('treats a blank query as no search', () => {
    expect(compileTextQuery('   ').pattern).toBeNull();
    expect(matchText('anything', compileTextQuery(''))).toBeNull();
  });

  it('matches case-insensitively and counts every occurrence in one text', () => {
    const match = matchText('Failed breakout. FAILED again, failed.', compileTextQuery('failed'));
    expect(match).toEqual({ start: 0, end: 6, count: 3 });
  });

  it('matches literally, never as a pattern', () => {
    expect(matchText('entry (a+b) here', compileTextQuery('(a+b)'))).toMatchObject({ start: 6, end: 11 });
    expect(matchText('aab', compileTextQuery('a+b'))).toBeNull();
  });

  it('lets any whitespace in the query match any whitespace (including a line break) in the text', () => {
    const text = 'wait for the\n  second  leg';
    const match = matchText(text, compileTextQuery(' second leg '));
    expect(match).not.toBeNull();
    expect(text.slice(match!.start, match!.end)).toBe('second  leg');
    expect(snippetFor('first line\nsecond leg', 'line second')?.match).toBe('line second');
  });

  it('finds CJK text with a single character query', () => {
    expect(snippetFor('二次入场 失败', '败')).toEqual({
      before: '二次入场 失',
      match: '败',
      after: '',
      clippedStart: false,
      clippedEnd: false,
    });
  });

  it('gives single-line context around the first match and marks what was cut', () => {
    const before = 'x'.repeat(SNIPPET_BEFORE + 10);
    const after = 'y'.repeat(SNIPPET_AFTER + 10);
    const snippet = snippetFor(`${before}\n\nTARGET\n${after}`, 'target');
    expect(snippet).toEqual({
      before: `${'x'.repeat(SNIPPET_BEFORE - 1)} `,
      match: 'TARGET',
      after: ` ${'y'.repeat(SNIPPET_AFTER - 1)}`,
      clippedStart: true,
      clippedEnd: true,
    });
  });

  it('never splits a surrogate pair when clipping context', () => {
    const snippet = snippetFor(`${'🙂'.repeat(SNIPPET_BEFORE + 3)}hit`, 'hit');
    expect(Array.from(snippet!.before)).toHaveLength(SNIPPET_BEFORE);
    expect(snippet!.before).toBe('🙂'.repeat(SNIPPET_BEFORE));
  });
});

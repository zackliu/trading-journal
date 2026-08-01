import { describe, expect, it } from 'vitest';
import type { TagValueNode, TagValueView } from '../../src/shared/domain';
import {
  MAX_TAG_VALUE_DEPTH,
  buildTagValueTree,
  depthOf,
  flattenTagValueTree,
  isDescendant,
  leafDescendants,
  maxDepthForKind,
  resolveValueIds,
  subtreeHeight,
  tagValuePath,
} from '../../src/shared/tagValueTree';

function v(value: string, kind: 'string' | 'folder', parentValue?: string, label?: string): TagValueView {
  return { value, kind, parentValue, label, count: 0 };
}

describe('tagValueTree', () => {
  describe('maxDepthForKind', () => {
    it('caps a folder one level shallower than a string', () => {
      expect(maxDepthForKind('string')).toBe(MAX_TAG_VALUE_DEPTH);
      expect(maxDepthForKind('folder')).toBe(MAX_TAG_VALUE_DEPTH - 1);
    });
  });

  describe('buildTagValueTree', () => {
    it('nests a flat list with no parents as all-root, depth 1', () => {
      const tree = buildTagValueTree([v('a', 'string'), v('b', 'folder')]);
      expect(tree.map((n) => [n.value, n.depth, n.children.length])).toEqual([
        ['a', 1, 0],
        ['b', 1, 0],
      ]);
    });

    it('nests a full 3-level cascade (root -> child -> grandchild)', () => {
      const flat = [v('rev', 'folder'), v('bear-leg', 'folder', 'rev'), v('bear-leg-2', 'string', 'bear-leg')];
      const tree = buildTagValueTree(flat);
      expect(tree).toHaveLength(1);
      expect(tree[0].value).toBe('rev');
      expect(tree[0].depth).toBe(1);
      expect(tree[0].children).toHaveLength(1);
      expect(tree[0].children[0].value).toBe('bear-leg');
      expect(tree[0].children[0].depth).toBe(2);
      expect(tree[0].children[0].children).toHaveLength(1);
      expect(tree[0].children[0].children[0].value).toBe('bear-leg-2');
      expect(tree[0].children[0].children[0].depth).toBe(3);
      expect(tree[0].children[0].children[0].children).toHaveLength(0);
    });

    it('promotes a value to root when its declared parent is missing from the list (archived/purged)', () => {
      // 'child' declares 'missing-parent' but that value isn't in this active slice.
      const tree = buildTagValueTree([v('child', 'string', 'missing-parent')]);
      expect(tree).toHaveLength(1);
      expect(tree[0].value).toBe('child');
      expect(tree[0].depth).toBe(1);
    });

    it('preserves sibling order within each parent', () => {
      const flat = [v('z', 'string'), v('a', 'string'), v('m', 'string')];
      expect(buildTagValueTree(flat).map((n) => n.value)).toEqual(['z', 'a', 'm']);
    });
  });

  describe('flattenTagValueTree', () => {
    it('round-trips a nested tree back to a flat list, folders included, depth-first', () => {
      const flat = [v('rev', 'folder'), v('bear-leg', 'folder', 'rev'), v('bull', 'string'), v('bear-leg-2', 'string', 'bear-leg')];
      const tree = buildTagValueTree(flat);
      const flattened = flattenTagValueTree(tree);
      expect(flattened.map((n) => n.value)).toEqual(['rev', 'bear-leg', 'bear-leg-2', 'bull']);
      expect(flattened.find((n) => n.value === 'bear-leg-2')?.depth).toBe(3);
      expect(flattened.find((n) => n.value === 'rev')?.kind).toBe('folder');
    });
  });

  describe('tagValuePath', () => {
    it('is just the value\'s own label at the root', () => {
      const flat = [v('rev', 'folder', undefined, 'Reversal')];
      expect(tagValuePath(flat, 'rev')).toBe('Reversal');
    });

    it('joins the full ancestor chain with the default separator', () => {
      const flat = [
        v('rev', 'folder', undefined, 'Rev'),
        v('bear-leg', 'folder', 'rev', 'Bear Leg'),
        v('bear-leg-2', 'string', 'bear-leg', 'Bear Leg 2'),
      ];
      expect(tagValuePath(flat, 'bear-leg-2')).toBe('Rev › Bear Leg › Bear Leg 2');
    });

    it('falls back to the raw value id when no label is set', () => {
      const flat = [v('rev', 'folder'), v('child', 'string', 'rev')];
      expect(tagValuePath(flat, 'child')).toBe('rev › child');
    });

    it('never infinite-loops on a pathological cycle in stored data', () => {
      const flat = [v('a', 'folder', 'b'), v('b', 'folder', 'a')];
      expect(() => tagValuePath(flat, 'a')).not.toThrow();
    });
  });

  describe('leafDescendants (tree-node form)', () => {
    it('returns itself for a string node', () => {
      const [node] = buildTagValueTree([v('trend', 'string')]);
      expect(leafDescendants(node)).toEqual(['trend']);
    });

    it('returns an empty array for a childless folder', () => {
      const [node] = buildTagValueTree([v('rev', 'folder')]);
      expect(leafDescendants(node)).toEqual([]);
    });

    it('returns every string descendant across mixed folder/string children, any depth', () => {
      const flat = [
        v('rev', 'folder'),
        v('bull-leg', 'string', 'rev'),
        v('bear-leg', 'folder', 'rev'),
        v('bear-leg-2', 'string', 'bear-leg'),
      ];
      const [node] = buildTagValueTree(flat);
      expect(leafDescendants(node).sort()).toEqual(['bear-leg-2', 'bull-leg']);
    });
  });

  describe('resolveValueIds (flat-list form, used by the main-process query engine)', () => {
    const flat = [
      v('rev', 'folder'),
      v('bull-leg', 'string', 'rev'),
      v('bear-leg', 'folder', 'rev'),
      v('bear-leg-2', 'string', 'bear-leg'),
      v('trend', 'string'),
    ];

    it('resolves a string to itself', () => {
      expect(resolveValueIds(flat, 'trend')).toEqual(['trend']);
    });

    it('resolves a folder to every string descendant, any depth', () => {
      expect(resolveValueIds(flat, 'rev').sort()).toEqual(['bear-leg-2', 'bull-leg']);
    });

    it('resolves a childless folder to an empty array', () => {
      expect(resolveValueIds([v('empty', 'folder')], 'empty')).toEqual([]);
    });

    it('resolves an unknown value to an empty array', () => {
      expect(resolveValueIds(flat, 'does-not-exist')).toEqual([]);
    });
  });

  describe('depthOf', () => {
    const flat = [v('rev', 'folder'), v('bear-leg', 'folder', 'rev'), v('bear-leg-2', 'string', 'bear-leg')];

    it('is 1 for a root value', () => {
      expect(depthOf(flat, 'rev')).toBe(1);
    });

    it('is 2 for a child', () => {
      expect(depthOf(flat, 'bear-leg')).toBe(2);
    });

    it('is 3 for a grandchild', () => {
      expect(depthOf(flat, 'bear-leg-2')).toBe(3);
    });

    it('treats a dangling parent as top-level from that point', () => {
      expect(depthOf([v('child', 'string', 'missing')], 'child')).toBe(1);
    });

    it('throws rather than infinite-looping on a cycle', () => {
      const cyclic = [v('a', 'folder', 'b'), v('b', 'folder', 'a')];
      expect(() => depthOf(cyclic, 'a')).toThrow();
    });
  });

  describe('subtreeHeight', () => {
    it('is 0 for a value with no children', () => {
      expect(subtreeHeight([v('leaf', 'string')], 'leaf')).toBe(0);
    });

    it('is 1 for one level of children', () => {
      const flat = [v('rev', 'folder'), v('bull-leg', 'string', 'rev')];
      expect(subtreeHeight(flat, 'rev')).toBe(1);
    });

    it('is 2 for two levels of children', () => {
      const flat = [v('rev', 'folder'), v('bear-leg', 'folder', 'rev'), v('bear-leg-2', 'string', 'bear-leg')];
      expect(subtreeHeight(flat, 'rev')).toBe(2);
    });

    it('throws rather than infinite-looping on a cycle', () => {
      const cyclic = [v('a', 'folder', 'b'), v('b', 'folder', 'a')];
      expect(() => subtreeHeight(cyclic, 'a')).toThrow();
    });
  });

  describe('isDescendant', () => {
    const flat = [v('rev', 'folder'), v('bear-leg', 'folder', 'rev'), v('bear-leg-2', 'string', 'bear-leg'), v('other', 'folder')];

    it('is true for a direct child', () => {
      expect(isDescendant(flat, 'bear-leg', 'rev')).toBe(true);
    });

    it('is true for a grandchild', () => {
      expect(isDescendant(flat, 'bear-leg-2', 'rev')).toBe(true);
    });

    it('is false for an unrelated value', () => {
      expect(isDescendant(flat, 'other', 'rev')).toBe(false);
    });

    it('is false for the value itself (no self-loop in well-formed data)', () => {
      expect(isDescendant(flat, 'rev', 'rev')).toBe(false);
    });
  });
});

// A minimal sanity check that TagValueNode's shape (depth + children on top of TagValueView) is what
// buildTagValueTree actually returns, since several call sites (renderer + main) rely on this exact
// contract rather than re-deriving it.
describe('TagValueNode contract', () => {
  it('every built node carries depth and children alongside the view fields', () => {
    const [node]: TagValueNode[] = buildTagValueTree([v('rev', 'folder', undefined, 'Rev')]);
    expect(node).toMatchObject({ value: 'rev', kind: 'folder', label: 'Rev', depth: 1, children: [] });
  });
});

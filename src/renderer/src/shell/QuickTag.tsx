import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Tag, TagGroupView, TagValueNode } from '../../../shared/domain';
import { flattenTagValueTree, tagValuePath } from '../../../shared/tagValueTree';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { Icon } from './icons';
import { useOverlay } from './overlays';

interface Props {
  /** The declared vocabulary (registry groups + values), in the user's Settings order. */
  groups: TagGroupView[];
  /** The target's current tags (entry-level for the Review tab, annotation-level for the Annotation tab). */
  selected: Tag[];
  disabled?: boolean;
  onToggle: (tag: Tag, on: boolean) => void;
  onOpenSettings: () => void;
}

/**
 * The shared one-tap tagging control on the Review + Annotation ribbon tabs. Each pinned group is a
 * fixed-width block (values in Settings order, applied floated to the front so they always show);
 * anything that doesn't fit collapses into a "+N" that opens a bounded, scrollable, searchable drawer.
 * Selecting only — new values are created in Settings. Same mechanism for a whole review or one
 * annotation (no special annotation type).
 *
 * Slice 11 cascading values: a root value may be a plain string (click toggles, unchanged) or a
 * folder (click opens a nested flyout of its children, reusing ContextMenu's branch rendering
 * unmodified — folders only ever expand, never toggle, never float to the front as "applied"). The
 * search drawer only ever lists strings (folders aren't directly appliable), each shown with its
 * full breadcrumb path when nested so it reads unambiguously outside its tree context.
 */
export function QuickTag({ groups, selected, disabled = false, onToggle, onOpenSettings }: Props): JSX.Element {
  const [showAll, setShowAll] = useState(false);
  const pinned = groups.filter((g) => g.pinned);
  const shown = showAll || pinned.length === 0 ? groups : pinned;
  const hasHidden = pinned.length > 0 && groups.some((g) => !g.pinned);

  if (groups.length === 0) {
    return (
      <div className="qtag qtag--empty" data-testid="quick-tag">
        <span>No tag groups yet.</span>
        <button type="button" className="qtag__link" data-testid="quick-tag-settings" disabled={disabled} onClick={onOpenSettings}>
          Define groups in Settings
        </button>
      </div>
    );
  }

  return (
    <div className="qtag" data-testid="quick-tag">
      {shown.map((group) => (
        <GroupQuickPick key={group.id} group={group} selected={selected} disabled={disabled} onToggle={onToggle} />
      ))}
      {hasHidden ? (
        <button type="button" className="qtag__more" data-testid="quick-tag-more" disabled={disabled} onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Fewer' : 'More…'}
        </button>
      ) : null}
    </div>
  );
}

function isOn(selected: Tag[], groupId: string, value: string): boolean {
  return selected.some((t) => t.group === groupId && t.value === value);
}

/** Build a ContextMenu item tree from a folder's children: a nested folder becomes a branch (opens
 *  further, unmodified — ContextMenu already renders `items` as expand-only); a string becomes a
 *  leaf that toggles the tag and stays open (`keepOpen`) so several leaves can be picked in one visit. */
function folderMenuItems(
  nodes: TagValueNode[],
  groupId: string,
  selected: Tag[],
  onToggle: (tag: Tag, on: boolean) => void,
): MenuItem[] {
  return nodes.map((node) => {
    const testId = `qtag-${groupId}-${node.value}`;
    if (node.kind === 'folder') {
      return {
        label: node.label ?? node.value,
        icon: 'folder',
        testId,
        items: folderMenuItems(node.children, groupId, selected, onToggle),
      };
    }
    const on = isOn(selected, groupId, node.value);
    return {
      label: node.label ?? node.value,
      active: on,
      keepOpen: true,
      testId,
      onClick: () => onToggle({ group: groupId, value: node.value }, !on),
    };
  });
}

/** A root-level folder chip: click opens a flyout of its children anchored below it. Never toggles,
 *  never floats to the front — it stays in its natural Settings position among the root siblings. */
function FolderChip({
  node,
  groupId,
  selected,
  disabled,
  onToggle,
}: {
  node: TagValueNode;
  groupId: string;
  selected: Tag[];
  disabled: boolean;
  onToggle: (tag: Tag, on: boolean) => void;
}): JSX.Element {
  const ref = useRef<HTMLButtonElement>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        ref={ref}
        data-chip=""
        className="qchip qchip--folder"
        data-testid={`qtag-${groupId}-${node.value}`}
        aria-haspopup="menu"
        aria-expanded={menuPos !== null}
        title={node.label ?? node.value}
        disabled={disabled}
        onClick={() => {
          const rect = ref.current?.getBoundingClientRect();
          setMenuPos(rect ? { x: rect.left, y: rect.bottom + 4 } : { x: 0, y: 0 });
        }}
      >
        <Icon name="folder" />
        <span>{node.label ?? node.value}</span>
        <Icon name="chevronright" />
      </button>
      {menuPos ? (
        <ContextMenu
          x={menuPos.x}
          y={menuPos.y}
          items={folderMenuItems(node.children, groupId, selected, onToggle)}
          onClose={() => setMenuPos(null)}
        />
      ) : null}
    </>
  );
}

function GroupQuickPick({
  group,
  selected,
  disabled,
  onToggle,
}: {
  group: TagGroupView;
  selected: Tag[];
  disabled: boolean;
  onToggle: (tag: Tag, on: boolean) => void;
}): JSX.Element {
  const chipsRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState(0);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [query, setQuery] = useState('');

  // Root-level chips: applied STRINGS float to the front (folders never toggle, so they never
  // participate in this reorder — they stay put among the root siblings, expand-only).
  const appliedRoots = group.values.filter((v) => v.kind === 'string' && isOn(selected, group.id, v.value));
  const restRoots = group.values.filter((v) => !(v.kind === 'string' && isOn(selected, group.id, v.value)));
  const ordered = [...appliedRoots, ...restRoots];

  // The search drawer only ever lists strings (folders aren't directly appliable), flattened across
  // every depth. `flatWithParents` keeps every node (folders included) purely to walk breadcrumbs.
  const flatWithParents = flattenTagValueTree(group.values);
  const allLeaves = flatWithParents.filter((v) => v.kind === 'string');
  const appliedLeaves = allLeaves.filter((v) => isOn(selected, group.id, v.value));
  const restLeaves = allLeaves.filter((v) => !isOn(selected, group.id, v.value));
  const orderedLeaves = [...appliedLeaves, ...restLeaves];
  const pathLabel = (leaf: TagValueNode): string => tagValuePath(flatWithParents, leaf.value);

  // Measure how many chips overflow the two-row area (a whole third-row chip → the "+N" count).
  useLayoutEffect(() => {
    const el = chipsRef.current;
    if (!el) return;
    const measure = (): void => {
      const chips = Array.from(el.querySelectorAll<HTMLElement>('[data-chip]'));
      const h = el.clientHeight;
      let n = 0;
      for (const chip of chips) if (chip.offsetTop >= h) n += 1;
      setHidden(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [group.values, selected]);

  useOverlay(() => setOpen(false), { active: open, blocking: false });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (!drawerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const timer = window.setTimeout(() => window.addEventListener('mousedown', onDown), 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const q = query.trim().toLowerCase();
  const listed = q
    ? allLeaves.filter((v) => (v.label ?? v.value).toLowerCase().includes(q) || v.value.includes(q))
    : orderedLeaves;

  const toggleDrawer = (): void => {
    setOpen((o) => {
      const next = !o;
      if (next) {
        const r = groupRef.current?.getBoundingClientRect();
        if (r) setPos({ left: Math.min(r.left, window.innerWidth - 292), top: r.bottom + 4 });
        setQuery('');
      }
      return next;
    });
  };

  return (
    <div className="qtag__group" data-testid={`qtag-group-${group.id}`} ref={groupRef}>
      <div className="qtag__vals">
        <div className="qtag__chips" ref={chipsRef}>
          {ordered.map((node) =>
            node.kind === 'folder' ? (
              <FolderChip
                key={node.value}
                node={node}
                groupId={group.id}
                selected={selected}
                disabled={disabled}
                onToggle={onToggle}
              />
            ) : (
              <button
                key={node.value}
                type="button"
                data-chip=""
                className={`qchip${isOn(selected, group.id, node.value) ? ' is-on' : ''}`}
                data-testid={`qtag-${group.id}-${node.value}`}
                aria-pressed={isOn(selected, group.id, node.value)}
                title={node.label ?? node.value}
                disabled={disabled}
                onClick={() => onToggle({ group: group.id, value: node.value }, !isOn(selected, group.id, node.value))}
              >
                {node.label ?? node.value}
              </button>
            ),
          )}
        </div>
        <button
          type="button"
          className={`qtag__expand${hidden === 0 ? ' is-empty' : ''}`}
          data-testid={`qtag-expand-${group.id}`}
          title="Show all"
          aria-hidden={hidden === 0}
          tabIndex={hidden === 0 ? -1 : 0}
          disabled={disabled}
          onClick={toggleDrawer}
        >
          +{hidden}
        </button>
      </div>
      <div className="qtag__label">{group.label}</div>

      {open ? (
        <div
          className="qdrawer"
          data-testid={`qtag-drawer-${group.id}`}
          ref={drawerRef}
          style={pos ? { left: pos.left, top: pos.top } : undefined}
        >
          <input
            className="qdrawer__search"
            autoFocus
            placeholder={`Search ${group.label}…`}
            data-testid={`qtag-search-${group.id}`}
            value={query}
            disabled={disabled}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="qdrawer__list">
            {listed.length === 0 ? (
              <div className="qdrawer__empty">No match.</div>
            ) : (
              listed.map((v) => {
                const on = isOn(selected, group.id, v.value);
                return (
                  <button
                    key={v.value}
                    type="button"
                    className={`qdrawer__item${on ? ' is-on' : ''}`}
                    data-testid={`qdrawer-${group.id}-${v.value}`}
                    disabled={disabled}
                    onClick={() => onToggle({ group: group.id, value: v.value }, !on)}
                  >
                    <span className="qdrawer__check" aria-hidden="true" />
                    <span className="qdrawer__name">{pathLabel(v)}</span>
                    <span className="qdrawer__count">{v.count}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}


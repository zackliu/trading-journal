import { useState } from 'react';
import type { ArchivedVocab, TagGroup, TagGroupView, TagValue, TagValueKind, TagValueNode } from '../../../shared/domain';
import { MAX_TAG_VALUE_DEPTH, flattenTagValueTree, isDescendant, tagValuePath } from '../../../shared/tagValueTree';
import { ConfirmDialog } from './ConfirmDialog';
import { EditableName } from './EditableName';
import { Icon } from './icons';
import { useOverlay } from './overlays';
import { slugify } from './slug';
import { SortableList, type DragHandle } from './SortableList';

interface Props {
  groups: TagGroupView[];
  archived: ArchivedVocab;
  onDefineGroup: (group: TagGroup) => void;
  onDeleteGroup: (id: string) => void;
  onDefineValue: (value: TagValue) => void;
  onDeleteValue: (groupId: string, value: string) => void;
  onReparentValue: (groupId: string, value: string, newParentValue: string | null) => void;
  onSetPinned: (id: string, pinned: boolean) => void;
  onReorderGroups: (ids: string[]) => void;
  onReorderValues: (groupId: string, values: string[]) => void;
  onRestoreGroup: (id: string) => void;
  onRestoreValue: (groupId: string, value: string) => void;
  onPurgeGroup: (id: string) => void;
  onPurgeValue: (groupId: string, value: string) => void;
  onClose: () => void;
}

type PendingDelete =
  | { kind: 'group'; groupId: string; label: string; count: number }
  | { kind: 'value'; groupId: string; value: string; label: string; count: number; valueKind: TagValueKind; childCount: number };

/**
 * The independent Settings window (Home → Settings): declare classification groups and their values,
 * rename their display labels in place (the stable id never changes), pin groups to the ribbon
 * quick-pick, and archive entries. This is the vocabulary registry's editor — groups and values exist
 * here independently of any review using them. Deleting an entry that reviews still use is a
 * recoverable archive (confirmed first, then listed under Archived); `date` is structural and never
 * appears here.
 */
export function SettingsDialog(props: Props): JSX.Element {
  const { groups, archived } = props;
  const [groupName, setGroupName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingDelete | null>(null);
  useOverlay(props.onClose);

  const requestDeleteGroup = (group: TagGroupView): void => {
    if (group.entryCount > 0) setPending({ kind: 'group', groupId: group.id, label: group.label, count: group.entryCount });
    else props.onDeleteGroup(group.id);
  };
  // A string confirms on its own usage count (unchanged); a folder confirms on whether it currently
  // HAS children (structural), regardless of its aggregate count — a folder with children but zero
  // aggregate usage must still confirm, since deleting it moves those children to the top level.
  const requestDeleteValue = (groupId: string, node: TagValueNode): void => {
    const shouldConfirm = node.kind === 'folder' ? node.children.length > 0 : node.count > 0;
    if (shouldConfirm) {
      setPending({
        kind: 'value',
        groupId,
        value: node.value,
        label: node.label ?? node.value,
        count: node.count,
        valueKind: node.kind,
        childCount: node.children.length,
      });
    } else {
      props.onDeleteValue(groupId, node.value);
    }
  };
  const confirmDelete = (): void => {
    if (!pending) return;
    if (pending.kind === 'group') props.onDeleteGroup(pending.groupId);
    else props.onDeleteValue(pending.groupId, pending.value);
    setPending(null);
  };

  const addGroup = (): void => {
    const label = groupName.trim();
    const id = slugify(label);
    if (!id) {
      setError('enter a group name');
      return;
    }
    // Symbols like + and & are stripped when deriving the id, so two differently-typed names (e.g.
    // "Setup" and "Setup+") can slugify to the same id — without this check the second would
    // silently relabel/re-pin the first instead of failing. Only active groups block a new id: an
    // archived group's own id stays open so retyping its exact name still revives it (as today).
    if (groups.some((g) => g.id === id)) {
      setError('a group with this name already exists');
      return;
    }
    props.onDefineGroup({ id, label, pinned: true });
    setGroupName('');
    setError(null);
  };

  return (
    <div className="modal" data-testid="settings-dialog" onMouseDown={() => props.onClose()}>
      <div className="modal__panel settings" onMouseDown={(e) => e.stopPropagation()}>
        <header className="settings__head">
          <h2>Tag groups &amp; values</h2>
          <button type="button" className="settings__close" aria-label="Close" onClick={props.onClose}>
            <Icon name="back" />
          </button>
        </header>

        <div className="settings__new">
          <input
            className="settings__input"
            placeholder="group name, e.g. Day Structure"
            data-testid="settings-group-name"
            value={groupName}
            onChange={(e) => {
              setGroupName(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addGroup();
            }}
          />
          <button type="button" className="settings__btn" data-testid="settings-add-group" onClick={addGroup}>
            Add group
          </button>
        </div>
        {error ? <div className="settings__error">{error}</div> : null}

        <div className="settings__list">
          {groups.length === 0 ? (
            <p className="settings__empty">No groups yet. Add one above — its values then appear in the ribbon.</p>
          ) : (
            <SortableList
              items={groups}
              getKey={(g) => g.id}
              onReorder={props.onReorderGroups}
              renderItem={(group, handle) => (
                <GroupRow
                  group={group}
                  handle={handle}
                  requestDeleteGroup={requestDeleteGroup}
                  requestDeleteValue={requestDeleteValue}
                  {...props}
                />
              )}
            />
          )}
        </div>

        <ArchivedSection
          archived={archived}
          onRestoreGroup={props.onRestoreGroup}
          onRestoreValue={props.onRestoreValue}
          onPurgeGroup={props.onPurgeGroup}
          onPurgeValue={props.onPurgeValue}
        />

        {pending ? (
          <ConfirmDialog
            title={pending.kind === 'group' ? 'Archive group?' : 'Archive value?'}
            message={
              pending.kind === 'group'
                ? `"${pending.label}" is used by ${pending.count} review${
                    pending.count === 1 ? '' : 's'
                  }. It will be hidden from the ribbon but kept, and you can restore it from Archived below.`
                : pending.valueKind === 'folder'
                  ? `"${pending.label}" contains ${pending.childCount} sub-value${
                      pending.childCount === 1 ? '' : 's'
                    }. They won't be deleted — they'll show at the top level until you restore this folder or move them elsewhere. You can restore it from Archived below.`
                  : `"${pending.label}" is used by ${pending.count} review${
                      pending.count === 1 ? '' : 's'
                    }. It will be hidden from the ribbon but kept, and you can restore it from Archived below.`
            }
            confirmLabel="Archive"
            onConfirm={confirmDelete}
            onCancel={() => setPending(null)}
          />
        ) : null}
      </div>
    </div>
  );
}

function ArchivedSection({
  archived,
  onRestoreGroup,
  onRestoreValue,
  onPurgeGroup,
  onPurgeValue,
}: {
  archived: ArchivedVocab;
  onRestoreGroup: (id: string) => void;
  onRestoreValue: (groupId: string, value: string) => void;
  onPurgeGroup: (id: string) => void;
  onPurgeValue: (groupId: string, value: string) => void;
}): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const total = archived.groups.length + archived.values.length;
  if (total === 0) return null;

  return (
    <div className={`archived${open ? ' is-open' : ''}`} data-testid="settings-archived">
      <button type="button" className="archived__toggle" data-testid="settings-archived-toggle" onClick={() => setOpen((v) => !v)}>
        <Icon name={open ? 'view' : 'browse'} />
        Archived ({total})
      </button>
      {open ? (
        <div className="archived__list">
          {archived.groups.map((g) => (
            <div className="archived__row" key={`g:${g.id}`} data-testid={`settings-archived-group-${g.id}`}>
              <span className="archived__kind">group</span>
              <span className="archived__name">{g.label}</span>
              <button
                type="button"
                className="archived__restore"
                data-testid={`settings-restore-group-${g.id}`}
                onClick={() => onRestoreGroup(g.id)}
              >
                Restore
              </button>
              <button
                type="button"
                className="archived__purge"
                aria-label={`delete ${g.label} permanently`}
                title="Delete permanently"
                data-testid={`settings-purge-group-${g.id}`}
                onClick={() => onPurgeGroup(g.id)}
              >
                <Icon name="trash" />
              </button>
            </div>
          ))}
          {archived.values.map((v) => (
            <div className="archived__row" key={`v:${v.groupId}:${v.value}`} data-testid={`settings-archived-value-${v.groupId}-${v.value}`}>
              <span className="archived__kind">{v.groupLabel}</span>
              <span className="archived__name">{v.label ?? v.value}</span>
              <button
                type="button"
                className="archived__restore"
                data-testid={`settings-restore-value-${v.groupId}-${v.value}`}
                onClick={() => onRestoreValue(v.groupId, v.value)}
              >
                Restore
              </button>
              <button
                type="button"
                className="archived__purge"
                aria-label={`delete ${v.label ?? v.value} permanently`}
                title="Delete permanently"
                data-testid={`settings-purge-value-${v.groupId}-${v.value}`}
                onClick={() => onPurgeValue(v.groupId, v.value)}
              >
                <Icon name="trash" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface ValueTreeActions {
  onDefineValue: (value: TagValue) => void;
  onReorderValues: (groupId: string, values: string[]) => void;
  onReparentValue: (groupId: string, value: string, newParentValue: string | null) => void;
  requestDeleteValue: (groupId: string, node: TagValueNode) => void;
}

/** Folders eligible as a new parent for `node`: active folders in the group, excluding `node` itself
 *  and any of `node`'s own descendants (moving under a descendant would create a cycle). */
function moveTargets(flat: TagValueNode[], node: TagValueNode): TagValueNode[] {
  return flat.filter(
    (candidate) => candidate.kind === 'folder' && candidate.value !== node.value && !isDescendant(flat, candidate.value, node.value),
  );
}

function GroupRow(
  props: Props & {
    group: TagGroupView;
    handle: DragHandle;
    requestDeleteGroup: (group: TagGroupView) => void;
    requestDeleteValue: (groupId: string, node: TagValueNode) => void;
  },
): JSX.Element {
  const { group, handle } = props;
  const flat = flattenTagValueTree(group.values);
  const existingIds = new Set(flat.map((v) => v.value));
  const actions: ValueTreeActions = {
    onDefineValue: props.onDefineValue,
    onReorderValues: props.onReorderValues,
    onReparentValue: props.onReparentValue,
    requestDeleteValue: props.requestDeleteValue,
  };

  return (
    <section className="sgroup" data-testid={`settings-group-${group.id}`}>
      <div className="sgroup__head">
        <button
          type="button"
          className="grip"
          aria-label="Drag to reorder group"
          data-testid={`settings-grip-group-${group.id}`}
          {...handle}
        >
          <Icon name="grip" />
        </button>
        <EditableName
          value={group.label}
          testId={`settings-group-name-${group.id}`}
          onSave={(label) => props.onDefineGroup({ id: group.id, label, pinned: group.pinned })}
        />
        <span className="sgroup__id">{group.id}</span>
        <label className="sgroup__pin" title="Show as quick-pick on the Review / Annotation tabs">
          <input
            type="checkbox"
            data-testid={`settings-pin-${group.id}`}
            checked={group.pinned}
            onChange={(e) => props.onSetPinned(group.id, e.target.checked)}
          />
          Pinned
        </label>
        <button
          type="button"
          className="sgroup__del"
          data-testid={`settings-del-group-${group.id}`}
          title="Delete group"
          onClick={() => props.requestDeleteGroup(group)}
        >
          <Icon name="trash" />
        </button>
      </div>
      <div className="sgroup__vals">
        {group.values.length > 0 ? (
          <SortableList
            items={group.values}
            getKey={(v) => v.value}
            onReorder={(order) => props.onReorderValues(group.id, order)}
            renderItem={(node, vhandle) => (
              <ValueNodeRow groupId={group.id} node={node} handle={vhandle} flat={flat} actions={actions} />
            )}
          />
        ) : null}
        <AddValueRow
          depth={1}
          placeholder="+ value, e.g. TRD"
          testIdSuffix={group.id}
          existingIds={existingIds}
          onAdd={(label, kind) => {
            const id = slugify(label);
            props.onDefineValue({ groupId: group.id, value: id, label, kind, parentValue: undefined });
          }}
        />
      </div>
    </section>
  );
}

/** One value's row, plus (if it's a folder) its own nested sibling list and "+ sub-value" row \u2014
 *  recursive, so root and every nested depth share exactly one rendering path. */
function ValueNodeRow({
  groupId,
  node,
  handle,
  flat,
  actions,
}: {
  groupId: string;
  node: TagValueNode;
  handle: DragHandle;
  flat: TagValueNode[];
  actions: ValueTreeActions;
}): JSX.Element {
  const groupHasAnyFolder = flat.some((v) => v.kind === 'folder');
  const targets = groupHasAnyFolder ? moveTargets(flat, node) : [];
  const canHaveChildren = node.kind === 'folder' && node.depth < MAX_TAG_VALUE_DEPTH;
  const existingIds = new Set(flat.map((v) => v.value));

  return (
    <div className="svalue-tree" data-testid={`settings-value-tree-${groupId}-${node.value}`}>
      <div className={`svalue${node.kind === 'folder' ? ' svalue--folder' : ''}`} data-testid={`settings-value-${groupId}-${node.value}`}>
        <button type="button" className="grip grip--sm" aria-label="Drag to reorder value" {...handle}>
          <Icon name="grip" />
        </button>
        {node.kind === 'folder' ? <Icon name="folder" /> : <span className="svalue__icon-space" />}
        <EditableName
          value={node.label ?? node.value}
          testId={`settings-value-name-${groupId}-${node.value}`}
          onSave={(label) =>
            actions.onDefineValue({ groupId, value: node.value, label, kind: node.kind, parentValue: node.parentValue })
          }
        />
        <span className="svalue__count">{node.count}</span>
        {groupHasAnyFolder ? (
          <select
            className="svalue__move"
            aria-label={`move ${node.label ?? node.value} to`}
            data-testid={`settings-move-${groupId}-${node.value}`}
            value={node.parentValue ?? ''}
            onChange={(e) => actions.onReparentValue(groupId, node.value, e.target.value === '' ? null : e.target.value)}
          >
            <option value="">Top level</option>
            {targets.map((folder) => (
              <option key={folder.value} value={folder.value}>
                {tagValuePath(flat, folder.value)}
              </option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          className="svalue__x"
          aria-label={`delete ${node.value}`}
          data-testid={`settings-del-value-${groupId}-${node.value}`}
          onClick={() => actions.requestDeleteValue(groupId, node)}
        >
          ×
        </button>
      </div>
      {node.kind === 'folder' ? (
        <div className="svalue__children">
          {node.children.length > 0 ? (
            <SortableList
              items={node.children}
              getKey={(v) => v.value}
              onReorder={(order) => actions.onReorderValues(groupId, order)}
              renderItem={(child, childHandle) => (
                <ValueNodeRow groupId={groupId} node={child} handle={childHandle} flat={flat} actions={actions} />
              )}
            />
          ) : null}
          {canHaveChildren ? (
            <AddValueRow
              depth={node.depth + 1}
              placeholder="+ sub-value"
              testIdSuffix={`${groupId}-${node.value}`}
              existingIds={existingIds}
              onAdd={(label, kind) => {
                const id = slugify(label);
                actions.onDefineValue({ groupId, value: id, label, kind, parentValue: node.value });
              }}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A value-creation row shared by the group's root "+ value" and every folder's "+ sub-value": name +
 *  (below the max depth) a kind selector, mirroring ResultSettingsDialog's type-dropdown pattern. At
 *  the deepest allowed depth only a string tag may be created (a folder there could never gain
 *  children and would be a permanent dead end), so the selector is hidden and the kind is forced. */
function AddValueRow({
  depth,
  placeholder,
  testIdSuffix,
  existingIds,
  onAdd,
}: {
  depth: number;
  placeholder: string;
  testIdSuffix: string;
  existingIds: Set<string>;
  onAdd: (label: string, kind: TagValueKind) => void;
}): JSX.Element {
  const [value, setValue] = useState('');
  const [kind, setKind] = useState<TagValueKind>('string');
  const [error, setError] = useState<string | null>(null);
  const canBeFolder = depth < MAX_TAG_VALUE_DEPTH;

  const submit = (): void => {
    const label = value.trim();
    const id = slugify(label);
    if (!id) {
      setError('enter a name');
      return;
    }
    if (existingIds.has(id)) {
      setError('already exists in this group');
      return;
    }
    onAdd(label, canBeFolder ? kind : 'string');
    setValue('');
    setKind('string');
    setError(null);
  };

  return (
    <div className="sgroup__addrow">
      <input
        className={`sgroup__add${error ? ' is-error' : ''}`}
        placeholder={placeholder}
        data-testid={`settings-add-value-${testIdSuffix}`}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
      />
      {canBeFolder ? (
        <select
          className="settings__input sgroup__kind"
          data-testid={`settings-add-kind-${testIdSuffix}`}
          value={kind}
          onChange={(e) => setKind(e.target.value === 'folder' ? 'folder' : 'string')}
        >
          <option value="string">String tag</option>
          <option value="folder">Folder</option>
        </select>
      ) : null}
      <button type="button" className="settings__btn" data-testid={`settings-add-value-btn-${testIdSuffix}`} onClick={submit}>
        <Icon name="plus" /> Add
      </button>
      {error ? <div className="settings__error">{error}</div> : null}
    </div>
  );
}


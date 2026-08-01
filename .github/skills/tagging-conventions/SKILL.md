---
name: tagging-conventions
description: "Use when defining, naming, or validating classification tags for the Trading Journal: how groups and tag values are structured, named, kept orthogonal, and placed on the right object (Entry or annotation). Covers the general grouped-tag convention only — which groups exist and what values each holds is user-defined domain vocabulary, not enumerated in this skill."
argument-hint: "tag or group naming/structure question"
---
# Tagging Conventions

Use this skill to keep classification **grouped, stable, and consistent**. It defines the *shape and rules* of tags. It does **not** enumerate concrete tag values: which groups exist and what values each holds is user-owned domain vocabulary the user maintains in the app's own data/config — never hardcoded here, in specs, or in `src/`.

## Core Model

- A tag is always `group:value`.
- A **group** is one orthogonal classification dimension (an axis). A **value** is a single point on that axis. In the UI, groups are the first nav level and values (tags) the second (OneNote-style).
- Groups are independent; an Entry or an annotation carries any combination of tags drawn from different groups.
- The groups themselves, and the value set within each group, are defined by the user. A group is not assumed to be any particular dimension — it is whatever independent axis the user chooses to classify by.

## Naming Rules

- `group:value`, both lowercase, kebab-case, ASCII.
- One fact, one group. Never fuse two independent facts into a single value. If a value encodes a dimension plus its context, split it into separate groups. A measured outcome is not a tag at all — model it as an annotation-level typed `result` (see the trading-journal-domain skill), never as a tag value or an `outcome` group.
- Stable id vs display string. Storage holds the kebab-case id; the UI may render any label. Do not let display text become the stored key.
- Add a value only when it is a genuinely new point on that axis, not a combination already expressible through another group.

## Placement

- A tag attaches to the whole Entry (entry-level) or to a specific annotation (annotation-level). Decide each group's usual level once.
- Annotation-level tags decide which element is briefly highlighted when that tag is browsed; entry-level tags just include the whole chart.
- Do not store the same fact on both the Entry and its annotations.

## Cascading Values (Same-Group Hierarchy)

- A value may optionally carry a `parentValue`: another value's id in the **same** group, forming a tree at most 3 levels deep (root → child → grandchild; a grandchild cannot itself have children).
- This is not a second orthogonal group. It exists only when one classification axis has a natural coarse→fine taxonomy (e.g. a `setup` group where `rev` has children `bearleg1` / `bearleg2`) — parent and child are one fact at two grains, not two independent facts. If a value would need to combine freely with *other* branches, it is not a parent/child pair; give it its own group instead.
- **Every value's `kind` — `folder` or `string` — is fixed at creation and never changes**, the same rule as `ResultDimension.type`. A `folder` is purely organizational and can never be tagged directly onto an Entry or annotation, even while it has zero children; only a `string` value is directly appliable, and a `string` can never itself gain children. Classification always lands on the most specific `string`, never on a coarser `folder` above it.
- **Folders aggregate; strings match exactly.** Browsing, querying, or measuring a folder operates on the deduplicated union of every `string` value anywhere in its subtree (empty if it currently has none); a `string` matches only itself. There is no operation that converts an existing value's `kind` — the only way to "change" one is to declare a new value with the correct `kind` and migrate references to it.
- Every value declared before this convention has no parent and `kind: 'string'`, and every new value defaults to `string` — cascading is opt-in per value, never required.

## Anti-Patterns

- Free-form tag strings that drift (mixed casing, spaces, or fused suffixes for the same idea) instead of one stable `group:value`.
- Allowing a `folder` value to be tagged directly onto an Entry or annotation instead of enforcing that only `string` values are appliable.
- Letting a value's `kind` change after creation (promoting a `string` into a `folder`, or vice versa) instead of fixing it at creation like `ResultDimension.type` and requiring a new value for a different kind.
- Modeling a coarse/fine pair that never combines with other branches as two orthogonal groups instead of a same-group parent/child pair.
- Fusing groups: putting a direction or context inside another group's value instead of giving each its own group. (A measured outcome is not a group at all — it is an annotation-level typed `result`; never encode it as a tag value or an `outcome` group.)
- Hardcoding the concrete value list into `src/`, specs, or this skill instead of treating it as user-defined vocabulary/config.
- Encoding a category as an `if` branch instead of a `group:value` matched generically by the query engine.
- Inventing a meaning for an abbreviation the user has not confirmed.

## Output Format

```markdown
## Tagging Decision
- Group(s) involved:
- Value shape (group:value, kebab-case):
- One-fact-one-group check (nothing fused):
- Level (entry vs annotation):
- User-owned vocabulary respected (no invented/enumerated values):
```

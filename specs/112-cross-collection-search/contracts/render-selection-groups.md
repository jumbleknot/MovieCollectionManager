# Contract: `render_selection` with collection groups

**Feature**: 112-cross-collection-search
**Emitter**: `agents/movie-assistant/src/tools/generative_ui_tools.py::render_selection`
**Renderer**: `frontend/mcm-app/src/components/agent/selection-options.tsx`

This extends the feature-013 `render_selection` arguments. **Backward compatible:** both new fields are optional, and a payload without them renders exactly as today.

## Arguments

```ts
{
  options: Array<{
    label: string;            // button text, e.g. "Dune (2021)"
    value: string;            // posted on tap, e.g. "Dune (2021) in Favorites"
    kind: 'movie' | 'collection' | 'scope' | 'control';
    group?: string;           // NEW: a groups[].key; set on owned `movie` picks only
  }>;
  groups?: Array<{            // NEW: display order = array order
    key: string;              // collection id
    title: string;            // collection name
    hasMore: boolean;         // the collection has more matches than are listed
  }>;
}
```

## Rendering rules

1. For each entry in `groups`, in order:
   - a header with testID `selection-group-<index>`, showing `title`;
   - when `hasMore`, a note under it: "More matches than shown — try a fuller title.";
   - then that group's picks, at most 5, with a per-group "Show N more…" (testID `selection-more-<index>`).
2. Picks with no `group`, or whose `group` is not in `groups`, render after the grouped section under the existing ungrouped rules (5-cap plus `selection-more`).
3. Controls (`scope`/`control`) render last, always visible: unchanged.
4. A grouped pick's `accessibilityLabel` is `Choose <label> in <group title>`. Pick testIDs keep the `selection-option-pick-<n>` form, with `n` running across all picks in display order, so existing selectors still resolve.
5. One component serves web and Android (FR-017).

## Emitter rules

- `render_selection(options, groups=None)` passes through `group` only on `movie` options, and only when the key is in `groups`. Anything else is dropped, in keeping with the existing "unknown kind → control" sanitising.
- `groups` is omitted (not emitted empty) when there are none. That keeps web-result and legacy payloads byte-identical to today.

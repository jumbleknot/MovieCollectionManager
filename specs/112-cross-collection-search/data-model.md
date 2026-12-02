# Data Model: Cross-Collection Assistant Search

**Feature**: 112-cross-collection-search | **Date**: 2026-12-02

Nothing is persisted. mc-service's collection and movie documents do not change. The entities below are what passes between movie-mcp, the search node, the agent's checkpointed state and the client.

## CollectionSearchResult (movie-mcp → search node)

One entry per collection the member can read, returned by `search_collections`. See [contracts/movie-mcp-search-collections.md](contracts/movie-mcp-search-collections.md).

| Field | Type | Rule |
|---|---|---|
| `collectionId` | string | mc-service collection id |
| `name` | string | collection name, verbatim |
| `isDefault` | bool | from mc-service |
| `status` | `"ok"` \| `"unavailable"` | `unavailable` when that collection's search failed or timed out (FR-016) |
| `items` | movie[] | mc-service's first page for `search`, verbatim; `[]` when `unavailable` |
| `hasMore` | bool | `nextCursor != null` on that page (FR-012) |

## SearchResult (search node, checkpointed in `search_results`)

One movie in one collection (spec: *Search result*). The same movie in two collections is two entries (FR-007).

| Field | Type | Rule |
|---|---|---|
| `kind` | `"owned"` \| `"web"` | unchanged |
| `title`, `year` | string, int? | unchanged |
| `movieId` | string | owned only |
| `collectionId` | string | owned only; the navigate target |
| `collectionName` | string | **new**, owned only (FR-006) |
| `value` | string | **new**. The canonical posted text. Owned: `"<Title> (<Year>) in <Collection>"`; web: `"<Title> (<Year>)"` (unchanged). Unique within one turn's results (R6) |
| `sourceId`, `posterUrl`, `overview`, `addCollectionId`, `addCollectionName` | — | web only, unchanged |

## CollectionGroup (search node → client, via `render_selection.groups`)

Spec: *Collection group*.

| Field | Type | Rule |
|---|---|---|
| `key` | string | the collection id |
| `title` | string | the collection name |
| `hasMore` | bool | from `CollectionSearchResult.hasMore` |

**Ordering** (FR-003, FR-005; R4):
1. the preferred collection, if one resolved;
2. the default collection, if it is not the preferred one;
3. the rest, sorted by `name.casefold()`, then by `collectionId`.

Groups with no matches after the post-filter are omitted (FR-008). Owned options appear in the same order as their groups, never interleaved (FR-004).

## Search workflow state (checkpointed `search_*` keys)

| Key | Change |
|---|---|
| `search_stage` | values narrow to `""` and `"awaiting_pick"`. `awaiting_scope` and `awaiting_collection` are retired. A checkpoint still holding one of them is treated as a fresh search. |
| `search_scope` | for owned turns, now holds the **preferred** collection id (or `""` when none resolved). It is still `"web"` on web turns. It is used as the web add target (R8). |
| `search_query` | unchanged |
| `search_results` | `SearchResult[]` above, across all groups, in display order |

### Transitions

```text
"" ──search──▶ awaiting_pick (owned groups, or no-match / unavailable message)
awaiting_pick ──tap owned value──▶ navigate_to_movie, reset
awaiting_pick ──"search the web"──▶ awaiting_pick(scope=web) | web card, reset
awaiting_pick(scope=web) ──"search my collections"──▶ awaiting_pick (re-run all collections)
any ──"exit search"──▶ reset
legacy awaiting_scope / awaiting_collection ──any──▶ treated as "" (fresh search on that text)
```

## Validation rules

- `search` must be 1–200 characters after trimming. The node already asks "What movie would you like to search for?" instead of calling the tool with an empty term. The tool rejects an empty or over-long term as an `invalid_argument` tool error ([contract](contracts/movie-mcp-search-collections.md)).
- No field holds a token. `collectionName` and titles appear in checkpointed state, as titles already do today. They are domain display data, not PII.

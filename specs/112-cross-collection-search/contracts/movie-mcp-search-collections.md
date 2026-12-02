# Contract: movie-mcp `search_collections`

**Feature**: 112-cross-collection-search | **Server**: `mcp-servers/movie-mcp` | **Category**: read

## Purpose

Search every collection the caller can read for one search term, in a single tool call, by composing two existing mc-service endpoints. The tool adds no matching, filtering or ordering rules (research R1, R3).

## Arguments

| Name | Type | Required | Rule |
|---|---|---|---|
| `search` | string | yes | Passed verbatim as mc-service's `search` query parameter. After trimming it must be 1–200 characters, otherwise the tool returns a tool error. |

## Behaviour

1. `GET /api/v1/collections` with the request's downscoped bearer token. If this fails, mc-service's error propagates as a tool error, the same way `list_collections` reports one.
2. For each collection, `GET /api/v1/collections/{collectionId}/movies?search=<search>` (first page only, no cursor). At most 10 run at once, all on one HTTP client.
3. A per-collection read that fails (non-2xx, transport error or timeout) becomes `status: "unavailable"` for that collection. The others are unaffected. The failure is recorded on the existing tool span (collection id and status code only, never the term or the token).

## Result

```json
{
  "collections": [
    {
      "collectionId": "665f…",
      "name": "Favorites",
      "isDefault": true,
      "status": "ok",
      "items": [ { "movieId": "…", "title": "Dune", "year": 2021, "…": "verbatim mc-service movie" } ],
      "hasMore": false
    },
    {
      "collectionId": "6660…",
      "name": "Sci-Fi",
      "isDefault": false,
      "status": "unavailable",
      "items": [],
      "hasMore": false
    }
  ]
}
```

- `collections` follows mc-service's list order. The caller orders the groups.
- `items` is mc-service's first page (≤ 50) verbatim, and `hasMore` is `nextCursor != null`.

## Authorization

- The tool uses the gateway-exchanged, downscoped (aud = mc-service) token, the same as every movie-mcp read. mc-service's RBAC and DAC decide which collections exist for the caller (FR-015).
- It is granted to the `search` agent only, through its own set in `agents/movie-assistant/src/tools/mcp_tools.py` (the same pattern as `_METADATA_TOOLS`). It is deliberately **not** added to `_READ_TOOLS`, which would also grant it to curator, navigator and query (least privilege).

## Errors

| Condition | Result |
|---|---|
| empty or over-long `search` | tool error (`invalid_argument`) |
| listing collections fails | tool error carrying mc-service's status, as `list_collections` |
| one collection's search fails | that entry `status: "unavailable"`; tool succeeds |
| zero collections | `{ "collections": [] }` |

# Research: Cross-Collection Assistant Search

**Feature**: 112-cross-collection-search | **Date**: 2026-12-02

How the assistant searches today, worked out from the code:
- `agents/movie-assistant/src/nodes/search.py` is a pure-code state machine.
- A fresh search resolves ONE collection: named → current screen → default → only. When none resolves, it asks with scope buttons.
- It calls movie-mcp `list_movies` once for that collection, takes the first page and post-filters it article-insensitively with `text_match`.
- It offers results as `render_selection` buttons, plus three controls: "Search another collection", "Search the web" and "Exit search".
- mc-service returns pages of 50 (`movie_repository.rs`, `batch_size = 50`). The client shows 5 result buttons and a "Show N more" overflow (`SELECTION_VISIBLE_LIMIT`).

## R1. Where the fan-out across collections happens

**Decision**: Add a new read-only movie-mcp tool, `search_collections(search)`. It lists the caller's collections with `GET /api/v1/collections`, then runs one search per collection concurrently with `GET /api/v1/collections/{id}/movies?search=…` (first page only). It returns one entry per collection:
- the collection's identity (`collectionId`, `name`, `isDefault`);
- the page's items;
- `hasMore`, which is true when mc-service returned a `nextCursor`;
- `status`, which is `ok` or `unavailable`.

The search node calls `list_collections` and then this tool: two tool calls per search, as today.

**Rationale**:
- The gateway's per-agent tool-call limiter allows 30 calls per 60 s per (agent, user) (`agent_rate_limit.py`, `_DEFAULT_LIMIT = 30`). If the agent fanned out itself, each search would cost N+1 calls: 11 for a member with 10 collections. Two or three searches in a minute would then trip the limiter and fail.
- One tool call per search keeps the limiter's meaning unchanged: it still caps how often the assistant searches. It no longer caps backend load one-for-one, because one call now fans out to as many as N+1 movie-service requests, and the movie service has no per-user limit of its own. That load is bounded per call by the concurrency cap of 10 (R2), and per user by the gateway limiter and the BFF's per-user request limit, both unchanged.
- movie-mcp stays a thin wrapper. The tool composes two existing mc-service endpoints that need no change. It forwards the same downscoped JWT and applies no matching or ordering rules of its own. Matching stays in mc-service, and the article-insensitive post-filter stays in the agent (FR-018).

**Alternatives considered**:
- *Fan out in the search node, once per collection.* Rejected because of the rate-limit arithmetic above. It would also have meant raising the search agent's budget, which weakens a constitution control (§Agent Security, Rate Limiting) to fit a feature.
- *A new mc-service endpoint that searches across collections in one Mongo query.* Rejected because it touches a Rust bounded context, the OpenAPI spec, indexes and DAC for a read that the existing endpoints already serve. It also makes per-collection `hasMore` awkward to compute. It remains the upgrade path if SC-009 ever fails at higher collection counts.

## R2. Concurrency and the 2-second budget (SC-009)

**Decision**:
- Run the per-collection reads with `asyncio.gather` under an `asyncio.Semaphore(10)`, over one shared `httpx.AsyncClient`.
- Give each read the client's existing timeout.
- Treat a read that fails or times out as `status: "unavailable"`, not as a tool error.

**Rationale**:
- With 10 collections and a semaphore of 10, the wall time is about one list call plus the slowest single search. Today's flow is a list call plus one search, so the added cost is the spread between searches, well under 2 s.
- The semaphore bounds load on mc-service for members with many collections.
- Per-collection failure isolation is what FR-016 requires.

**Alternatives considered**:
- Sequential reads: rejected, because they scale linearly (10 × the search latency).
- An unbounded `gather`: rejected, because one member could put arbitrary concurrent load on mc-service.

## R3. Which collections count as "the member's own" (FR-015)

**Decision**: Trust mc-service's DAC. `GET /api/v1/collections` called with the member's downscoped token returns only collections they can reach. The domain has no sharing today (`CollectionDto` has only `owner_id`; nothing shares a collection), so that set is exactly the member's own. The tool adds no filter of its own.

**Rationale**: Constitution §Agent Architecture Boundaries says agents act strictly as the calling user and backends apply authorization unchanged. A second ownership filter in movie-mcp would be domain logic in an MCP server. An integration test with two real users checks the property (quickstart Scenario 6).

**Note**: The `list_collections` docstring in `mcp-servers/movie-mcp/src/tools.py` says "owned + shared". That is aspirational wording, and a documentation task will correct it.

## R4. Choosing the preferred collection and ordering the groups (FR-002–FR-005)

**Decision**: Keep the existing `_resolve_scope_collection` unchanged (named → current → default → only) and order the groups in pure code in the node:
1. the preferred collection;
2. the default collection, when it is not the preferred one;
3. the rest, sorted with `casefold()` by name, using collection id as a tie-breaker so the order is deterministic.

Groups with no matches after the article-insensitive post-filter are dropped (FR-008).

When no preferred collection resolves (several collections, no default, nothing named or on screen), there is no "preferred" group: groups are ordered default-first (none exists), then alphabetically, and FR-011's message does not apply. The **scope question ("Search a collection" / "Search the web") is retired**, because every search now covers all collections.

**Rationale**: FR-002 requires preferred-collection resolution to stay as it is, and reusing the function guarantees that. Ordering is presentation, not domain logic, so it belongs in the node beside the existing result shaping.

## R5. The "today's limit" for each collection, and saying when there are more (FR-012, SC-010)

**Decision**:
- Each collection group holds what a one-collection search holds today: the article-insensitive post-filter of mc-service's first page (up to 50).
- `hasMore` comes from mc-service's `nextCursor`. When it is true, the group says so ("more matches in Favorites than shown — refine the title"), both in the assistant's text and in the group header.
- On screen, each group shows 5 buttons with its own "Show N more" overflow. This is the same 5-cap as today, applied per collection instead of across the whole list.

**Rationale**: The 50-item page is the real limit today. The 5-button cap is a display affordance, and applying it per group keeps a large first group from hiding the other collections behind its overflow.

**Alternatives considered**: One 5-cap across all groups, as the client does today. Rejected because a preferred collection with 6 matches would hide every other collection.

## R6. Making a pick unambiguous when the same movie is in two collections (FR-007, US2)

**Decision**:
- Each owned result's button `value` (the text a tap posts) becomes `"<Title> (<Year>) in <Collection>"`. The label stays `"<Title> (<Year>)"`, and the collection is shown by the group header (R7).
- Every stored result keeps its `value`.
- The `awaiting_pick` handler first looks for an **exact match on the stored `value`** (trimmed, casefolded). Only then does it fall back to the existing `resolve_option`. A typed "the one in Sci-Fi" therefore still reaches `resolve_option`, and when it cannot decide, the assistant asks again (never guesses, FR-014 of feature 013).

**Rationale**: Today the value is `"<Title> (<Year>)"`, so two copies of one film would post identical values, and `resolve_option` would pick by year and then title and find both: an endless re-ask. Making the posted value unique is the smallest change that keeps resolution in pure code.

## R7. How the collection name reaches the screen (FR-006, FR-017, SC-002)

**Decision**: Extend the `render_selection` tool arguments in a backward-compatible way:
- options gain an optional `group` key, and `movie` picks carry the collection id;
- the arguments gain an optional `groups` array (`[{ key, title, hasMore }]`) in display order.

`SelectionOptions` (one universal React Native component, so web and Android stay identical) renders:
- a header per group, showing the collection name and a "more than shown" note when `hasMore`;
- that group's buttons, capped at 5 with their own "Show N more";
- the controls, as today.

Each button's `accessibilityLabel` includes the collection name: "Choose Dune (2021) in Favorites".

Options without `group` render exactly as today. That covers the web-results list, the collection-name buttons and older checkpoints replayed into the dock.

**Rationale**:
- A header per group shows the collection name once for each set of results, without repeating it on every button.
- The accessibility label carries it for each button, which is what screen readers and the E2E selectors check.
- Making both fields optional keeps the Zod schema accepting every payload the gateway already emits (no client/gateway release ordering).

**Alternatives considered**: Appending the collection to every button label. Rejected because it is noisy, and the grouping requirements (FR-004, SC-004) need visible groups anyway.

## R8. Follow-up options (FR-009, FR-010, FR-013, FR-014)

**Decision**:
- Collection results and no-match turns offer **Search the web** and **Exit search** only.
- `CTRL_ANOTHER`, the `awaiting_collection` stage, `_collection_buttons`, `_scope_buttons` and the `awaiting_scope` stage are removed.
- On the web-results screens, the old "Search a collection" control (which led to a single-collection picker, now ruled out by FR-013) becomes **Search my collections**. It re-runs the cross-collection search for the same query.
- When going to the web, the add target is the preferred collection: the same "the collection the search was scoped to" rule as feature 013 Inc5.
- Typed "search another collection" / "another collection" / "a collection" while a search is live re-runs the all-collection search instead of offering a picker, so old muscle memory still lands somewhere sensible.

**Rationale**: FR-013 rules out restricting a search to one collection, so every path that offered a single-collection picker goes. FR-010 keeps the web search unchanged, and it is the same `_run_web`.

## R9. Results are incomplete when a collection cannot be read (FR-016)

**Decision**:
- Collections the tool reports `unavailable` are named in the assistant's text: "I couldn't search Sci-Fi just now, so these results may be incomplete."
- Any groups that did return are still shown.
- If **every** collection is unavailable, the turn says so and offers the web search and Exit. It does not claim "no matches".
- The failure is recorded on the existing tool-call audit and observability path, without movie titles or tokens.

## R10. Tests per tier (constitution TDD, Test Type Integrity)

| Tier | What | Where |
|---|---|---|
| Unit (agent) | group order, preferred first, empty groups dropped, duplicates in two groups, unique values and exact-value picks, `hasMore` note, partial and total unavailability, controls (no "another collection"), web add target | `agents/movie-assistant/tests/unit/test_search.py` (+ `test_state_machine_transitions.py`, `test_resolvers_adversarial.py` updated for the retired stages) |
| Unit (movie-mcp) | the tool's shape, concurrency bound, per-collection failure isolation, `hasMore` from `nextCursor` (httpx transport stub; this is the unit tier) | `mcp-servers/movie-mcp/tests/unit/` |
| Integration (movie-mcp) | the tool against real mc-service: two users, three collections, one movie in two collections; the other user's movies are never returned | `mcp-servers/movie-mcp/tests/integration/test_read_tools.py` |
| Integration (agent) | the search flow through the real graph, real movie-mcp and mc-service | `agents/movie-assistant/tests/integration/test_search_flow.py` |
| Unit (client) | grouped rendering, per-group cap, header note, accessibility label, ungrouped payloads unchanged | `frontend/mcm-app/src/components/agent/selection-options.test.tsx` |
| E2E web (`@model-decision`) | SC-008 data set: found in a non-preferred collection, grouped and ordered, duplicate shown twice, no "another collection" | `frontend/mcm-app/tests/e2e/web/agent-search.spec.ts` |
| E2E Android (Maestro) | same as web (FR-017 parity) | `frontend/mcm-app/tests/e2e/mobile/agent-search.yaml` |

The search node is pure code, and the supervisor's `search` intent label does not change, so there are **no new golden pairs** and no cassettes to re-record. The E2E specs are tagged `@model-decision`, like the existing `agent-search.spec.ts` tests, because reaching the search node depends on the supervisor's intent classification. The grouping, ordering and controls they check are pinned deterministically by the unit tiers, which do gate.

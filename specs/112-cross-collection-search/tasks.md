---

description: "Task list for Cross-Collection Assistant Search"
---

# Tasks: Cross-Collection Assistant Search

**Input**: Design documents from `specs/112-cross-collection-search/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: REQUIRED (constitution "Test-Driven Development", NON-NEGOTIABLE). Each test task names the acceptance scenarios it covers and has a **Verify RED** command with the expected failure. Its paired implementation task has a **Verify GREEN** command. The format is from `docs/templates/feature-test-tasks-template.md`. Documentation and config tasks use "Done when" instead.

**Organization**: Tasks are grouped by user story. Phase 2 (the movie-mcp tool and the search allowlist) blocks all three stories.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1, US2 or US3 from [spec.md](spec.md)

## Conventions used by every command below

- Run from the worktree root, `/home/coder/worktrees/112-cross-collection-search`, after T001.
- Python projects: `pnpm nx run <project>:test --output-style=static -- -k <expr>`. The Nx command is `uv run pytest tests/unit`, and the arguments after `--` are appended to it, so `-k` narrows the run. Integration uses `:test:integration` the same way, with `MCM_REQUIRE_LIVE_STACK=1`, so that a missing stack fails instead of skipping. **Check the skip count on every run.**
- Client unit: `pnpm nx run mcm-app:test --output-style=static -- selection-options`.
- Web agent E2E: `pnpm nx run mcm-app:e2e:agents --output-style=static --args=agent-search`, with the stack from `pnpm nx up-agents-prod infrastructure-as-code` and `E2E_REQUIRE_AGENT_STACK=1`. **Rebuild and recreate the gateway and movie-mcp containers first**, and confirm the running container carries the change, for example `docker exec <gateway> grep -c search_collections /app/src/runtime_nodes.py`. A stale image validates old code.
- Android: `maestro test frontend/mcm-app/tests/e2e/mobile/agent-search.yaml` (the documented single-flow exception), on the emulator per `openwiki/runbooks/android-emulator.md`.

---

## Phase 1: Setup

**Purpose**: a worktree that can run every Nx target, and this feature's documentation scope.

- [X] T001 Replace the symlinked `node_modules` in the worktree with a real install. Run `rm node_modules && CI=true pnpm install --frozen-lockfile` in `/home/coder/worktrees/112-cross-collection-search`, checking the main checkout's links stay untouched as described in `docs/runbooks/devcontainer.md`. Then run `uv sync --frozen` in `agents/movie-assistant` and `mcp-servers/movie-mcp`.
  - **Done when**: `pnpm nx show projects | grep -E '^(movie-assistant|movie-mcp|mcm-app)$'` lists all three projects, and `readlink node_modules` prints nothing because it is a real directory.
  - **Observed**: before any change, the main checkout ALREADY had 9 top-level links (`nx`, `prettier`, `@playwright/test`, `@nx/*`, …) and 1,701 hoisted `.pnpm/node_modules` links routed through this worktree's path (the relink trap, from the planning session's run at 02:42). Repaired first with `CI=true pnpm install --frozen-lockfile` in `/workspaces/mcm` (37 s; 0 worktree links after, git state clean). Then the worktree install: `Done in 7m 12.5s`; `readlink node_modules` → empty; main still 0 worktree links; both `uv sync --frozen` OK; `nx show projects` lists movie-assistant, movie-mcp, mcm-app.
- [x] T002 **Doc-impact sweep** (constitution "Documentation"), run while generating this file.
  - **Command, per term**: `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'`
  - **Terms**: `Search another collection`, `search another collection`, `Search a collection`, `search a collection`, `awaiting_scope`, `awaiting_collection`, `CTRL_ANOTHER`, `SCOPE_A_COLLECTION`, `_collection_buttons`, `_scope_buttons`, `SELECTION_VISIBLE_LIMIT`, `render_selection`, `owned + shared`. The one new identifier is `search_collections`; it has no hits and is added by T033.
  - **Hits and what happens to each**:
    - `agents/movie-assistant/README.md:60`: the `search_stage` list names `awaiting_scope`/`awaiting_collection` → **T032**
    - `agents/movie-assistant/README.md:64`: the "Bug 1: … never sums across all" wording now contradicts the feature → **T032**
    - `agents/movie-assistant/README.md:75`: the `render_selection` options shape needs the new `group`/`groups` → **T032**
    - `docs/MCM-Architecture.md:219`: the search row's `""→awaiting_scope→awaiting_collection→awaiting_pick` → **T033**
    - `docs/MCM-Architecture.md:220`: `add_stage` `awaiting_collection` is the curator's own stage, not search's → no change: a different workflow keeps that stage
    - `docs/runbooks/agent-layer.md:99`: `navigate_stage` `awaiting_collection` is the navigator's own stage → no change: a different workflow
    - `docs/runbooks/agent-layer.md:114`: dated 050 incident narrative ("re-offered the search") → no change: history
    - `docs/runbooks/agent-layer.md:202`: the "Used by … search scope" cell, where search scope buttons are retired → **T034**
    - `openwiki/architecture/agent-layer.md:224,262-263,293` and `openwiki/projects/agent-gateway.md:163,183,351`: summaries of `docs/runbooks/agent-layer.md` → refreshed by **T035** after T034 (`:163` is the navigator's `awaiting_collection` and stays)
    - `openwiki/invariants/testing-tiers.md:163`: "`_run_owned` emits `render_selection` on both branches" → no change while T017 keeps that name and that both-branches behaviour; if T017 renames `_run_owned`, update this line in T035
    - `openwiki/gotchas/expo-router-and-transport-traps.md:329`, `openwiki/runbooks/backups.md:261`: transport traps that mention `render_selection` in passing → no change: the behaviour they describe is unaffected
    - No hits for `CTRL_ANOTHER`, `SCOPE_A_COLLECTION`, `_collection_buttons`, `_scope_buttons`, `SELECTION_VISIBLE_LIMIT`, any capitalisation of "search another collection" or "search a collection", or `owned + shared` in `*.md`. The `owned + shared` wording lives in a code docstring and is fixed in T006.
- [X] T003 **Record the test baseline** (feature 108, FR-027). Before the first code task, run `node scripts/backlog.mjs record-tests --spec specs/112-cross-collection-search --point baseline`, and record here the count and the commit it prints. It comments the baseline on proposal #1173. On a non-zero exit (3 credential, 4 authorisation, 5 transport), record the counts and the exit code here, say so, and continue.
  - **Observed**: `test declarations at b9cd9d6: 6466 (nodeTest 2566, jest 2132, playwright 211, pytest 1151, rust 348, maestro 47, rego 9, shell 2)` — `posted on proposal #1173`.

---

## Phase 2: Foundational (blocks every story)

**Purpose**: the one-call search across all collections that every story reads from ([contracts/movie-mcp-search-collections.md](contracts/movie-mcp-search-collections.md)), granted to the search agent only.

**⚠️ CRITICAL**: no user-story work starts until T008 is GREEN.

- [X] T004 [P] Write unit tests for `search_collections` in `mcp-servers/movie-mcp/tests/unit/test_search_collections.py`, using an `httpx.MockTransport` stub of mc-service (unit tier; Test Type Integrity allows it). They should cover:
  1. one entry per collection, with `collectionId`, `name`, `isDefault`, `status`, `items`, `hasMore` (`data-model.md` CollectionSearchResult.*);
  2. `hasMore` true exactly when the page carried a `nextCursor` (CollectionSearchResult.hasMore);
  3. one collection's 500, transport error and timeout each give that entry `status: "unavailable"`, `items: []`, while the others stay `ok` (CollectionSearchResult.status);
  4. with 15 collections, no more than 10 per-collection requests are in flight at once (count concurrent handler entries in the stub);
  5. an empty or 201-character `search` raises the tool's invalid-argument error, and a failing collections listing propagates.
  - **Scenarios covered**: US1-AC1 (every collection searched); edge cases "a collection cannot be read" and "a collection has more matches than the limit"; FR-012, FR-016.
  - **Verify RED**: `pnpm nx run movie-mcp:test --output-style=static -- -k search_collections` → expected: every test failing — `AttributeError: module 'src.tools' has no attribute 'search_collections'`
  - **Observed RED**: `14 failed, 11 deselected` — every one `AttributeError: module 'src.tools' has no attribute 'search_collections'`.
- [X] T005 [P] Write the integration test in `mcp-servers/movie-mcp/tests/integration/test_read_tools.py`, against real mc-service and Keycloak, reusing the seeded-collection and second-user fixtures in `conftest.py`. User A has three collections, with one title in two of them; user B has a collection holding a title A searches for. Assert that:
  - A's `search_collections` returns all three of A's collections;
  - the shared title is present in both of A's entries;
  - no entry ever carries B's collection id or movie;
  - fixtures are torn down in a `finally` block.

  The test imports `src.tools` in-process (as `test_read_tools.py` already does), so its RED can only be seen **before T006 adds the function**. That is why it comes before T006.
  - **Scenarios covered**: US1-AC6 (only the member's own collections), US2-AC1 (the movie in each collection that holds it); FR-015.
  - **Verify RED**: `MCM_REQUIRE_LIVE_STACK=1 pnpm nx run movie-mcp:test:integration --output-style=static -- -k search_collections` → expected: 1 failing — `ImportError: cannot import name 'search_collections' from 'src.tools'`. Make sure it is 0 skipped; a skip means the stack is not up, which is not RED.
  - **Observed RED**: `1 failed, 23 deselected`, 0 skipped — `ImportError: cannot import name 'search_collections' from 'src.tools'`.
  - **Deviation**: movie-mcp's `conftest.py` had no second-user fixture (it lives in movie-assistant's `test_authz_parity.py` / `kc_admin.py`). Ported that provisioning into movie-mcp's conftest as `other_user_token` (throwaway Keycloak member with `mc-user`, deleted in `finally`); conftest now also reads `.env.local` for the service-account secret. `search_collections` is imported inside the test so its RED is one failing test, not a module collection error.
- [X] T006 Implement `search_collections` in `mcp-servers/movie-mcp/src/tools.py`, following [the contract](contracts/movie-mcp-search-collections.md) and research R2. Its result entries carry `data-model.md` CollectionSearchResult.collectionId, CollectionSearchResult.name, CollectionSearchResult.isDefault, CollectionSearchResult.status, CollectionSearchResult.items and CollectionSearchResult.hasMore, and it enforces the `data-model.md` "Validation rules" on `search`. Prerequisites: T004 and T005 verified RED.
  - `list_collections`, then concurrent `list_movies(..., filters={"search": term})` calls under `asyncio.Semaphore(10)`, over the one client passed in;
  - each failure is caught into `status: "unavailable"`, recording the collection id and status code on the current span, never the term or the token;
  - correct the `list_collections` docstring's "owned + shared" to "collections the caller can reach (mc-service DAC)" (research R3).

  Register it in `mcp-servers/movie-mcp/src/server.py` as `@mcp.tool() async def search_collections(search: str)` with `tool_span("search_collections")`, the same way as `list_movies`. Requirement-ID provenance goes in comments only (FR-001, FR-012, FR-016); identifiers stay behavioural.
  - **Verify GREEN**: the T004 command → expected: 0 failures — `N passed`. Then the T005 command → `1 passed`, 0 skipped. Then `pnpm nx run movie-mcp:test --output-style=static` → the whole unit suite still passes.
  - **Observed GREEN**: T004 → `14 passed, 11 deselected`; T005 → `1 passed, 23 deselected`, 0 skipped; `movie-mcp:test` → `25 passed`; `movie-mcp:test:integration` (full, `MCM_REQUIRE_LIVE_STACK=1`) → `24 passed`, 0 skipped; `movie-mcp:lint` → ruff + mypy clean.
- [X] T007 [P] Write the allowlist test in `agents/movie-assistant/tests/unit/test_allowlist.py`:
  - `is_tool_allowed("search", "search_collections")` is True;
  - it is False for `curator`, `navigator`, `query`, `organizer`, `import_collection`, `export_collection` and `supervisor`;
  - `search_collections` is not in `_READ_TOOLS`.
  - **Scenarios covered**: least privilege for the new read (constitution §Agent Security, Per-Agent Tool Allowlists); FR-015.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k search_collections` → expected: 1 failing — `assert False is True` for the `search` grant.
  - **Observed RED**: `1 failed, 8 passed, 1265 deselected` — `test_search_agent_may_call_search_collections`: `AssertionError: assert False is True`.
- [X] T008 Grant the tool in `agents/movie-assistant/src/tools/mcp_tools.py`. Add `_CROSS_COLLECTION_SEARCH_TOOLS = frozenset({"search_collections"})`, with a comment giving the least-privilege reason in the style of `_METADATA_TOOLS`, and set `"search": _READ_TOOLS | _CROSS_COLLECTION_SEARCH_TOOLS`.
  - **Verify GREEN**: the T007 command → `N passed`. Then `pnpm nx run movie-assistant:test --output-style=static -- -k allowlist` → still passes.
  - **Observed GREEN**: T007 command → `9 passed, 1265 deselected`; `-k allowlist` → `43 passed`.

**Checkpoint**: movie-mcp searches every collection in one call, and only the search agent may call it.

---

## Phase 3: User Story 1 - Find a movie anywhere in one search (Priority: P1) 🎯 MVP

**Goal**: one assistant search covers every collection, and results come back grouped by collection in the order preferred → default → alphabetical, each group labelled.

**Independent Test**: a member with three or more collections searches for a movie held only in a non-preferred collection. It is found in that one search, under its collection's name ([quickstart.md](quickstart.md) Scenario 1).

### Tests for User Story 1 (TDD checkpoint format) ⚠️

- [X] T009 [P] [US1] Write node unit tests in `agents/movie-assistant/tests/unit/test_search.py` against the new seam. `build_search_node(list_collections=…, search_collections=…, web_search=…)` with stubs returning `data-model.md` CollectionSearchResult entries. Assert:
  1. a movie held only in a non-preferred collection is returned in one turn, with no further tool call;
  2. every preferred-collection option precedes every other option;
  3. no two groups interleave;
  4. a named collection is the first group, and the others still follow;
  5. preferred, then default, then the rest by `casefold()` name, with ties broken by `collectionId` (`data-model.md` CollectionGroup ordering);
  6. collections with no matches after the post-filter produce no group;
  7. when the preferred collection has no matches and others do, the text says so first;
  8. a `hasMore` group is called out in the text;
  9. an `unavailable` collection is named as missing and the results are called incomplete;
  10. when all collections are unavailable, the text says so and does not say "no matches";
  11. a one-collection member still gets a labelled group;
  12. more than one collection with none resolvable produces groups and no scope question;
  13. the `render_selection` args carry `groups` in display order, and each owned `movie` option carries `group`;
  14. when every collection is `ok` and none matches, the text says that none of the member's collections holds a match, and no group is emitted (FR-014; distinct from item 10, where nothing could be read).
  - **Scenarios covered**: US1-AC1, AC2, AC3, AC5, AC6 (by construction: only the tool's collections), AC7; edge cases "nothing matches in any collection", "preferred collection has no matches", "only one collection", "a collection has no matches", "cannot be read", "more matches than the limit", "asks to search only one collection"; FR-001–FR-005, FR-008, FR-011–FR-014, FR-016.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k "cross_collection"` → expected: every new test failing — `TypeError: build_search_node() got an unexpected keyword argument 'search_collections'`
  - **Observed RED**: `15 failed, 2 passed` — all 15 new tests `TypeError: build_search_node() got an unexpected keyword argument 'search_collections'`; the 2 passes are pre-existing `test_navigator.py` tests whose names contain `cross_collection`.
- [X] T010 [P] [US1] Add a group-ordering resolver case to `agents/movie-assistant/tests/unit/test_resolvers_adversarial.py` and a Hypothesis property to `tests/unit/test_resolvers_properties.py` for the new pure ordering function. Adversarial: names that differ only in case, names with leading articles or punctuation, a default that is also preferred, no default, duplicate names with different ids. Properties: the output is a permutation of the non-empty inputs; when a preferred collection is present it comes first; when the default differs from it, the default comes second; the remainder is sorted.
  - **Scenarios covered**: US1-AC3, US1-AC7; FR-004, FR-005; the template's rule that a new resolver joins the catalogue the moment it is written.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k "collection_group_order"` → expected: failing — `ImportError: cannot import name 'order_collection_groups' from 'src.nodes.search'`
  - **Observed RED**: `9 failed` (8 adversarial + 1 Hypothesis property) — `ImportError: cannot import name 'order_collection_groups' from 'src.nodes.search'`. Imported inside each test so the rest of both catalogues keeps running.
- [X] T011 [P] [US1] Write tests for the `render_selection(options, groups=None)` builder in `agents/movie-assistant/tests/unit/test_generative_ui_tools.py`:
  - `groups` is emitted only when given;
  - `group` is kept only on `movie` options whose key is in `groups`, and dropped otherwise;
  - a call without `groups` is byte-identical to today's output.

  Follow [contracts/render-selection-groups.md](contracts/render-selection-groups.md) "Emitter rules".
  - **Scenarios covered**: US1-AC4 (the collection name reaches the client); FR-006.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k "render_selection and group"` → expected: failing — `TypeError: render_selection() got an unexpected keyword argument 'groups'`
  - **Observed RED**: `7 failed` — the 6 new tests `TypeError: render_selection() got an unexpected keyword argument 'groups'`, plus T009's `…render_selection_carries_groups…`, which the filter also selects.
- [X] T012 [P] [US1] Write client unit tests in `frontend/mcm-app/src/components/agent/selection-options.test.tsx`:
  - a grouped payload renders a `selection-group-<i>` header per group, in order, showing the collection name;
  - a `hasMore` group shows the "More matches than shown" note;
  - each group caps at 5, with its own `selection-more-<i>`;
  - pick testIDs `selection-option-pick-<n>` run across all groups;
  - a grouped pick's accessibility label is `Choose <label> in <collection>`;
  - an ungrouped payload renders exactly as before, so the existing tests are unchanged;
  - `renderSelectionParameters` accepts payloads with and without `group`/`groups`.
  - **Scenarios covered**: US1-AC3, US1-AC4; FR-006, FR-017 (one component for both platforms); SC-002.
  - **Verify RED**: `pnpm nx run mcm-app:test --output-style=static -- selection-options` → expected: the new tests failing — `Unable to find an element by: [data-testid="selection-group-0"]`
  - **Observed RED**: `5 failed, 6 passed` — `Unable to find an element with testID: selection-group-0` (and `-1`, `selection-more-0`), and the accessibility label `Received: "Choose Dune (2021)"`. The schema test passes already (Zod strips unknown keys); the 5 pre-existing tests pass.
- [X] T013 [P] [US1] Write the agent integration test in `agents/movie-assistant/tests/integration/test_search_flow.py`, through the real graph, real movie-mcp and real mc-service. Seed three collections for the test user (the default plus two). Searching for a title held only in a non-default collection, with no current screen, returns that collection's group, labelled, in a single turn. Tear down the seed in `finally`.

  This file builds the graph **in-process** (`build_graph`, with the classifier stubbed), so its RED can only be seen before T017 changes `search.py` and `runtime_nodes.py`. That is why it is written here, with the other US1 tests. It needs T006 deployed in the locally run movie-mcp (the header of `test_search_flow.py` says how to start it).
  - **Scenarios covered**: US1-AC1, US1-AC7; SC-001.
  - **Verify RED**: `MCM_REQUIRE_LIVE_STACK=1 pnpm nx run movie-assistant:test:integration --output-style=static -- -k cross_collection` → expected: 1 failing — the reply says it couldn't find the title, because today's node searches only the default collection. 0 skipped.
  - **Observed RED**: `1 failed, 127 deselected`, 0 skipped — `AssertionError: I couldn't find "Probe112 Zephyr …" in your "t112-def-…" collection.` Seeds three collections and makes one the default with `PATCH {isDefault: true}` (testuser owned none, and new collections are never default).

### Implementation for User Story 1

- [X] T014 [US1] Extend `render_selection` in `agents/movie-assistant/src/tools/generative_ui_tools.py` with `groups: list[dict[str, Any]] | None = None`, following the emitter rules in [the contract](contracts/render-selection-groups.md) (`data-model.md` CollectionGroup.key, CollectionGroup.title, CollectionGroup.hasMore). Prerequisite: T011 verified RED.
  - **Verify GREEN**: the T011 command → `N passed`. Then `pnpm nx run movie-assistant:test --output-style=static -- -k generative_ui` → still passes.
  - **Observed GREEN**: T011 command → `6 passed` for the T011 tests (the 7th selected, T009's `…render_selection_carries_groups…`, went green with T017); `-k generative_ui` → `15 passed`.
- [X] T015 [US1] Implement grouped rendering in `frontend/mcm-app/src/components/agent/selection-options.tsx`, following [contracts/render-selection-groups.md](contracts/render-selection-groups.md) "Rendering rules":
  - add optional `group` and `groups` to `SelectionOption`, `SelectionOptionsProps` and `renderSelectionParameters`;
  - render a design-system `Text` header per group, a per-group `showAll` state, then the ungrouped picks, then the controls;
  - update the file's header comment so it no longer names "Search another collection".

  Prerequisite: T012 verified RED.
  - **Verify GREEN**: the T012 command → 0 failures. Then `pnpm nx run mcm-app:typecheck --output-style=static` and `pnpm nx run mcm-app:lint --output-style=static` → clean.
  - **Observed GREEN**: T012 command → `Tests: 11 passed, 11 total`; `mcm-app:typecheck` → clean; `mcm-app:lint` → `Successfully ran target lint` (0 errors; the 169 warnings are all in other files — `eslint` on both changed files reports none). Prettier formatted the new test block.
- [X] T016 [US1] Add the pure `order_collection_groups(results, preferred_id, default_id)` to `agents/movie-assistant/src/nodes/search.py`, implementing `data-model.md` CollectionGroup ordering. Prerequisite: T010 verified RED.
  - **Verify GREEN**: the T010 command → `N passed`, including the Hypothesis property.
  - **Observed GREEN**: `9 passed` (8 adversarial + the Hypothesis property, 300 examples).
- [X] T017 [US1] Rework the search seam and the fresh-search path (research R4, R5, R9). Prerequisites: T009 and T013 verified RED.

  In `agents/movie-assistant/src/runtime_nodes.py` `_build_search_node`:
  - add an async `search_collections(term)` closure that calls `invoke_tool(agent="search", tool_name="search_collections", arguments={"search": term}, server=movie, …)`, with the same token and limiter arguments as `list_movies`, and returns `read_or_raise(out, dict)["collections"]`;
  - pass it to `build_search_node` in place of `list_movies`;
  - keep `list_collections`, which preferred-collection resolution and the bare "in <name>" peel need.

  In `agents/movie-assistant/src/nodes/search.py`:
  - Replace the `ListMoviesFn` seam with `SearchCollectionsFn`.
  - Keep `_extract_search`, `split_trailing_collection` and `_resolve_scope_collection` unchanged (FR-002).
  - Post-filter each collection's items with `titles_match` (FR-018, unchanged matching).
  - Build `SearchResult` entries with `collectionName` (`data-model.md` SearchResult.collectionName).
  - Order the groups with `order_collection_groups` and drop empty groups.
  - Write the FR-011, FR-012 and FR-016 sentences.
  - Emit `render_selection(options, groups=…)` and set `search_scope` to the preferred collection id or `""` (`data-model.md` search_scope).
  - Keep emitting `render_selection` on both the match and no-match branches, and keep the `_run_owned` name (testing-tiers.md:163).
  - Replace the module docstring's "Collection resolution … else (>1, none) scope buttons" with the new behaviour.
  - **Verify GREEN**:
    - the T009 command → 0 failures;
    - the T013 command → `1 passed`, 0 skipped, then `-k search_flow` → the existing search-flow tests still pass;
    - `pnpm nx run movie-assistant:lint --output-style=static` → clean;
    - `pnpm nx run movie-assistant:test --output-style=static -- -k "search or state_machine or resolvers"` → still passes, apart from the tests T024/T025 replace in US3. List any failing test from a retired stage here, and confirm it is one that US3 rewrites.
  - **Observed GREEN**: T009 → `17 passed` (15 new + 2 navigator); T013 → `1 passed, 127 deselected`, 0 skipped, then `-k search_flow` → `6 passed`, 0 skipped — both against this checkout's movie-mcp run locally on `127.0.0.1:8776` (`MOVIE_MCP_URL`), so the deployed movie-mcp container stays stale for the E2E REDs; `movie-assistant:lint` → ruff + mypy clean; `-k "search or state_machine or resolvers"` → `1 failed, 337 passed, 1 skipped` (the skip is the pre-existing `test_resolvers_properties.py:428` "Identical years" property skip).
  - **The one failing test**: `test_state_machine_transitions.py::test_search_transition[fresh->1-coll-none-resolvable→scope]` — a retired-stage row (the scope question), rewritten by **T024**.
  - **Seam change in old tests**: replacing `list_movies` with `search_collections` broke every test that builds the node with `list_movies=`. They now go through `tests/fixtures/search_stubs.py::search_collections_over`, which wraps each test's per-collection stub, so its fixtures and read recording still mean the same (`test_search.py`, `test_graph.py`, `test_state_machine_transitions.py`, `test_current_screen_contract.py`). One guard pinned exactly the premise T017 changes (T009 item 12): `test_more_than_one_collection_none_resolvable_shows_scope_buttons` was updated at the cause to `…searches_all_without_scope_question`, so it still fails if the scope question returns.
  - **Open item**: a re-pick turn rebuilds the groups from the stored results; `hasMore` is not stored on a SearchResult (data-model.md), so a re-offered group does not repeat the "more than shown" note. The note is still shown on the original results turn.
- [X] T018 [US1] Extend the web E2E in `frontend/mcm-app/tests/e2e/web/agent-search.spec.ts` with `test('one search finds a movie in a non-preferred collection, grouped preferred → default → alphabetical (112 US1)', { tag: '@model-decision' }, …)`:
  - create three collections and their movies through the BFF in the test (the quickstart seed, with unique suffixes);
  - from one collection's screen, search for a title held in two others;
  - assert the `selection-group-<i>` headers in the expected order, with each group's names;
  - clean up with the existing `cleanupOwnedCollections` in `afterEach`.

  Tag it `@model-decision` like its siblings (plan, Agent E2E split).
  - **Scenarios covered**: US1-AC1, AC2, AC3, AC4 (web), AC7; SC-001, SC-002, SC-003, SC-004, SC-008 (web).
  - **Verify RED** (**before rebuilding any image**: E2E runs against the deployed containers, so the stale deployment is what makes RED observable): `E2E_REQUIRE_AGENT_STACK=1 pnpm nx run mcm-app:e2e:agents --output-style=static --args=agent-search` → expected: the new test failing — `locator('[data-testid="selection-group-0"]') … not found`
  - **Observed RED** (stale images, redeployed `--no-build` with `MODEL_PROVIDER=anthropic` because host Ollama was down; gateway and movie-mcp `grep -c search_collections` → 0, no `selection-group-` in the BFF bundle): `1 failed` — `expect(locator).toBeVisible() failed … waiting for locator('[data-testid="selection-options"]').last().locator('[data-testid="selection-group-0"]')`. The stale reply was `I couldn't find "Quasar …" in your "112 Pref …" collection. Want to look elsewhere?` with a "Search another collection" button — only the on-screen collection searched.
  - **Harness notes**: run in `mcr.microsoft.com/playwright:v1.65.1-noble` from a staged named volume (the worktree bind-mount arrives empty), both env files passed, `E2E_REQUIRE_AGENT_STACK=1`. A first attempt failed at `gotoHome` instead: `/home` auto-redirects to a DEFAULT collection (FR-009), so the test now loads home BEFORE making "Zulu" the default, and clears it again in `finally`.
  - **Verify GREEN** (rebuild and recreate the gateway, movie-mcp and app first; confirm the deployed source as in Conventions): the same command → the new test passes, and the existing `agent-search` tests still pass.
  - **Observed GREEN** (R1: agent images rebuilt by `agent-stack.mjs` with `MODEL_PROVIDER=anthropic`, `mcm-bff:latest` rebuilt and `mcm-bff-service-nonsecure` recreated; deployed gateway `grep -c search_collections` → 4, movie-mcp → 2, `selection-group-` present in `/app/runtime/dist`): the whole `agent-search` file → `2 passed, 1 flaky, 1 failed` — the new test failed only on its OWN assertion (`toHaveAttribute('aria-label', …)`: the DS Button renders `accessibilitylabel="Choose Quasar … (2020) in 112 Zulu …"`, a raw attribute, not `aria-label`) after its group-order assertions all passed; the flaky one is the pre-existing "Alpha" `@model-decision` test (180 s model wait on attempt 1, passed on retry). After correcting the attribute name: the new test → `1 passed`. The existing `agent-search` tests: 2 passed + 1 flaky-then-passed on this deployment.
- [X] T019 [US1] Extend the Android flow in `frontend/mcm-app/tests/e2e/mobile/agent-search.yaml` with the same scenario. Use this file, not a new one, so the parity table and T023/T027 keep one target. Seed through the BFF the way the other mobile flows do, then assert the group headers by testID, in order.
  - **Scenarios covered**: US1-AC4 (Android), FR-017; SC-008 (Android).
  - **Verify RED** (**before rebuilding any image**: E2E runs against the deployed containers, so the stale deployment is what makes RED observable; reload the app against it): `maestro test frontend/mcm-app/tests/e2e/mobile/agent-search.yaml` → expected: `Assertion is false: id: selection-group-0 is visible`
  - **Verify GREEN** (after rebuilding the APK or reloading the dev client against the redeployed stack): the same command → the flow passes.
  - **Deviation (operator decision, 2026-12-02)**: not runnable as written here — no `/dev/kvm` and no `maestro` in this sandbox, and `openwiki/runbooks/android-emulator.md` routes assistant-dock flows to CI's `app-e2e` job only; nor can Maestro seed through the BFF (`_setup-fixtures.yaml`: its `http` client lacks the app's session cookie), and the shared fixture holds no title in two collections. Asked; the operator chose **UI-seed, verify in CI**. The flow seeds two uniquely-named collections through the create form and the same title + year into each through the add-movie form (A English, B French — the detail screen's language is the only Metro-less way to tell which copy opened), then asserts the group headers (`selection-group-0/1`, A above B), the two picks, US3's controls and US2's tap. Cleanup deletes each collection by ITS OWN card's delete (`childOf` + `containsDescendants`), `optional`, so it can leak but never delete another card.
  - **RED**: not observable (no local emulator). **GREEN**: the PR's `app-e2e` agent leg (`agent-search` is in `scripts/ci-mobile-agent-flows.sh`); its run id and verdict go in the PR's closing comment (T039).

**Checkpoint**: US1 is fully functional. One search finds a movie anywhere, grouped and labelled on web and Android.

---

## Phase 4: User Story 2 - See every copy of a movie (Priority: P2)

**Goal**: a movie held in N collections appears N times, once under each, and tapping a copy opens that copy.

**Independent Test**: search for a movie held in two collections. It appears twice, once per collection, and tapping each copy opens the copy in that collection ([quickstart.md](quickstart.md) Scenarios 2 and 4).

### Tests for User Story 2 (TDD checkpoint format) ⚠️

- [X] T020 [P] [US2] Write node unit tests in `agents/movie-assistant/tests/unit/test_search.py`:
  - a title in two collections yields two `SearchResult`s, one in each group;
  - their option `value`s are `"<Title> (<Year>) in <Collection>"` and distinct (`data-model.md` SearchResult.value);
  - posting either value in `awaiting_pick` navigates to that copy's `collectionId`/`movieId`;
  - a casefolded, whitespace-padded value still resolves;
  - a typed "Dune" with two same-year copies asks again (never guesses).
  - **Scenarios covered**: US2-AC1, US2-AC2; FR-007; SC-005.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k "duplicate_copies"` → expected: failing. The tapped value navigates to the first copy's collection for both taps: `assert 'col-scifi' == 'col-favorites'`.
  - **Observed RED**: `4 failed, 2 passed` — values `assert ['Dune (2021)', 'Dune (2021)'] == ['Dune (2021) in Favorites', 'Dune (2021) in Sci-Fi']`; tapping the Sci-Fi copy navigated to `{collectionId: 'col-favorites', movieId: 'm-fav'}` (the first copy, for both taps); a typed bare "Dune" NAVIGATED (`'navigate_to_movie' == 'render_selection'`) — a guess. The 2 passes are the one-result-per-group shape that US1 already delivers.
- [X] T021 [P] [US2] Add the duplicate shapes to the adversarial catalogue in `agents/movie-assistant/tests/unit/test_resolvers_adversarial.py`: the same title and year in two collections; collection names that are prefixes of each other ("Sci-Fi" / "Sci-Fi Classics"); a collection name containing " in ". The exact-value pick must resolve to the right copy, and the bare-title fallback must return None.
  - **Scenarios covered**: US2-AC1; the template's code-orchestration resolution coverage.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k "exact_value_pick"` → expected: failing — `ImportError: cannot import name 'resolve_exact_value'`
  - **Observed RED**: `19 failed` — 13 × `ImportError: cannot import name 'resolve_exact_value'`, 6 × `… 'resolve_search_pick'`.
  - **Why `resolve_search_pick`**: research R6 assumes `resolve_option` re-asks when it cannot decide, but for two same-title, same-year copies its exact-title step returns the FIRST copy (a guess — T020's RED shows it). The "bare-title fallback must return None" is therefore a pure search-node function (exact value → `resolve_option` → None when the pick has a same-title, same-year twin in another collection); the shared supervisor `resolve_option` is unchanged.

### Implementation for User Story 2

- [X] T022 [US2] In `agents/movie-assistant/src/nodes/search.py`, implementing `data-model.md` SearchResult.value (unique within one turn's results):
  - set each owned result's and option's `value` to `"<Title> (<Year>) in <Collection>"` (labels unchanged);
  - add the pure `resolve_exact_value(text, results)`, an exact match on the trimmed, casefolded `value`;
  - make the `awaiting_pick` handler try it before `resolve_option` (research R6).

  Prerequisites: T020 and T021 verified RED.
  - **Verify GREEN**: the T020 and T021 commands → 0 failures. Then `pnpm nx run movie-assistant:test --output-style=static -- -k "search or resolvers"` → still passes.
  - **Observed GREEN**: T020 + T021 commands → `25 passed`; `-k "search or resolvers"` → all pass except the T024 transition row; full `movie-assistant:test` → `1 failed, 1327 passed, 1 skipped` (that same T024 row); `movie-assistant:lint` clean; `test:integration -k search_flow` (deployed R1 movie-mcp) → `6 passed`, 0 skipped.
  - **Assertions updated at the cause**: three assertions read the owned button `value` as `"<Title> (<Year>)"` — `test_search.py::test_multiple_matches_show_result_buttons_no_autopick`, and `test_search_flow.py::test_search_single_match_…` / `test_search_multiple_matches_disambiguate`. Each now checks the LABEL for that text and the VALUE for the new `"… in <Collection>"` form, so both still fail if either regresses.
  - **Added**: `resolve_search_pick` (exact value → `resolve_option` → None when the pick has a same-title, same-year twin), used by the `awaiting_pick` handler — see the T021 note.
- [X] T023 [US2] Add a duplicate-copy case to the web E2E in `frontend/mcm-app/tests/e2e/web/agent-search.spec.ts`, as `@model-decision`, reusing T018's seed. Assert that the shared title has one pick under each of two group headers, and that tapping the copy under the second group lands on a URL containing that collection's id. Mirror it in the Android flow from T019.
  - **Scenarios covered**: US2-AC1, US2-AC2; SC-005, SC-008.
  - **Verify RED** (**before rebuilding any image**: E2E runs against the deployed containers, so the stale deployment is what makes RED observable): the T018 and T019 commands → expected: failing — the URL holds the first collection's id, not the second's.
  - **Observed RED (web)** (R1 stack — US1 deployed, US2 not): `1 failed` — `page.waitForURL: Timeout 180000ms exceeded`; the tap on the pick under the SECOND header (`112 Copy B …`) navigated to `/collections/6b0f97bf04db3a4c76342824/movies/…2825`, the FIRST collection's copy (`112 Copy A`, created first). Both group headers and both picks rendered (US1). Android: see T019.
  - **Verify GREEN** (after redeploying): the same commands → pass.
  - **Observed GREEN (web)** (R2: US1 + US2 rebuilt and redeployed; gateway `grep -c resolve_search_pick` → 2): the US2 test → passed — the tap under the second header opened `/collections/<second id>/movies/…`. Same run: the other `agent-search` tests 2 passed (cancel; US2) + 1 flaky (the pre-existing "Alpha" test, empty dock on attempt 1 — the send never registered, before any search — passed on retry; the same first-test-of-the-run flake as on R1), and the two tests carrying T027's new assertions failed as T027's RED. Android: see T019.
  - **Android half**: in the same `agent-search.yaml` 112 section as T019 — see T019's deviation note; GREEN from the PR's `app-e2e` run.

**Checkpoint**: US1 and US2 both work independently.

---

## Phase 5: User Story 3 - Simpler follow-up options (Priority: P3)

**Goal**: "Search another collection" is never offered. "Search the web" is offered with every search and behaves as today.

**Independent Test**: one search that matches and one that does not. Both offer "Search the web" and not "Search another collection" ([quickstart.md](quickstart.md) Scenarios 5 and 8).

### Tests for User Story 3 (TDD checkpoint format) ⚠️

- [X] T024 [P] [US3] Rewrite the spec-derived transition table in `agents/movie-assistant/tests/unit/test_state_machine_transitions.py`, derived from [data-model.md](data-model.md) Transitions, not from the code. Rows:
  - `""` + search → `awaiting_pick`;
  - `awaiting_pick` + owned value → navigate;
  - `awaiting_pick` + "search the web" → web;
  - `awaiting_pick(scope=web)` + "search my collections" → all-collection search;
  - any + "exit search" → reset;
  - legacy `awaiting_scope` / `awaiting_collection` + any text → a fresh search on that text;
  - `awaiting_pick` + typed "search another collection" → all-collection search, never a collection picker.

  Remove the rows for the retired stages.
  - **Scenarios covered**: US3-AC1, AC2, AC3; FR-009, FR-010, FR-013, FR-014.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k state_machine` → expected: the new rows failing. For example, the legacy `awaiting_collection` row gets `search_stage == 'awaiting_collection'` where `''` → fresh was expected.
  - **Observed RED**: `6 failed, 53 passed` — the new rows `legacy-awaiting_scope→fresh-search`, `legacy-awaiting_collection→fresh-search`, `pick(web)-search-my-collections→all-collection-search` and the three `pick-typed-…→all-collection-search` rows (`search another collection`, `another collection`, `a collection`, which got `collection_buttons`). Rows now pin the next `search_stage` where that is the point (`expect_stage`). Removed: the five retired-stage rows (scope-web, scope-collection, collection-pick, collection-no-match, pick-another-collection→collection-buttons); the pre-existing `fresh->1-coll-none-resolvable→scope` row (failing since T017) became `…→all-collection-search`.
- [X] T025 [P] [US3] Write node unit tests in `agents/movie-assistant/tests/unit/test_search.py`:
  - the control options on both the match and no-match branches are exactly `["search the web", "exit search"]`;
  - the web-results controls are `["search my collections", "exit search"]`;
  - "search the web" after an owned search stamps the **preferred** collection as `addCollectionId`, and stamps none when no preferred collection resolved;
  - `CTRL_ANOTHER`, `SCOPE_A_COLLECTION`, `_scope_buttons` and `_collection_buttons` no longer exist (an import-failure assertion).

  Update `tests/unit/test_resolvers_adversarial.py` wherever it drives the retired stages.
  - **Scenarios covered**: US3-AC1, AC2, AC3; FR-009, FR-010, FR-014; SC-006, SC-007.
  - **Verify RED**: `pnpm nx run movie-assistant:test --output-style=static -- -k "follow_up_controls"` → expected: failing — `AssertionError: ['search another collection', 'search the web', 'exit search'] != ['search the web', 'exit search']`
  - **Observed RED**: `8 failed, 2 passed` — `AssertionError: assert ['search another collection', 'search the web', 'exit search'] == ['search the web', 'exit search']` (match and no-match), `['search a collection', 'exit search'] == ['search my collections', 'exit search']` (both web screens), and `CTRL_ANOTHER` / `SCOPE_A_COLLECTION` / `_scope_buttons` / `_collection_buttons should be retired`. The 2 passes are the web add-target tests: US1 already stamps the preferred collection, which these now pin.
  - **Retired-stage tests in `test_search.py`**: `test_single_owned_result_…` now asserts "Search another collection" is ABSENT; `test_web_no_results_…` expects `search my collections`; `test_awaiting_collection_pick_runs_owned_search` became `test_legacy_awaiting_collection_stage_is_a_fresh_search`; removed `test_awaiting_scope_web_branch_…`, `test_awaiting_scope_collection_branch_…`, `test_awaiting_collection_no_match_reprompts` and `test_awaiting_pick_search_another_collection_shows_buttons` (their behaviour is retired; the T024 rows pin the replacement). `test_resolvers_adversarial.py` never drove the retired stages (`grep` for the stage names and constants → no hits), so it needed no change.

### Implementation for User Story 3

- [X] T026 [US3] In `agents/movie-assistant/src/nodes/search.py` (research R8), implementing the `data-model.md` search_stage values and Transitions:
  - delete `CTRL_ANOTHER`, `SCOPE_A_COLLECTION`, `_scope_buttons`, `_collection_buttons` and the `awaiting_scope`/`awaiting_collection` branches;
  - add `SEARCH_MY_COLLECTIONS = "search my collections"`;
  - make `_control_options` return the R8 sets;
  - route "search my collections", "search another collection", "another collection" and "a collection" in `awaiting_pick` to a re-run of the all-collection search;
  - treat a legacy stage as `""`.

  Also check `agents/movie-assistant/src/graph.py` for stage-continuation guards that name the retired stages, and remove those names.

  Prerequisites: T024 and T025 verified RED.
  - **Verify GREEN**: the T024 and T025 commands → 0 failures. Then `pnpm nx run movie-assistant:test --output-style=static` → the whole unit suite passes, including the T017 note's tests.
  - **Observed GREEN**: `-k "state_machine or follow_up_controls"` → `69 passed`; full `movie-assistant:test` → `1335 passed, 1 skipped` (the pre-existing Hypothesis "Identical years" skip), 0 failed — including the T017 note's transition row, now rewritten by T024; `movie-assistant:lint` clean.
  - **`graph.py`**: no stage-continuation guard named the retired SEARCH stages (`stage == "awaiting_collection"` at the add-continuation is the curator's own `add_stage`, unchanged); its `search_stage` comment was updated. The search-continuation guard now also treats an exact posted value (`resolve_exact_value`) as a pick, so a tap on `"… in <Collection>"` that classifies as `add` stays in search (R6).
- [X] T027 [US3] Update the web E2E in `frontend/mcm-app/tests/e2e/web/agent-search.spec.ts`:
  - the existing no-match test also asserts that the controls contain "Search the web" and do not contain "Search another collection";
  - the matching test from T018 asserts the same.

  Mirror these assertions in `frontend/mcm-app/tests/e2e/mobile/agent-search.yaml` with `assertNotVisible: "Search another collection"`.
  - **Scenarios covered**: US3-AC1, US3-AC2, US3-AC3 (the existing web-card tests stay green); SC-006, SC-007.
  - **Verify RED** (**before rebuilding any image**: E2E runs against the deployed containers, so the stale deployment is what makes RED observable): the T018 and T019 commands → expected: failing — `expect(locator).toHaveCount(0)` received 1 for "Search another collection".
  - **Observed RED (web)** (R2 stack — US1 + US2, not US3): both the no-match test and the T018 matching test → `expect(locator).toHaveCount(expected) failed … getByText('Search another collection', { exact: true }) Expected: 0 Received: 1`, on both attempts; their `Search the web` count-1 assertions passed. Android: see T019.
  - **Verify GREEN** (after redeploying): the same commands → pass.
  - **Observed GREEN (web)** (R3: all three stories rebuilt and redeployed; gateway `grep -c CTRL_ANOTHER` → 0, `SEARCH_MY_COLLECTIONS` → 3; BFF bundle carries the "More matches than shown" note): the whole `agent-search` file → `4 passed, 1 flaky` — every 112 test passes; the flaky one is again the pre-existing first test of the run ("Alpha", empty dock on attempt 1, passed on retry — seen on R1, R2 and R3 alike).
  - **Android half**: `assertNotVisible: "Search another collection"` and the `Search the web` scroll in `agent-search.yaml`'s 112 section — see T019; GREEN from the PR's `app-e2e` run.

**Checkpoint**: all three stories work independently.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T028 Run the full unit and lint tiers for every touched project, with `--output-style=static`:
  - `movie-mcp:test`, `movie-mcp:lint`
  - `movie-assistant:test`, `movie-assistant:lint` (ruff + mypy)
  - `mcm-app:test`, `mcm-app:lint`, `mcm-app:typecheck`
  - **Done when**: all are green with ≥ 70 % line coverage on the new code (FR coverage per the constitution), and the SC-004 token-leak scan in `movie-assistant:test` passes (`-k leak_scan`).
  - **Observed**: `movie-mcp:test` → `25 passed`; `movie-mcp:lint` → ruff + mypy clean. `movie-assistant:test` → `1335 passed, 1 skipped` (pre-existing Hypothesis skip); `movie-assistant:lint` clean; `-k leak_scan` → `12 passed`. `mcm-app:test` (full, `--maxWorkers=2`) → `Tests: 1 failed, 1837 passed` — the failure was this feature's own `fontSize={13}` tripping `design-system-compliance` R2 (MD3 scale); fixed to 14 and that suite + `selection-options` → `18 passed`; `mcm-app:lint` → 0 errors (169 pre-existing warnings, none in changed files); `mcm-app:typecheck` clean.
  - **Script gates** (`node scripts/preflight.mjs --gates-only`): `scripts/__tests__/mcp-tool-annotations.guard.test.mjs` pinned 15 MCP tools across the three servers — updated at the cause to 16 (movie-mcp's `search_collections`); now `5 pass`. The one other failure is environmental and pre-existing: `GREEN on the real tree: the installed pnpm is the root pin` — this dev container's global pnpm is 12.21.0 against the 12.22.0 pin; untouched by this diff.
  - **Coverage on new code** (`coverage.py` via `uv run --with coverage`, Jest `--coverage`): `src/nodes/search.py` 97 %, `src/tools/generative_ui_tools.py` 100 %, `src/tools/mcp_tools.py` 91 %; movie-mcp `src/tools.py` 68 % for the whole file from unit tests, but **every** line of the new `search_collections` / `_search_one_collection` is covered (missed ranges are the pre-existing writes and reads, covered by the integration suite); `selection-options.tsx` 95 % lines.
- [X] T029 Run both integration tiers with `MCM_REQUIRE_LIVE_STACK=1`: `movie-mcp:test:integration` and `movie-assistant:test:integration`.
  - **Done when**: both pass with 0 skipped. Quote the pass and skip counts here.
  - **Observed** (R3 stack, `MCM_REQUIRE_LIVE_STACK=1`): `movie-mcp:test:integration` → `24 passed`, 0 skipped. `movie-assistant:test:integration -- -m "not golden"` (exactly as app-ci runs it) → `65 passed, 12 skipped, 51 deselected`, 0 failed — every skip is in `_LEGITIMATE_SKIPS` (OpenSearch ×2, the `--profile observability` stack ×4 incl. LangFuse/Vault/otel-lgtm, `ollama not reachable` ×1, and the other allowlisted reasons), none touches search. Without the marker filter, 9 `test_out_of_domain.py` golden-marked live-model tests error with `supervisor model not reachable` (host Ollama is down); CI deselects them here and covers them in guardrails' golden gate (T030 replay passed). Not 0 skipped as the task asks: the 12 are the documented, allowlisted optional-profile skips.
- [X] T030 Run the replay golden gate: `LLM_CASSETTE_MODE=replay pnpm nx run movie-assistant:test:golden --output-style=static`.
  - **Done when**: it passes with no cassette misses. This proves the supervisor's `search` routing is unaffected (no golden changes are expected; research R10).
  - **Done**: `LLM_CASSETTE_MODE=replay … test:golden` → `51 passed, 77 deselected`, 0 failed, 0 skipped — no cassette misses; supervisor `search` routing unaffected.
- [X] T031 Run the performance check (SC-009) from [quickstart.md](quickstart.md): 10 collections of about 50 movies each, 20 searches against a one-collection baseline, measured on the `search` node span.
  - **Done when**: the median difference is ≤ 2 s. Record both medians here. If it is over 2 s, stop and raise research R1's alternative with the operator; do not tune limits.
  - **Observed — PASS, ≤ 2 s**: one-collection median **0.089 s**, ten-collection median **0.373 s**, median difference **0.283 s** (20 timed runs each after one warm-up). Member A = testuser with 10 collections × 50 movies; baseline = a throwaway member with 1 collection × 50 movies; every movie title matched the query (`find Perfq`), so each collection returned a FULL 50-item first page — the heaviest case. Per-run: one collection 0.083–0.102 s; ten collections 0.313–0.415 s.
  - **How measured**: the LangFuse/Tempo `--profile observability` stack is not up here, so the PRODUCTION `search` node (`build_runtime_nodes(cfg)["search"]`) was timed in-process with `time.perf_counter()` around each call — the same work its span brackets — against the R3 movie-mcp container and real mc-service + Keycloak (downscoped tokens). Harness was a temporary, uncommitted integration test; seed and the throwaway user removed in `finally`.
- [X] T032 [P] Update `agents/movie-assistant/README.md`:
  - line 60: the `search_stage` list becomes `""`/`awaiting_pick`;
  - line 64: "never sums across all" becomes the cross-collection grouping (112);
  - line 75: add the optional `group`/`groups` to the `render_selection` shape.
  - **Done when**: the T002 terms `awaiting_scope` and `awaiting_collection` have no hits in this file, and it describes the grouped search.
  - **Done**: `grep -c -E 'awaiting_scope|awaiting_collection' agents/movie-assistant/README.md` → 0; the search bullet describes the grouped cross-collection search, the `render_selection` bullet the optional `group`/`groups`.
- [X] T033 [P] Update `docs/MCM-Architecture.md:219`, the search row, to `""→awaiting_pick` with the cross-collection read. Add `search_collections` wherever the document lists movie-mcp's read tools, and to `mcp-servers/movie-mcp/README.md:15` (the read-tools table, noting "search only" and the concurrency bound of 10).
  - **Done when**: both documents name `search_collections` and neither names the retired stages for search.
  - **Done**: `search_collections` named in `docs/MCM-Architecture.md` (the search row — the document has no list of movie-mcp read tools to extend) and in `mcp-servers/movie-mcp/README.md` (read-tools table: search agent only, concurrency bound of 10); `awaiting_scope` → no hits in the architecture doc.
- [X] T034 [P] Update `docs/runbooks/agent-layer.md:202`: replace "search scope" in the `render_selection` "Used by" cell with "search results grouped by collection (112)", and add the `selection-group-{i}` testID next to the button testIDs.
  - **Done when**: the row names the new testID and no longer claims search scope buttons.
  - **Done**: the row names `selection-group-{i}` (and `selection-more-{i}`) and "search results grouped by collection (112)" instead of "search scope".
- [X] T035 Refresh the openwiki pages whose `resource` changed, in this PR (required `okf` check V17), using the `wiki-refresh` skill:
  - `node scripts/wiki-refresh.mjs --stale`, then for each page `--diff`, edit only what the diff invalidates, then `--record`;
  - expected pages: `openwiki/architecture/agent-layer.md` and `openwiki/projects/agent-gateway.md` (from T034), plus `openwiki/projects/mcp-servers.md`, `openwiki/architecture/system-overview.md` and `openwiki/projects/mc-service.md` (from T033);
  - if T017 renamed `_run_owned`, also fix `openwiki/invariants/testing-tiers.md:163`.
  - **Done when**: `node scripts/wiki-refresh.mjs --stale` lists nothing, and `pnpm nx okf-lint infrastructure-as-code` and `pnpm nx okf-governance infrastructure-as-code` pass.
  - **Done**: `--stale` listed exactly the five expected pages. Body edits where the diff invalidated a statement: `architecture/agent-layer.md` (the `render_selection` row: "search scope" → "search results grouped by collection (112)", plus `selection-group-{i}`), `projects/agent-gateway.md` (the generative-UI sentence's "search scope"), `projects/mcp-servers.md` ("nine tools" → ten, with `search_collections`). Fingerprint-only: `architecture/system-overview.md` and `projects/mc-service.md` (neither describes the search workflow). `--stale` → nothing (exit 0); `okf-lint` and `okf-governance` → `Successfully ran`. `_run_owned` kept its name and both-branches behaviour, so `invariants/testing-tiers.md:163` is unchanged.
- [X] T036 **Close-out re-search**: re-run T002's command for every old identifier (`Search another collection`, `search another collection`, `Search a collection`, `awaiting_scope`, `CTRL_ANOTHER`, `SCOPE_A_COLLECTION`, `_collection_buttons`, `_scope_buttons`, `owned + shared`). Also run `git grep -n -E "CTRL_ANOTHER|SCOPE_A_COLLECTION|_scope_buttons|_collection_buttons|awaiting_scope" -- agents frontend mcp-servers`.
  - **Done when**: every remaining hit in a current-procedure document is fixed or justified here, and the code grep returns nothing.
  - **Docs**: one hit — `agents/movie-assistant/README.md:69` ("… and \"Search another collection\" are retired") — justified: it states the retirement. No other term has a hit outside `specs/`, `docs/proposals/`, `docs/decisions/`.
  - **Code grep — not empty, and each hit is justified**: `src/nodes/search.py:90` `_RETIRED_STAGES = frozenset({"awaiting_scope", "awaiting_collection"})` and its docstring line 16, plus `src/graph.py:93`'s comment — data-model.md requires a checkpoint still holding a retired stage to be treated as a fresh search, so the stage name has to be recognised; `tests/unit/test_search.py:534-536` (exit still works from a legacy stage), `:1267` (the assertion that `CTRL_ANOTHER` / `SCOPE_A_COLLECTION` / `_scope_buttons` / `_collection_buttons` are GONE), `test_state_machine_transitions.py:196-202` (the legacy-stage rows); `tests/unit/test_navigator.py:210` `test_clarify_renders_collection_buttons` is the navigator's own test whose name merely contains `_collection_buttons`. No hit in `frontend/` or `mcp-servers/`.
- [X] T037 Validate every scenario in [quickstart.md](quickstart.md) on web and on Android, with the full web E2E regression (`pnpm nx run mcm-app:e2e --output-style=static`, required for every feature by the feature-validation checklist) against the rebuilt stack.
  - **Done when**: scenarios 1–9 are each ticked here for both platforms, and the web E2E regression is green. Quote the pass and skip counts.
  - **Web E2E regression** (R3 stack + the MD3 font fix rebuilt into `mcm-bff:latest`; Playwright 1.65.1 image, `E2E_AGENT_PRODUCTION=1`, `E2E_REQUIRE_AGENT_STACK=1`, `E2E_TIER` unset = gate + model tiers, 4 workers, 1 retry): `213 passed, 3 flaky, 11 skipped`, **0 failed**. The flaky three are `@model-decision` add / organize / context flows (`agent-add-ownership:182`, `assistant-organize:113`, `assistant-context:124`), each green on retry, none touching search; the 11 skips are the suite's pre-existing credential/profile guards (backups, admin seeding, TMDB seeding …) — none in `agent-search`, whose five tests all ran.
  - **Scenarios (web)** — a temporary, uncommitted spec drove 1, 2, 3 and 8 on the live stack in ONE seeded test (first attempt failed at its first turn with the first-agent-call-of-the-run flake; it passed on retry, then passed clean on a re-run):
    - [x] 1 — on Animation, "find Arrival": one turn, only the Sci-Fi group, the reply names Animation before Sci-Fi (also T018).
    - [x] 2 — on Sci-Fi with Favorites the default: groups Sci-Fi then Favorites, one Dune in each.
    - [x] 3 — "find Dune in <Favorites>" while ON Sci-Fi: Favorites first, Sci-Fi still listed (naming orders, never restricts). The search must be exited first — mid-pick a typed message is a PICK (013 behaviour), and the duplicate guard correctly re-asked.
    - [x] 4 — tapping the copy under the second header opens THAT copy (T023 web).
    - [x] 5 — no match: "Search the web" + "Exit search" only (T027 web, no-match test).
    - [x] 6 — only the member's own collections: two real members, T005 integration (FR-015 is not observable through one user's UI).
    - [x] 7 — evidence per quickstart: T004 (unavailable isolation) + T009 items 9–10.
    - [x] 8 — "Search the web" ran; TMDB returned a single card for the probe title, so the web-results screen with "Search my collections" was not reachable live — that screen and its re-run are pinned by T025 (`…on_web_results_are_my_collections_and_exit`) and T024 (`pick(web)-search-my-collections→all-collection-search`); the preferred-collection add target by T025.
    - [x] 9 — every result under its collection's header, with `Choose <title> in <collection>` (T018 / T023 accessibility-label assertions).
  - **Scenarios (Android)**: the `agent-search.yaml` 112 section covers 1-style grouping, 4, 5 and 9 (headers, duplicate tap by language, controls); it runs only in the PR's `app-e2e` agent leg (operator decision — see T019), so the Android ticks come from that run, recorded in the PR's closing comment.
- [X] T038 **Record the test count** (feature 108, FR-027), after the last code commit and immediately before opening the PR: run `node scripts/backlog.mjs record-tests --spec specs/112-cross-collection-search --point close-out`, and record here the count, the delta since the merge base and the exit code. On a non-zero exit, record the counts and the exit code, say so, and continue.
  - **Observed** (exit 0): `test declarations at 6ff4c10: 6530 (nodeTest 2566, jest 2138, playwright 213, pytest 1207, rust 348, maestro 47, rego 9, shell 2)`; `at the merge base c0f64ad with origin/main: 6466 (+64)` — pytest +56, jest +6, playwright +2; maestro unchanged (the 112 Android steps extend the existing `agent-search` flow). `posted on proposal #1173`.
- [X] T039 **Open the PR** from the real branch: `git push origin HEAD:112-cross-collection-search`, then `node scripts/forge-pr.mjs open`, with a title ending `[Full Feature]` (`docs/runbooks/ci-diagnostics.md`). Tick this task in the branch's LAST commit, and quote the branch, the PR number and that commit's sha. CI evidence (run ids, the `ci-status.mjs` verdict, the merge sha) goes in the PR's closing comment and in proposal #1173's closing comment, posted with `MCM_FORGE_ISSUE_TOKEN`, never in this file.
  - **Opened**: PR **#1176** from the real branch `112-cross-collection-search` (`node scripts/forge-pr.mjs open`, title `feat(112): cross-collection assistant search [Full Feature]`), at head `88a11e4d`; this tick is the branch's last commit, directly on top of it. **Rebased 2026-12-02** onto `origin/main` `6ff8af9d` (operator: pick up main's sast fix — `2158be7b` cross-spawn ≥ 7.1.0, `cd8cf060` the zod / graphql-scalars renewals), which rewrote every sha; the pre-rebase head was `93774314`. **Rebased again 2026-12-02** onto `origin/main` `1086ac8a` (PR #1177: time-boxed infra-image allowlist for cross-spawn CVE-2026-137199 on langfuse-worker / unleash-server, which had reddened the push-event `infra-image-scan`); the head before this rebase was `07d3a869`. This tick is still the last commit. CI evidence goes in the PR's closing comment and #1173's.

---

## Platform Parity Table

| Scenario | Web (Playwright) | Mobile (Maestro) | Status |
|---|---|---|---|
| US1-AC1: a movie in a non-preferred collection is found in one search | agent-search.spec.ts (T018) | agent-search.yaml (T019) | ✅ planned |
| US1-AC2/AC3/AC7: preferred first, no interleaving, default then alphabetical | agent-search.spec.ts (T018) | agent-search.yaml (T019) | ✅ planned |
| US1-AC4: every result shows its collection name | agent-search.spec.ts (T018) | agent-search.yaml (T019) | ✅ planned |
| US1-AC5: a named collection comes first and the others still return | N/A: pinned by unit test T009(4); the E2E adds no signal beyond US1-AC2 because the ordering is pure code | N/A: same | N/A |
| US1-AC6: only the member's own collections | N/A: proven at the boundary by the two-user integration test T005 | N/A: same | N/A |
| US2-AC1/AC2: duplicate shown under each collection, and the tap opens that copy | agent-search.spec.ts (T023) | agent-search.yaml (T023) | ✅ planned |
| US3-AC1/AC2: web offered, "another collection" never offered | agent-search.spec.ts (T027) | agent-search.yaml (T027) | ✅ planned |
| US3-AC3: web search unchanged | agent-search.spec.ts (existing web-card tests) | agent-search.yaml (existing web steps) | ✅ |

---

## Dependencies & Execution Order

### Phase dependencies

- **Setup (T001–T003)**: no dependencies. T003 runs before any code task.
- **Foundational (T004–T008)**: after Setup. **Blocks every story** (the node seam needs `search_collections`).
- **US1 (T009–T019)**: after Foundational.
- **US2 (T020–T023)**: after Foundational. Its unit work (T020–T022) builds on T017's result shape, so in practice it runs after T017; its E2E (T023) reuses T018's seed.
- **US3 (T024–T027)**: after Foundational. T026 edits the same file as T017 and T022 (`search.py`), so run it after them.
- **Polish (T028–T039)**: after the stories you are shipping. T039 is last.

### Within each story

Every test task, including the in-process integration tests (T005, T013), is written and verified RED before the implementation it covers, and that implementation is then verified GREEN. Pure functions (T016) come before the node (T017). E2E tests (T018/T019, T023, T027) verify RED against the still-deployed stack, then GREEN after rebuilding and redeploying.

### Same-file ordering (not parallel)

- `agents/movie-assistant/src/nodes/search.py`: T016 → T017 → T022 → T026
- `agents/movie-assistant/tests/unit/test_search.py`: T009 → T020 → T025
- `frontend/mcm-app/tests/e2e/web/agent-search.spec.ts`: T018 → T023 → T027

---

## Parallel Example: User Story 1

```bash
# After Phase 2, write all five US1 test files at once (different files):
Task: "T009 node unit tests in agents/movie-assistant/tests/unit/test_search.py"
Task: "T010 ordering resolver + property in tests/unit/test_resolvers_adversarial.py / test_resolvers_properties.py"
Task: "T011 render_selection groups test in tests/unit/test_generative_ui_tools.py"
Task: "T012 SelectionOptions grouped rendering in frontend/mcm-app/src/components/agent/selection-options.test.tsx"
Task: "T013 cross-collection integration test in agents/movie-assistant/tests/integration/test_search_flow.py"

# Then, in parallel (different projects):
Task: "T014 render_selection(groups) in agents/movie-assistant/src/tools/generative_ui_tools.py"
Task: "T015 grouped rendering in frontend/mcm-app/src/components/agent/selection-options.tsx"
```

Phase 2 can also run in parallel: T004 and T005 (movie-mcp unit and integration tests) and T007 (agent allowlist) touch different files.

---

## Implementation Strategy

### MVP first (User Story 1 only)

1. Setup, then Foundational (the tool and the allowlist).
2. US1: grouped search across all collections on web and Android.
3. **Stop and validate**: quickstart Scenarios 1, 3, 6, 7 and 9.

US1 alone already answers "do I own this anywhere?". Until US3 lands, the old "Search another collection" control still shows and still opens the single-collection picker, which is redundant but not wrong. Ship US1 by itself only as a `[Partial Feature]` PR.

### Incremental delivery

US1 → US2 (duplicates resolved to the right copy) → US3 (controls simplified) → Polish → one `[Full Feature]` PR. The repository prefers one PR unless a failure would be ambiguous (`openwiki/process/pull-request-batching.md`); all three stories touch the same node, so a single PR is the default.

---

## Completion Checklist

Before marking `112-cross-collection-search` complete, verify every success criterion in [spec.md](spec.md):

- [ ] **SC-001**: one search covers every collection; no second search is needed (T009, T013, T018)
- [ ] **SC-002**: every collection result shows its collection name, on web and Android (T012, T018, T019)
- [ ] **SC-003**: preferred-collection matches come above all others (T009, T018)
- [ ] **SC-004**: other collections are grouped with no interleaving, the default first, then alphabetical (T009, T010, T018)
- [ ] **SC-005**: a movie held in N collections appears exactly N times (T020, T023)
- [ ] **SC-006**: "search another collection" is offered in 0 % of searches (T025, T027)
- [ ] **SC-007**: "search the web" is offered in 100 % of searches (T025, T027)
- [ ] **SC-008**: all of the above on web and Android with three collections and a shared movie (T018, T019, T023, T027, T037)
- [ ] **SC-009**: ≤ 2 s slower than a one-collection search, up to 10 collections (T031)
- [ ] **SC-010**: the member is told whenever a collection has more matches than shown (T004, T009, T012)
- [ ] Platform parity table complete, with no ❌ gaps
- [ ] All test tasks used the TDD checkpoint format (Verify RED confirmed before implementation)
- [ ] `pnpm nx run movie-mcp:test`, `movie-assistant:test`, `mcm-app:test`: unit tests pass (≥ 70 % line coverage on new code), including the token-leak scan
- [ ] `pnpm nx run movie-mcp:test:integration`, `movie-assistant:test:integration`: pass with 0 skipped
- [ ] `LLM_CASSETTE_MODE=replay pnpm nx run movie-assistant:test:golden`: passes, no misses
- [ ] `pnpm nx run movie-mcp:lint`, `movie-assistant:lint`, `mcm-app:lint`, `mcm-app:typecheck`: clean
- [ ] `pnpm nx run mcm-app:e2e:agents --args=agent-search` and `pnpm nx run mcm-app:e2e`: web E2E passes against the rebuilt stack
- [ ] `pnpm nx run mcm-app:e2e:mobile`: mobile E2E passes (mobile flows require a logged-out start between runs)
- [ ] `rtk gain`: > 80 % token compression confirmed (run last; it measures the runs above)

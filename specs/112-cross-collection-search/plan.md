# Implementation Plan: Cross-Collection Assistant Search

**Branch**: `112-cross-collection-search` | **Date**: 2026-12-02 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/112-cross-collection-search/spec.md`

## Summary

One assistant search covers all of the member's collections. Results come back grouped by collection:
1. the preferred collection (named, then current, then default, chosen exactly as today);
2. the default collection;
3. the rest, alphabetically.

Each group is labelled with its collection name and keeps today's per-search limit, saying when it has more. "Search another collection" is retired. "Search the web" stays on every search.

**Approach (research R1):**
- **movie-mcp** gains one read tool, `search_collections(search)`. It lists the caller's collections and runs today's per-collection search concurrently (at most 10 at once), returning `{collectionId, name, isDefault, status, items, hasMore}` per collection. That keeps the search agent at two tool calls per search, inside the gateway's 30-calls-per-minute per-agent limit.
- **The search node** keeps choosing the preferred collection exactly as today. In pure code it:
  - orders and filters the groups;
  - gives each owned result a unique posted value (`"<Title> (<Year>) in <Collection>"`), so a movie held in two collections can be picked unambiguously;
  - names any collection that could not be searched;
  - drops the scope, "another collection" and collection-picker stages.
- **`render_selection`** gains optional `group`/`groups` fields. The universal `SelectionOptions` component renders a header per collection, a per-group 5-button cap with its own "Show N more", and a "more than shown" note.

mc-service does not change.

## Technical Context

**Language/Version**:
- Python ≥ 3.13 (`agents/movie-assistant`, `mcp-servers/movie-mcp`)
- TypeScript / React Native via Expo SDK 56 (`frontend/mcm-app`)

**Primary Dependencies**:
- Already in the agent and MCP layers: LangGraph, `mcp` 2.x (FastMCP server and client), `httpx` (movie-mcp → mc-service).
- Already in the client: CopilotKit `@copilotkit/react-native` (`useFrontendTool`), Zod, `@mcm/design-system`.
- No new dependencies.

**Storage**: N/A. Nothing new is persisted. The search-workflow keys in the agent checkpoint change shape (see [data-model.md](data-model.md)). mc-service's MongoDB is only read, through the existing endpoints.

**Testing**:
- pytest through `movie-assistant:test`, `movie-assistant:test:integration`, `movie-mcp:test` and `movie-mcp:test:integration`;
- Jest through `mcm-app:test`;
- Playwright through `mcm-app:e2e:agents` (`@model-decision`, like the existing search specs);
- Maestro through `mcm-app:e2e:mobile`.

There are no golden-pair changes: the search node is pure code, and the supervisor's `search` label is unchanged.

**Target Platform**: the agent gateway and movie-mcp containers (Linux, Docker Compose locally and Komodo in production); the Expo universal app on web and Android.

**Project Type**: web and mobile app with an AI-agent layer: frontend app + BFF + agent gateway + MCP servers + backend service.

**Performance Goals**: a search across up to 10 collections takes ≤ 2 s longer than today's one-collection search (SC-009). It is achieved by concurrent per-collection reads (R2).

**Constraints**:
- per-agent tool-call limiter of 30 calls per 60 s, unchanged (R1);
- mc-service page size of 50, unchanged (R5);
- results only from the member's own collections, by mc-service DAC with the downscoped token (R3);
- identical behaviour on web and Android, from one component (FR-017).

**Scale/Scope**: members with roughly 1–10 collections (concurrency is bounded at 10 beyond that). It touches:
- 1 new MCP tool;
- 1 agent node and its runtime wiring, plus the allowlist;
- 1 generative-UI tool builder;
- 1 client component;
- 2 E2E flows (web and Android).

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design.*

| Principle | Status | How |
|---|---|---|
| Technology agnosticism (spec vs plan) | ✅ | The spec stays tool-free. Every technical choice is in this plan and research.md. |
| Behaviour-descriptive identifiers | ✅ | `search_collections`, `CollectionGroup`, `group`/`groups`. Requirement IDs appear only in traceability comments. |
| Doc-impact sweep | ✅ | Run at `/speckit-tasks` and recorded in tasks.md T002; its hits are T032–T035, and the close-out re-search is T036. Original scope: Identifiers renamed or removed: `CTRL_ANOTHER`, "Search another collection", `SCOPE_A_COLLECTION`, "Search a collection", `awaiting_scope`, `awaiting_collection`, `_collection_buttons`, `_scope_buttons`. Added: `search_collections`. Sweep `docs/`, `openwiki/`, the READMEs, and the `selection-options.tsx` header comment. |
| Security: deny by default / least privilege | ✅ | The new tool is granted to the `search` agent only, through its own set, not `_READ_TOOLS` ([contract](contracts/movie-mcp-search-collections.md)). |
| Agents never call backends directly | ✅ | Agent → movie-mcp → mc-service REST with the downscoped user token, as today. |
| No domain logic in agents or MCP | ✅ | Matching stays in mc-service, and the article-insensitive post-filter is the existing agent behaviour. movie-mcp composes two existing endpoints with no rules of its own. Group ordering is presentation (R1, R4). |
| Identity propagation / raw tokens never checkpointed | ✅ | Same `invoke_tool` + `acquire_downscoped_token` path. New state fields hold titles and collection names only. |
| Rate limiting (per user, per agent) | ✅ | The limiter is unchanged. Two calls per search keeps its meaning (R1). |
| Prompt-injection defence / output guardrails | ✅ | Tool output passes through the existing `invoke_tool` guardrails. Collection names are already displayed through the same path. |
| HITL for writes | N/A | Read-only feature. |
| Audit logging of agent actions | ✅ | The new tool call is audited by the existing tool-call audit path. A collection that could not be searched is recorded on the tool span with no titles or tokens (R9). |
| AG-UI native / universal generative UI | ✅ | Same `render_selection` tool call, extended compatibly. One React Native component renders web and Android. |
| Additive and non-breaking | ✅ | No mc-service, BFF or route changes. The `render_selection` fields are optional, so older payloads render unchanged. |
| TDD / RED-GREEN checkpoints | ✅ planned | Test tiers in research R10. Each test task gets its own Verify RED/GREEN in tasks.md. |
| Test type integrity | ✅ | movie-mcp unit tests may stub the httpx transport. Integration tests hit real mc-service, movie-mcp and Keycloak. E2E mocks nothing. |
| Agent E2E split (`@gate` / `@model-decision`) | ✅ | Everything after routing is pure code, but reaching the search node depends on the supervisor classifying "find X" as `search`. The new search specs are therefore tagged `@model-decision`, like their siblings in `agent-search.spec.ts`. The grouping and ordering they assert is pinned deterministically by the unit tests. |
| Nx as task runner | ✅ | Every product test, lint and typecheck runs through its Nx target ([quickstart.md](quickstart.md)). |
| Same-PR openwiki refresh | ⏳ at implementation | None of the planned source files is a page's `resource`. `openwiki/projects/mcp-servers.md` and `openwiki/architecture/agent-layer.md` cite `docs/MCM-Architecture.md`, so if the doc-impact sweep edits that document (to list the new tool), refresh both with `wiki-refresh` in the same PR. |

**Post-design re-check**: still passing. Phase 1 added no new service, datastore, dependency or privilege. The one judgement call, composition inside movie-mcp versus domain logic, is written up in research R1 together with the rejected alternatives.

## Project Structure

### Documentation (this feature)

```text
specs/112-cross-collection-search/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0 — R1–R10
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1 — validation scenarios + commands
├── contracts/
│   ├── movie-mcp-search-collections.md
│   └── render-selection-groups.md
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
mcp-servers/movie-mcp/
├── src/tools.py                     # + search_collections (concurrent per-collection search)
├── src/server.py                    # + @mcp.tool search_collections
├── README.md                        # tool list; fix "owned + shared" wording
└── tests/
    ├── unit/                        # + shape, concurrency bound, failure isolation, hasMore
    └── integration/test_read_tools.py   # + two users, three collections, duplicate movie

agents/movie-assistant/
├── src/nodes/search.py              # grouping/ordering, unique values, unavailable notes,
│                                    #   retire scope / another-collection / picker stages
├── src/runtime_nodes.py             # _build_search_node: wire search_collections
├── src/tools/mcp_tools.py           # search-only allowlist entry for search_collections
├── src/tools/generative_ui_tools.py # render_selection(options, groups=None)
└── tests/
    ├── unit/test_search.py          # + US1–US3 behaviours
    ├── unit/test_state_machine_transitions.py, test_resolvers_adversarial.py  # retired stages
    └── integration/test_search_flow.py

frontend/mcm-app/
├── src/components/agent/selection-options.tsx       # group headers, per-group cap, a11y label
├── src/components/agent/selection-options.test.tsx
└── tests/e2e/
    ├── web/agent-search.spec.ts     # SC-008 scenarios (@model-decision)
    └── mobile/agent-search.yaml     # Android parity (FR-017)
```

**Structure Decision**: Use the existing layout. The change lives in one MCP server (`mcp-servers/movie-mcp`), one orchestration project (`agents/movie-assistant`) and the universal Expo app (`frontend/mcm-app`). No new projects, and no changes to `backend/mc-service` or the BFF.

## Complexity Tracking

No constitution violations to justify. The one non-obvious choice, adding a composing read tool to movie-mcp instead of fanning out from the agent or adding an mc-service endpoint, is recorded in [research.md](research.md) R1 with the rejected alternatives.

**How this reads against "Thin Wrappers Over Existing APIs" (MCP Tool Layer).** `search_collections` calls only existing mc-service endpoints, forwards the caller's token unchanged, and adds no matching, filtering, validation of domain data, or ordering. Its only logic is transport: concurrency and per-collection failure isolation. A thin wrapper that composes two reads is still a thin wrapper. If review reads the principle more strictly, the fallback is research R1's mc-service endpoint. That would be a plan change, not a constitution amendment.

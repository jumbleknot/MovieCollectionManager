# Quickstart: validating Cross-Collection Assistant Search

**Feature**: 112-cross-collection-search

Design references: [data-model.md](data-model.md), [contracts/movie-mcp-search-collections.md](contracts/movie-mcp-search-collections.md), [contracts/render-selection-groups.md](contracts/render-selection-groups.md).

## Prerequisites

- A worktree with a real install: `CI=true pnpm install --frozen-lockfile`. Any `pnpm nx` target needs it; a symlinked `node_modules` is not enough.
- The local stack is up (mc-service, Keycloak, movie-mcp, web-api-mcp, agent gateway, BFF). See [docs/runbooks/local-dev.md](../../docs/runbooks/local-dev.md). For the agent E2E container modes see [docs/runbooks/e2e-testing.md](../../docs/runbooks/e2e-testing.md).
- Set `MCM_REQUIRE_LIVE_STACK=1` and `E2E_REQUIRE_AGENT_STACK=1`, so that a missing service fails a run instead of skipping it. Watch the skip count.

**Seed data (SC-008)**: member A has three collections:

| Collection | Default | Movies |
|---|---|---|
| Favorites | yes | Dune (2021) |
| Sci-Fi | no | Dune (2021), Arrival (2016) |
| Animation | no | Up (2009) |

Member B has a collection holding Arrival (2016). It is used for Scenario 6.

## Commands, by tier

```bash
pnpm nx run movie-mcp:test --output-style=static                 # tool unit tests
pnpm nx run movie-mcp:test:integration --output-style=static     # tool vs real mc-service
pnpm nx run movie-assistant:test --output-style=static           # search node unit tests
pnpm nx run movie-assistant:test:integration --output-style=static
pnpm nx run mcm-app:test --output-style=static                   # SelectionOptions
pnpm nx run mcm-app:typecheck --output-style=static
E2E_TIER=gate pnpm nx run mcm-app:e2e:agents --output-style=static   # web, agent-search.spec.ts
pnpm nx run mcm-app:e2e:mobile --output-style=static             # Android, agent-search.yaml
```

Also run the lint targets for all three projects. Run the web E2E regression too, which is required even for changes behind the assistant ([feature-validation checklist](../../openwiki/invariants/feature-validation-checklist.md)).

## Scenarios (web, then Android)

| # | Steps (signed in as A) | Expected |
|---|---|---|
| 1 | On the Animation screen, ask "find Arrival" | One turn lists **Sci-Fi → Arrival (2016)**. First it says Animation had no matches (FR-011). No second search is needed (SC-001). |
| 2 | On the Sci-Fi screen, ask "find Dune" | Groups in this order: **Sci-Fi** (preferred), then **Favorites** (default). Dune appears once in each group (SC-005). |
| 3 | From the home screen, ask "find Dune in Sci-Fi" | Sci-Fi first, then Favorites. Naming a collection orders the results but does not restrict them (FR-013). |
| 4 | Tap Dune under Favorites | The app opens Favorites' copy of Dune, not Sci-Fi's (R6). |
| 5 | Ask "find Nosuchfilm" | It says no collection holds a match. The buttons are **Search the web** and **Exit search** only (FR-014, SC-006/007). |
| 6 | Signed in as A, ask "find Arrival" | Only A's Sci-Fi copy appears. B's collection never does (FR-015). |
| 7 | Not driven by hand: a collection failing mid-search cannot be staged reliably on a live stack. **Evidence**: tasks T004 (movie-mcp marks the failed collection `unavailable`, others unaffected) and T009 items 9–10 (the reply names it and says the results are incomplete). | The turn names the missing collection and says the results may be incomplete (FR-016). |
| 8 | Ask "search the web" after Scenario 1 | TMDB results behave as today. The add target is the preferred collection (Animation). The web screen offers **Search my collections** (R8). |
| 9 | Every result button | It sits under its collection's header, and its accessibility label includes the collection name (SC-002). |

## Performance check (SC-009)

Give member A 10 collections of about 50 movies each. Time 20 searches with a single-collection member, then 20 with member A, using the `search` node's span duration in LangFuse/Tempo. **Expected:** the median per-turn difference is ≤ 2 s. If it is not, record the numbers in this spec folder and revisit research R1's alternative (a cross-collection mc-service endpoint).

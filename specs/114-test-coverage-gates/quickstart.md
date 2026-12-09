# Quickstart: validating Test Coverage Gates

How to prove the feature works. Formats are in [contracts/](contracts/); rationale in [research.md](research.md).
Run in a worktree with its own `CI=true pnpm install --frozen-lockfile` (never a symlinked `node_modules`). Memory rules for
this VM apply: Jest `--maxWorkers=1`, one heavy step at a time, no Docker build alongside a test run.

## 1. The gate proves it can fail (FR-028) — no CI, seconds

```bash
node --test scripts/__tests__/coverage-gate.test.mjs scripts/__tests__/coverage-policy.guard.test.mjs
```

Expected: every failure class in [coverage-check.md](contracts/coverage-check.md#failure-messages-sc-008-actionable-alone) has a
fixture that exits 1 with its message; the pass fixtures (≥80% changed, deletion-only, docs-only, rename-only, raise-due) exit 0;
`fail 0`. Watch the counts: `# pass N`, `# skipped 0`.

## 2. Each project writes LCOV locally

```bash
pnpm nx run design-system:test:coverage --output-style=static          # → coverage/design-system/unit/{lcov.info,manifest.json}
pnpm nx run mcm-app:test:coverage --output-style=static -- --maxWorkers=1
pnpm nx run movie-mcp:test:coverage --output-style=static
pnpm nx run mc-service:test:unit:coverage --output-style=static
LLM_CASSETTE_MODE=replay pnpm nx run movie-assistant:test:golden:coverage --output-style=static
```

Expected: each `lcov.info` has repo-relative `SF:` lines under the project's `measured` globs and none matching `exclude`
(no `*.test.*`, `__mocks__`, `.d.ts`, `tests/`); mc-service `DA` lines stop before each file's `#[cfg(test)] mod`; the mcm-app
unit run reports the same suite count as `nx test mcm-app` (171 at the 2026-12-07 measurement) with 0 runtime-error suites, and
`zod-jitless` passes (V8 provider, R2).

## 3. Determinism (FR-003, SC-014)

Run one in-process tier twice and compare:

```bash
pnpm nx run movie-mcp:test:coverage --skip-nx-cache && A=$(mktemp) && cp coverage/movie-mcp/unit/lcov.info "$A"
pnpm nx run movie-mcp:test:coverage --skip-nx-cache && node scripts/coverage-diff.mjs "$A" coverage/movie-mcp/unit/lcov.info
```

Expected: exit 0 (`DA sets identical`). The container tiers (BFF half, web-api-mcp vs live TMDB) are compared across two CI runs of
the same commit (R12); a difference moves that tier to informational with a `decisions[]` entry.

## 4. End to end on a pull request (US1–US3, US5)

| Scenario | Do | Expect on `app-ci / coverage` |
|---|---|---|
| US1-2 untested change | add a function under `mcp-servers/movie-mcp/src/` with no test | **fail**, lists its lines by file:line |
| US1-3 integration credit | test that function only in `tests/integration/` | **pass**; the lines count as covered |
| US1-5 shell bar | change only `frontend/mcm-app/src/app/(app)/_layout.tsx` | judged at 50%, not 80% |
| US1-7 nothing executable | change only a comment or a doc | changed-lines gate passes |
| US2-2 floor breach | delete a test file so a project drops under its floor | **fail**, states project, floor, measured |
| US2-3 delete covered code | delete a covered function and its test | **pass** |
| US2-5 raise due | (bootstrap PR) a project ≥ floor+2 | pass with `raise due … (to N)` |
| US3-2 missing result | (fixture, §1) — on a real PR: cancel `app-e2e` | **fail**, names project + tier; never green by absence |
| R8 policy | lower a floor without a `decisions[]` entry | **fail** `policy: floor … lowered` |
| US5-1/3 informational | any PR that runs the web E2E gate tier | mcm-app informational + combined figures shown, shell/non-shell split; verdict identical with them removed |
| US5-4 not measured | PR where the E2E tier does not run | `not measured: <reason>`, never 0 |

The PR comment carries all figures (FR-032, FR-041); the run's `coverage` job log has the same text.

## 5. Merge (FR-033, FR-041)

After a `[Full Feature]` merge, the proposal gets an `app-ci/coverage` outcomes comment with each project's gated figure and the
informational rows labelled informational. Check: `node scripts/backlog.mjs show <proposal>`.

## 6. Time budget (SC-009)

Compare the implementing PR's run with the last comparable PR run before it (same jobs selected): per-job duration deltas of
`affected`, `mc-service-checks`, `app-e2e`, plus the whole `coverage` job, summed ≤ 5 min. Record the numbers in tasks.md
(read from existing runs — no extra CI run for measurement).

## 7. Documents (US4)

```bash
grep -rn -i -E '70%|70 %|tarpaulin' README.md docs/ openwiki/ .specify/memory/constitution.md docs/templates/ backend/mc-service/Cargo.toml .devcontainer/
```

Expected: no line states a flat 70% gate or a tarpaulin measurement as current practice (historical spec folders are exempt);
`openwiki/invariants/testing-tiers.md` lists the guard tier; `node scripts/wiki-refresh.mjs --stale` prints nothing.

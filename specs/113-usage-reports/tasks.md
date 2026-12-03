# Tasks: Feature and session usage reports

**Input**: Design documents from `specs/113-usage-reports/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: required (constitution, TDD). Every implementation task follows a test task that was seen
RED.

**Commands used below**

- Store contract (real Postgres + PostgREST + Keycloak):
  `MCM_REQUIRE_LIVE_STACK=1 node infrastructure-as-code/docker/dev-usage/tests/run-integration.mjs`
  (the body of `pnpm nx dev-usage-integration infrastructure-as-code`; CI runs the Nx target). Read the
  pass, fail **and skip** counts. A skip is a failure here.
- Guard: `node --test scripts/__tests__/dev-usage-grafana.guard.test.mjs`
- CLI unit: `node --test scripts/__tests__/cc-usage-report-links.test.mjs`
- All script tests: `node --test scripts/__tests__/*.test.mjs` (the CI glob)

New contract tests go in `infrastructure-as-code/docker/dev-usage/tests/store-contract.test.mjs`
under a `// --- 113 …` banner. They use the existing helpers (`sendBatches`, `turn`, `feat`, `call`,
`getJson`, `psqlFails`) and seed isolated data: features merged in **2031**, unique activity names and
unique branch prefixes (research R5).

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [x] T001 Create `infrastructure-as-code/docker/dev-usage/schema/080-usage-reports.sql` with only its
  header comment (feature 113, idempotent `CREATE OR REPLACE`, views-only rights; the store applies
  it after `070` because schema-init applies every `*.sql` in name order).
  - **Done when**: the store contract run is still green with the empty file (the re-apply test proves
    it changes nothing).

---

## Phase 2: Foundational (blocks US1–US4)

Weights and buckets are read by both reports and the CLI.

- [x] T002 Write contract tests (FR-002, FR-003, FR-005, FR-018, SC-002), covering
  `data-model.md` `v_token_weights.*` and `v_session_buckets.*`:
  - (a) `v_token_weights` returns one row whose ratios equal the latest `token_weights` row. The
    no-row fallback (all 1, source `unweighted (no weight row)`) is asserted by running the view's own
    `SELECT` over an empty weights CTE: the view is defined over a CTE `w` that the test can substitute
    (the shared store always holds a weight row);
  - (b) seed session S with turns on feature A (2 turns), feature B (1 turn), `main` (1 turn) and one
    call with no turn row. `v_session_buckets` gives three rows (A, B, NULL); `turns` are 2/1/1; every
    token column and `weighted_tokens` sums to `v_session_totals` for S; the shares sum to 1 (±0.0001);
  - (c) both views are readable as `usage_reader` (`psqlFails('SELECT 1 FROM usage.v_session_buckets LIMIT 1', 'usage_reader').status === 0`).
  - **Verify RED**: store contract → the new tests fail with `relation "usage.v_token_weights" does not exist` (or PostgREST 404).
- [x] T003 Implement `usage.v_token_weights` and `usage.v_session_buckets` in
  `infrastructure-as-code/docker/dev-usage/schema/080-usage-reports.sql`, per `data-model.md`
  (`v_token_weights.*` incl. the unweighted fallback; `v_session_buckets.*`, with turns counted from
  `usage.turns` and tokens from `v_call_attributed`), with grants to `usage_writer, usage_reader`.
  - **Verify GREEN**: store contract → T002's tests pass, 0 skipped, and the re-apply test is still green.

**Checkpoint**: buckets conserve per session.

---

## Phase 3: User Story 1 — See where a feature's tokens went (P1) 🎯 MVP

**Independent Test**: seed one feature with two sessions, one also on `main`; the feature report's
queries return token types summing to the main table's figure, both sessions, and buckets summing to
the sessions' totals.

- [x] T004 [US1] Write contract tests (US1-AC2, US1-AC3, US1-AC4; FR-002, FR-004, FR-005, FR-006, SC-001),
  covering `data-model.md` `v_feature_token_breakdown.*`, `v_feature_session_breakdown.*` and
  `v_feature_activity_breakdown.*`:
  - (a) feature F (branch prefix unique) worked by S1 (only F) and S2 (F plus `main`). Token breakdown:
    five rows, weighted sums to `v_feature_totals.weighted_tokens` for F, raw per type equals F's columns;
  - (b) session breakdown: two rows; for S2, this + none = `v_session_totals` per token type and
    weighted; Σ `this_weighted` = F's weighted; Σ `this_turns` = F's `turns`;
  - (c) activity breakdown: a row for an activity F never did, with 0; shares sum to 1;
  - (d) one session's part (FR-008): `v_feature_session_token_breakdown` for (F, S2) has five rows
    whose weighted sum equals S2's `this_weighted`; summed over S1 and S2 it equals (a) per type;
    `v_feature_session_activity` for (F, S2) sums to S2's `this_weighted`, and its turns sum to
    S2's `this_turns`.
  - **Verify RED**: store contract → the new tests fail (`relation … does not exist`).
- [x] T005 [US1] Implement `v_feature_token_breakdown`, `v_feature_session_breakdown`,
  `v_feature_activity_breakdown`, `v_feature_session_token_breakdown` and `v_feature_session_activity` in `080-usage-reports.sql` per `data-model.md` (feature
  token rows only over this-feature calls; activity list = every distinct `usage.turns.activity` plus
  `unclassified`; turns from `usage.turns`).
  - **Verify GREEN**: store contract → T004 passes, 0 skipped.
- [x] T006 [P] [US1] Extend `scripts/__tests__/dev-usage-grafana.guard.test.mjs` (FR-001, FR-009, FR-022, FR-031):
  - load all three dashboards and apply the views-only and `dev-usage-store` rules to every panel
    **and every templating query**;
  - mounts: rename the test to "mounts the five files" and assert the five targets;
  - feature report: uid `claude-code-usage-feature`; variables `feature` and `session` (includeAll,
    allValue `all`); `timepicker.hidden`; no `$__timeFilter`; panel titles cover "token types",
    "weights", "sessions", "full usage", "activities", "outcomes"; the sessions table has a link to
    `/d/claude-code-usage-session/` with `var-session`;
  - main dashboard: the **Features and their outcomes** `feature` column links to
    `/d/claude-code-usage-feature/` with `var-feature=${__value.raw}`;
  - no link anywhere contains `://` (relative only, no host).
  - **Verify RED**: guard → fails (`ENOENT … claude-code-usage-feature.json`, mount list mismatch).
- [x] T007 [US1] Extend the store test "every Grafana panel query runs as usage_reader" in
  `store-contract.test.mjs` to read all dashboard files in the folder, run panel **and variable**
  queries, and substitute `$feature` / `${feature}` with a seeded feature id and `$session` /
  `${session}` with `all` and with a seeded session uuid (both runs) (research R7).
  Also time each panel query and assert it runs in under 2 s (plan Performance Goals).
  - **Verify RED**: store contract → fails, because `claude-code-usage-feature.json` does not exist yet
    (the test asserts the feature dashboard file exists; T015 adds the same assertion for the session file).

- [x] T008 [US1] Create `infrastructure-as-code/docker/observability/grafana/dashboards/claude-code-usage-feature.json`
  per `contracts/dashboards.md` (feature report), without the typical table (that is US2), and add its
  read-only mount to `infrastructure-as-code/docker/observability/compose.prod.yaml`. Add the feature
  link override to **Features and their outcomes** in `claude-code-usage.json`.
  - **Verify GREEN**: guard → passes; store contract → T007's panel-SQL test passes for the main and
    feature dashboards. The link to the session report is asserted as a URL string, so it
    does not need the session dashboard to exist yet.
**Checkpoint**: the feature report shows where the tokens went; the main table links to it.

---

## Phase 4: User Story 2 — Judge whether a feature was unusually expensive (P1)

**Independent Test**: six merged spec features in a 2031 window plus one older one; the typical values
for the newest equal hand-computed medians and exclude the older one.

- [x] T009 [US2] Write contract tests (US2-AC1…AC6; FR-010…FR-014, FR-016, SC-006, SC-007), covering
  `data-model.md` `v_feature_ratios.*`, `v_feature_metric_values.*`, `v_feature_typical.*`,
  `v_kind_typical.*` and `feature_typical_for`:
  - (a) ratios: a feature with no task list has `weighted_per_task_done` NULL; with 0 commits,
    `weighted_per_commit` NULL; with no `ci-diagnosis` turns, `ci_diagnosis_share` = 0; rework share
    as in `v_feature_efficiency`;
  - (b) seed spec features G1…G6 merged 2031-03-01…2031-03-06 with weighted totals 10…60 (one call each),
    an unmerged spec feature U, and G0 merged 2030-10-01. `v_feature_typical` for G6, metric
    `weighted_tokens`: n = 6, median 35, p10 15, p90 55 (`percentile_cont`), `enough` true; G0 excluded;
    U excluded from every sample;
  - (c) `weighted_per_task_done`: G1 has no task list, so n = 5 for that metric;
  - (d) G2's values (window ending 2031-03-02) have n = 2, `enough` false; seeding G7 merged 2031-03-10
    does not change G2's row (SC-007);
  - (e) `v_kind_typical` equals `SELECT * FROM usage.feature_typical_for('spec', now())` row by row
    (run as `usage_reader`);
  - (f) `activity:<name>` rows exist for every activity, 0 when absent.
  - **Verify RED**: store contract → the new tests fail (`relation "usage.v_feature_ratios" does not exist`).
- [x] T010 [US2] Implement `v_feature_ratios`, `v_feature_metric_values`,
  `usage.feature_typical_for(kind, window_end)`, `v_feature_typical` and `v_kind_typical` in
  `080-usage-reports.sql` per `data-model.md` and research R1–R3 (`LANGUAGE sql STABLE SECURITY
  INVOKER`; `GRANT EXECUTE` to both roles; `enough = n >= 3`).
  - **Verify GREEN**: store contract → T009 passes, 0 skipped.
- [x] T011 [P] [US2] Extend the guard (FR-015, FR-016):
  - the feature report has a "compared with typical" panel reading `v_feature_typical`, which returns no
    rows unless `$session` is `all`;
  - **Features and their outcomes** selects the five ratio columns from `v_feature_ratios`;
  - "Efficiency by kind" reads `v_kind_typical` and no panel reads `v_feature_efficiency`.
  - **Verify RED**: guard → fails on the three assertions.
- [x] T012 [US2] Add the typical table (and the per-activity typical share column) to
  `claude-code-usage-feature.json`. Add the ratio columns to **Features and their outcomes** and
  replace **Efficiency by kind** in `claude-code-usage.json` per `contracts/dashboards.md` (title adds
  "typical, last 90 days"; per merged PR labelled on `weighted_tokens`).
  - **Verify GREEN**: guard passes; store contract → the panel-SQL test passes for both dashboards.

**Checkpoint**: every compared number has its typical value beside it; the main table ranks features.

---

## Phase 5: User Story 3 — See how one session went (P2)

**Independent Test**: a session split between a feature and `main`; its report's queries return a
feature row and a no-feature row summing to its total, and the feature row links to the feature report
with the session selected.

- [x] T013 [US3] Write contract tests (US3-AC1, US3-AC4; FR-018…FR-021), covering `data-model.md`
  `v_session_token_breakdown.*`, `v_session_activity_breakdown.*`, `v_session_turns.*`,
  `v_session_metric_values.*`, `v_session_typical.*` and `session_typical_for`:
  - (a) the token breakdown sums to `v_session_totals` (weighted and per type);
  - (b) the activity breakdown has 0 rows for absent activities, and shares sum to 1;
  - (c) `v_session_turns` has one row per turn with its feature (NULL on `main`);
  - (d) six sessions with a unique activity started 2031-05-01…06, floor tokens 10…60: for the sixth,
    `floor_tokens` n = 6, median 35, `enough` true; for the fourth, n = 4, `enough` false; a session
    of the same activity started 2031-03-01 (more than 28 days earlier) is excluded.
  - **Verify RED**: store contract → the new tests fail (`relation … does not exist`).
- [x] T014 [US3] Implement `v_session_token_breakdown`, `v_session_activity_breakdown`,
  `v_session_turns`, `v_session_metric_values`, `usage.session_typical_for(activity, window_end)` and
  `v_session_typical` in `080-usage-reports.sql` per `data-model.md` (`enough = n >= 5`; the metric list
  mirrors `v_baseline`).
  - **Verify GREEN**: store contract → T013 passes, 0 skipped.
- [x] T015 [P] [US3] Extend the guard (FR-017, FR-022, FR-023):
  - the session report: uid `claude-code-usage-session`, variable `session`, hidden time picker, titles
    covering "by feature", "compared with typical", "token types", "activities", "turns over time";
  - store contract: the panel-SQL test (T007) also asserts `claude-code-usage-session.json` exists;
  - the "by feature" table links to `/d/claude-code-usage-feature/` with `var-feature=${__value.raw}`
    and `var-session=${session}`;
  - **Verify RED**: guard → fails (`ENOENT … claude-code-usage-session.json`).
- [x] T016 [US3] Create `claude-code-usage-session.json` per `contracts/dashboards.md`, add its mount
  to `compose.prod.yaml`, and make sure the feature report's session link targets it.
  - **Verify GREEN**: guard passes; store contract → the panel-SQL test passes for all three dashboards.

**Checkpoint**: the two reports link to each other in both directions.

---

## Phase 6: User Story 4 — Get the report links from Claude Code (P2)

**Independent Test**: with the address configured, `now` for a session on two features prints the
session link and two feature links, largest first. Without it, one "not configured" line.

- [x] T017 [P] [US4] Write `scripts/__tests__/cc-usage-report-links.test.mjs` (US4-AC1…AC5; FR-024…FR-028)
  against a new pure module `scripts/lib/cc-usage/report-links.mjs`, with an injected bucket reader and
  base `http://grafana.example.test:3000/`:
  - (a) `reportLinks({ base, sessionId, buckets })` gives the session URL and feature URLs in descending
    share, with `var-feature` URL-encoded (`@` → `%40`) and `var-session` set; the trailing `/` is
    trimmed;
  - (b) only no-feature buckets: session URL only;
  - (c) `buckets === null` (store unreachable or not synced): session URL only, with the note
    `feature links appear once this session has synced`;
  - (d) no base: `{ configured: false }`, and `renderReports` gives the single "not configured" line
    naming `MCM_USAGE_GRAFANA_URL` and `docs/runbooks/dev-usage.md`;
  - (e) `renderReports` prints the URLs unredacted (contains `grafana.example.test`), and the rest of
    `now`'s output is still redacted: run `now` through the existing test support with a fixture
    session and assert the reports block;
  - (f) `doctorLines` contains `grafana url: set` or `grafana url: not set` and never the value.
  - **Verify RED**: CLI unit → fails (`Cannot find module …/report-links.mjs`).
- [x] T018 [US4] Implement `scripts/lib/cc-usage/report-links.mjs`, wire it into `now` (reports block, and
  `reports` in `--json`) and `sessions --json` (`session_report_url`) in
  `scripts/lib/cc-usage/query.mjs`, add the doctor line in `scripts/lib/cc-usage/capture.mjs`, and
  update the help text in `scripts/cc-usage.mjs`. Buckets come from `/v_session_buckets?session_id=eq.<id>`
  through the existing store client; `Unreachable` → `buckets = null`.
  - **Verify GREEN**: CLI unit → passes; `node --test scripts/__tests__/*.test.mjs` → no regressions.
- [x] T019 [P] [US4] Add `"MCM_USAGE_GRAFANA_URL": "${localEnv:MCM_USAGE_GRAFANA_URL}"` beside the other
  two `MCM_USAGE_*` URLs in `.devcontainer/devcontainer.json` and `.devcontainer/sandbox/devcontainer.json`
  (comment: topology, never committed, optional). Update the sandbox "eight since feature 105" count to
  nine.
  - **Done when**: both files parse as JSONC and `node --test scripts/__tests__/*devcontainer*.test.mjs` passes and
    `node scripts/check-topology-scrub.mjs` is green.
- [x] T020 [P] [US4] In `.claude/skills/usage/SKILL.md`, under "Which command", say: when answering about
  a session, pass on the `reports` links from `now` verbatim, or say once that the address is not
  configured (FR-029).
  - **Done when**: the skill names the reports block. If an override-registry guard lists the skill,
    it still passes.

**Checkpoint**: a usage answer in Claude Code carries one-click links.

---

## Phase 7: Polish & cross-cutting

- [x] T021 [P] Update `docs/runbooks/dev-usage.md` (FR-033):
  - the two reports and how to reach them;
  - the `MCM_USAGE_GRAFANA_URL` operator step (host env and `~/.mcm-sandbox-env`);
  - the deploy check line now ends with `applying 080-usage-reports.sql`;
  - "Efficiency by kind" now means the median over the last 90 days.
  - **Done when**: the runbook names both dashboards, the setting and the `080` line.
- [x] T022 [P] Mark `v_feature_efficiency` superseded by feature 113's `v_kind_typical` in
  `specs/105-cc-token-usage-capture/data-model.md` (one note in its row).
  - **Done when**: the row says superseded and names `v_kind_typical`.
- [x] T023 Refresh the wiki pages whose `resource` changed: `node scripts/wiki-refresh.mjs --stale`, then
  per page `--diff`, edit, `--record` (expected: `openwiki/runbooks/dev-usage.md`,
  `openwiki/runbooks/devcontainer.md`).
  - **Done when**: `pnpm nx okf-lint infrastructure-as-code` and `pnpm nx okf-governance infrastructure-as-code` pass
    and `--stale` lists nothing.
- [x] T024 Run the tiers the diff touches:
  - `node --test scripts/__tests__/*.test.mjs`;
  - the store contract with `MCM_REQUIRE_LIVE_STACK=1` (0 skipped);
  - `node scripts/check-topology-scrub.mjs`;
  - `pnpm nx run infrastructure-as-code:check-naming --output-style=static`;
  - the okf targets.

  Then push. Watch CI to green (`node scripts/ci-status.mjs`).
  - **Done when**: every touched tier passes locally and CI is green on the PR.

---

## Dependencies & Execution Order

- T001 → T002/T003 (foundational) → US1 (T004–T008, T007 before T008) → US2 (T009–T012).
- US3 (T013–T016) needs T003 and the US1 feature report (for the cross-link), and is independent of US2.
- US4 (T017–T020) needs T003 (buckets) only; it can run in parallel with US1–US3.
- Polish after all stories.
- All SQL lands in one file (`080-usage-reports.sql`), so SQL tasks are sequential. Guard, CLI, devcontainer
  and doc tasks marked [P] touch different files.

## Parallel Example

```text
After T003: US1 SQL (T004/T005) ∥ US4 CLI (T017/T018) ∥ T019 ∥ T020
```

## Implementation Strategy

MVP = Phases 1–3 (feature report reachable from the main table). Then US2 (typical values), US3
(session report + cross-links) and US4 (CLI links). One PR: the stories share one schema file and one
guard, so splitting them would not make a failure easier to place (PR-batching rule).

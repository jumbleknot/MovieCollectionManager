---

description: "Task list for feature 122 — governed feature flags"
---

# Tasks: Governed feature flags

**Input**: Design documents from `specs/122-governed-feature-flags/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: REQUIRED (constitution "Test-Driven Development", NON-NEGOTIABLE). Every test task names its scenarios and carries a **Verify RED**; its paired implementation task carries a **Verify GREEN**. Documentation and config tasks use "Done when". Format: `docs/templates/feature-test-tasks-template.md`.

**Organization**: Tasks are grouped by user story. The **PR order** differs from the phase order; see Implementation Strategy.

**Conventions used below**:

- Every `pnpm nx` command takes `--output-style=static`, so test counts are shown.
- Every `node --test` run is read for its **pass and skip counts**, because a skipped test exits 0.
- Integration runs set `MCM_REQUIRE_LIVE_STACK=1`, so a missing Unleash fails rather than skips.
- All work happens in the worktree `/home/coder/worktrees/122-governed-feature-flags`, after a real
  `CI=true pnpm install --frozen-lockfile`. Never symlink `node_modules` and then install.

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

**Purpose**: Gather the evidence and settle the facts that research.md left as **Verify**, before any code.

- [x] T001 **Doc-impact sweep** (constitution "Documentation").
  - **Terms**:
    - `AGENT_KILL_SWITCH`, `EnvFlags` (retired, research R11);
    - "four production publishes", "**only** published ports", `19040` (the list of published prod ports gains 19050, R5);
    - "never `prod-mcm-bff`", `UNLEASH_API_TOKEN` (the Unleash client token now reaches `prod-mcm-bff` and `prod-mc-service`, R6);
    - `unleash-seed`, `kill-switch`, "feature flag" (scope check).
  - **Command, per term**: `git grep --untracked -n -i -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'`, run 2026-12-23.
  - **Hits and their dispositions**:
    - `agents/movie-assistant/README.md:134,159,167`: `AGENT_KILL_SWITCH` and env-flag fallback text, plus a nonexistent `AGENT_DEGRADE` → T053
    - `docs/runbooks/agent-layer.md:413-419`: Unleash and env-flag fallback text → T053
    - `docs/runbooks/prod-reboot-resilience.md:86,93` ("four (and only)" ports, port table) → T054. Its derived page `openwiki/invariants/published-port-reservation.md:4,38` and `openwiki/invariants/index.md:9` → T054 (wiki refresh)
    - `docs/runbooks/Server-Setup-Runbook.md:881` ("today 19002, 19030, 19040, 19099") → T054
    - `docs/runbooks/prod-control-tower.md:5,26` (consumers of the Control Tower env) and `openwiki/runbooks/prod-control-tower.md:61` ("never `prod-mcm-bff`") → T055
    - `openwiki/projects/infrastructure-stacks.md:278` (`UNLEASH_API_TOKEN` stack wiring) → T055 (wiki refresh after the compose change)
    - `docs/runbooks/spec-kit.md:13,82-91` (override and `LOCAL_EDITS` list) → T037 (new rows for the two template overrides and two skill edits)
    - `docs/runbooks/dev-usage.md` (8 hits for 19040): no change, because they describe port 19040 itself, which is unchanged
    - `docs/runbooks/prod-control-tower.md:67,459,521-538,606,676-704` (`unleash-seed`): no change, because the seed is unchanged and these are dated migration procedures (history)
    - `.specify/memory/constitution.md:276` (feature flags in the environment): no change, because the declared-default reading is recorded in plan.md Complexity Tracking. Line 501 (Unleash for agents) is still true
    - `docs/MCM-Architecture.md:128,192,213`, `docs/MCM-Learnings.md:61`: no change, because the kill-switch responders and Control Tower description still hold
    - `openwiki/gotchas/mc-service-musl-openssl.md:29`: no change, because it is about a Cargo feature, not a runtime flag
- [x] T002 **Record the test baseline** (feature 108, FR-027). Before the first code task, run
  `node scripts/backlog.mjs record-tests --spec specs/122-governed-feature-flags --point baseline` and record here the
  count and the commit it prints. It comments the baseline on proposal #1325. On a non-zero exit (3 credential,
  4 authorisation, 5 transport), record the counts and the exit code here, say so, and continue.
  - **Recorded 2026-12-23**: 7091 test declarations at `7806215` (nodeTest 3085, jest 2172, playwright 214, pytest 1214,
    rust 348, maestro 47, rego 9, shell 2). Posted on proposal #1325, exit 0.
- [x] T003 **Spike: confirm the research facts marked Verify** and write each result into
  `specs/122-governed-feature-flags/research.md` under the decision it affects (R2, R5, R14):
  - (a) Does unleashclient 7 `initialize_client()` block against an unreachable URL, and for how long?
  - (b) Does `unleash-api-client` 0.18 compile in mc-service with `reqwest` 0.12 `default-features = false` and under
    the musl build? If not, the fallback is `unleash-yggdrasil` plus a `reqwest` poller.
  - (c) The Unleash 8.4 admin API paths for project features, per-environment strategies and event search, and whether
    a Viewer personal access token can read them.
  - (d) The Unleash 8 OSS event-log retention (it must keep at least 90 days).
  - (e) `unleash-client` 6.x non-blocking start, and its `bootstrap` and `fallback` APIs.
  - **Done when**: research.md has a dated "Measured" line for each of (a) to (e), and any changed decision is
    reflected in plan.md.
  - (d) also covers the audit properties: confirm the event log is **append-only** (no API deletes or edits an
    event), **written in the same transaction** as the change it records (synchronous), and **unreachable by MCM
    application code** (only the Unleash service writes to `unleash-postgres`). If any property fails, add a task
    under US1 to mirror Unleash events into the `prod-audit` OpenSearch sink, and record that here (analysis H1).
- [x] T063 **Constitution amendment: where flag state, defaults and records live** (analysis C1). Do this before
  T004, in PR 1. The ID is out of sequence, appended by the analysis.
  - The backend stack rule ("All configuration (credentials, feature flags, etc.) must be stored in the environment …
    not in the codebase") conflicts with this plan.
  - Run `/speckit-constitution` to amend `.specify/memory/constitution.md` (a MINOR version, with a Sync Impact
    Report) so that:
    - a feature flag's **state** lives in the flag service, configured through environment variables (URL, token);
    - its **governance record and declared default** live in the repository (`feature-flags/`), because the default
      is a reviewed safety value, not configuration;
    - every other configuration still lives in the environment.
  - Then replace the plan's "⚠️ justified" Constitution Check row and the matching Complexity Tracking row with a
    citation of the amendment.
  - **Done when**: the constitution has the amendment and version bump, and `plan.md` cites it.
  - **Done 2026-12-23**: v2.14.0 adds Common Technology Stack → **Runtime Feature Flags** and narrows the backend
    Configuration bullet. `openwiki/process/constitution.md` was refreshed and recorded. plan.md cites it.

---

## Phase 2: Foundational (blocking prerequisites)

**Purpose**: the flag registry, the generator and the per-language provider seam that every story uses.

**⚠️ CRITICAL**: no user story work starts until this phase is complete.

- [x] T004 [P] Write tests for the record loader and date maths in `scripts/__tests__/feature-flag-records.test.mjs`
  (fixtures under `scripts/__tests__/fixtures/feature-flags/`).
  - It loads every `feature-flags/*.yaml`, validates each against `feature-flags/schema.json`, and exposes
    `overdueStatus(record, today)` returning `none | grace | blocking`.
  - Its fields follow data-model.md `FlagRecord.name`, `FlagRecord.kind`, `FlagRecord.removal`, `FlagRecord.extension`.
  - **Scenarios covered**: FR-016 (record shape); FR-028 (a kill switch is never overdue); FR-034 (grace is 7 days).
  - **Verify RED**: `node --test scripts/__tests__/feature-flag-records.test.mjs` → expected: all failing —
    `Cannot find module '…/scripts/lib/feature-flags/records.mjs'`
- [x] T005 Implement `scripts/lib/feature-flags/records.mjs` and copy
  `specs/122-governed-feature-flags/contracts/flag-record.schema.json` to `feature-flags/schema.json`, with a stub
  `feature-flags/README.md` (filled in by T050).
  - It uses `yaml` and `ajv`, which are already in the workspace, and the UTC calendar date only.
  - Prerequisite: T004 is verified RED.
  - **Verify GREEN**: `node --test scripts/__tests__/feature-flag-records.test.mjs` → expected: 0 failures, 0 skipped.
- [x] T006 [P] Write tests for the generator in `scripts/__tests__/generate-feature-flags.test.mjs`. From fixture
  records it must emit:
  - `frontend/mcm-app/src/utils/feature-flags.generated.ts`
  - `backend/mc-service/src/adapters/feature_flags/registry.rs`
  - `agents/movie-assistant/src/flag_registry.py`

  It emits only flags whose data-model.md `FlagRecord.parts` names that part, with `FlagRecord.default` and
  `FlagRecord.variants`. Each file starts with a "generated by" header, and `--check` exits 1 on drift.
  - Fixture `mcm.test.*` records go to test-support output only (research R13).
  - **Scenarios covered**: FR-010 (declared default per part); FR-016.
  - **Verify RED**: `node --test scripts/__tests__/generate-feature-flags.test.mjs` → expected: all failing —
    `Cannot find module '…/scripts/generate-feature-flags.mjs'`
- [x] T007 Implement `scripts/generate-feature-flags.mjs`, and generate the three (still empty) registries. Exclude the
  generated files from changed-lines coverage in `scripts/coverage-policy.json` and in each tool's own config (Jest
  `collectCoverageFrom`, pytest-cov `omit`, llvm-cov `--ignore-filename-regex`), keeping
  `scripts/__tests__/coverage-policy.guard.test.mjs` green.
  - Prerequisite: T006 is verified RED.
  - **Verify GREEN**: `node --test scripts/__tests__/generate-feature-flags.test.mjs scripts/__tests__/coverage-policy.guard.test.mjs` → expected: 0 failures, 0 skipped.
- [x] T008 [P] Write the TS provider seam tests in `frontend/mcm-app/src/bff-server/feature-flag-provider.test.ts`:
  - `isOn` and `variant` return the generated default when the provider has no answer;
  - `withFlag(FLAG, 'on' | 'off' | { variant })` overrides exactly one flag, and throws on a second override in the same test.
  - **Scenarios covered**: FR-010, FR-022, FR-023.
  - **Verify RED**: `pnpm nx test mcm-app --output-style=static -- src/bff-server/feature-flag-provider.test.ts` → expected: failing — `Cannot find module './feature-flag-provider'`
- [x] T009 Implement the provider interface and in-memory seam in `frontend/mcm-app/src/bff-server/feature-flag-provider.ts`
  (no SDK yet).
  - **Verify GREEN**: the T008 command → expected: 0 failures.
- [x] T010 [P] Write the Rust port tests in a `#[cfg(test)]` block of `backend/mc-service/src/application/feature_flags.rs`.
  They mirror T008: the `FeatureFlags` trait, a fixed provider, and the refusal of a second override.
  - **Verify RED**: `pnpm nx run mc-service:test:unit --output-style=static -- feature_flags` → expected: compile error — `unresolved import`/`cannot find trait FeatureFlags`
- [x] T011 Implement the `FeatureFlags` trait and fixed test provider in
  `backend/mc-service/src/application/feature_flags.rs`, and wire the module. Also wire the generated registry:
  `pub mod feature_flags;` in `src/adapters/mod.rs` and `adapters/feature_flags/mod.rs` declaring `registry`, with
  the Unleash adapter's code in that `mod.rs`. PR 1 leaves the registry unwired, because the coverage gate fails a
  changed file that no coverage result lists, and a file of only `mod` lines is never listed.
  - **Verify GREEN**: the T010 command → expected: 0 failures.
- [x] T012 [P] Write the Python seam tests in `agents/movie-assistant/tests/unit/test_flag_provider_seam.py`. They
  mirror T008, using a `fixed_flag` pytest fixture in `agents/movie-assistant/tests/conftest.py`.
  - **Verify RED**: `pnpm nx test movie-assistant --output-style=static -- tests/unit/test_flag_provider_seam.py` → expected: failing — `fixture 'fixed_flag' not found`
- [x] T013 Implement the `fixed_flag` fixture and a `FlagProvider` protocol with `is_on` and `variant` in
  `agents/movie-assistant/src/flags.py`, alongside the current API (it is replaced in T070).
  - **Verify GREEN**: the T012 command → expected: 0 failures.

**Checkpoint**: records load, the generator emits all three registries, and each language has a one-flag test seam.

---

## Phase 3: User Story 1 — Release a feature without deploying (P1) 🎯 MVP

**Goal**: each server part evaluates flags in process from Unleash, with no blocking and declared defaults. The app
reads its flags from the BFF, and a flagged-off route answers "temporarily unavailable".

**Independent Test**: [quickstart §2](quickstart.md#2-each-part-follows-its-flag-story-1-story-6-against-the-real-local-unleash):
with fixture `mcm.test.*` flags in the local Unleash, each part follows on, off and named-user within 60 s, falls back
to defaults when Unleash is unreachable, and returns the feature-unavailable problem.

### Tests for User Story 1 ⚠️

- [x] T014 [P] [US1] Write the BFF SDK adapter integration test in
  `frontend/mcm-app/tests/integration/feature-flags.integration.test.ts`, against the **real** local `unleash-service`
  with no mocking.
  - Setup creates `mcm.test.bff-release` through the admin API; teardown deletes it.
  - It asserts:
    - off for everyone (US1-AC1);
    - on for one `userId` only (US1-AC2, FR-006);
    - off again within 60 s with no restart (US1-AC3, AC7, FR-004);
    - with `UNLEASH_URL` on a closed port, startup does not wait and the first `isOn` returns the declared default in
      < 200 ms (US1-AC5, FR-010, FR-011);
    - a fixture flag that has a record but does not exist in Unleash returns its declared default (spec edge case:
      "a flag used in code that the flag service does not know").
  - **Verify RED**: `MCM_REQUIRE_LIVE_STACK=1 pnpm nx run mcm-app:test:integration --output-style=static -- tests/integration/feature-flags.integration.test.ts` → expected: failing — `Cannot find module '@/bff-server/feature-flags'`
- [x] T015 [P] [US1] Write the flags route test in `frontend/mcm-app/src/app/bff-api/feature-flags+api.test.ts`
  ([contract](contracts/bff-feature-flags-api.md)). It asserts:
  - only `app` flags are returned;
  - the session `sub` is the `userId`, and an anonymous context is used with no session;
  - there is never a 401;
  - `Cache-Control: no-store`.
  - **Scenarios covered**: US1-AC1, AC2; FR-003.
  - **Verify RED**: `pnpm nx test mcm-app --output-style=static -- 'tests/app/bff-api/feature-flags\+api.test.ts'` → expected: failing — `Could not locate module @/app/bff-api/feature-flags+api`
  - **Done 2026-12-24**: the test lives at `frontend/mcm-app/tests/app/bff-api/feature-flags+api.test.ts`, where the
    other route tests are: a file under `src/app/` is an Expo Router route. Jest reads the path as a regex, so the `+`
    is escaped; unescaped it matches nothing and the suite silently does not run. For an experiment, `on` means the
    caller is IN it (a declared variant was served), and is `false` on the declared default; recorded in the contract
    and the OpenAPI file.
- [x] T016 [P] [US1] Write the feature-unavailable tests:
  - `frontend/mcm-app/src/bff-server/feature-unavailable.test.ts`: a 503 problem whose `type` ends
    `/errors/feature-unavailable`, with no flag name in the body ([contract](contracts/feature-unavailable-problem.md),
    data-model.md §5);
  - `frontend/mcm-app/src/utils/feature-unavailable-message.test.ts`: the type maps to "This feature is temporarily
    unavailable.", by type and not by status, and an mc-service problem passed through maps the same way.
  - **Scenarios covered**: US1-AC8; FR-005.
  - **Verify RED**: `pnpm nx test mcm-app --output-style=static -- src/bff-server/feature-unavailable.test.ts src/utils/unit-tests/feature-unavailable-message.test.ts` → expected: failing — `Could not locate module`
  - The message test is at `src/utils/unit-tests/`, the folder every `src/utils` test uses.
- [x] T017 [P] [US1] Write the `use-feature-flags` hook test in `frontend/mcm-app/src/hooks/use-feature-flags.test.tsx`.
  It asserts:
  - one fetch on mount and one after sign-in, and no polling (FR-003);
  - generated defaults when the request fails (FR-011);
  - `isOn` and `variant` accessors.
  - **Verify RED**: `pnpm nx test mcm-app --output-style=static -- src/hooks/use-feature-flags.test.tsx` → expected: failing — `Cannot find module './use-feature-flags'`
- [x] T018 [P] [US1] Write the mc-service integration test in `backend/mc-service/tests/integration/feature_flags.rs`,
  against the real local Unleash. It covers the T014 scenarios, including the flag Unleash does not know, plus a guarded test-only route returning the 503
  `feature-unavailable` problem when off (US1-AC4, AC7, AC8).
  - **Verify RED**: `MCM_REQUIRE_LIVE_STACK=1 cargo test --manifest-path backend/mc-service/Cargo.toml --test feature_flags` → expected: compile error — `could not find feature_flags in adapters` (the adapter lives in `adapters/feature_flags/mod.rs`, per T011)
  - Not `pnpm nx run mc-service:test:integration -- --test feature_flags`: the integration guard forwards those
    words to libtest as a NAME FILTER, which matches no test, so every binary reports `0 passed … filtered out` and
    the run exits 0 (measured 2026-12-23).
- [x] T019 [P] [US1] Write the assistant singleton integration test in
  `agents/movie-assistant/tests/integration/test_unleash_flags.py` (extend the existing file). It asserts:
  - one client per process (repeated checks create no new client or thread);
  - no wait against an unreachable URL;
  - a change within 60 s (US1-AC4, AC5, AC7).
  - **Verify RED**: `MCM_REQUIRE_LIVE_STACK=1 pnpm nx run movie-assistant:test:integration --output-style=static -- tests/integration/test_unleash_flags.py -k singleton` → expected: failing — `AssertionError: expected 1 UnleashClient instance, got N` (today's per-call construction)

### Implementation for User Story 1

- [x] T020 [US1] **Before T021 to T025** (constitution: API Specification-First), write `api-specs/bff-feature-flags-api.yaml` (OpenAPI 3.0.3) from
  [contracts/bff-feature-flags-api.md](contracts/bff-feature-flags-api.md). Add the `feature-unavailable` 503
  `ProblemDetail` component to `api-specs/mc-service-api.yaml`.
  - **Done when**: both files lint with the repository's existing OpenAPI check and cite feature 122.
  - **Done 2026-12-23**: the repository has no OpenAPI lint check (no Redocly, Spectral or swagger-parser, in CI or the
    workspace). Both files parse as OpenAPI 3.0.3 and every `$ref` resolves (a local YAML walk). The BFF problem base
    is `https://mcm-bff.example/errors/`, mirroring mc-service's reserved `.example` namespace; T023 uses it.
- [x] T021 [US1] Add `unleash-client` 6.x to `frontend/mcm-app/package.json` via pnpm. Implement
  `frontend/mcm-app/src/bff-server/feature-flags.ts`:
  - a singleton started with the server, `refreshInterval` 15 s, never awaited on the request path;
  - context `userId` = the session `sub`, never an email;
  - the generated default as the fallback for every check;
  - SDK logs bridged to `@/bff-server/logger`.
  - Prerequisite: T014 is verified RED.
  - **Verify GREEN**: the T014 command → expected: 0 failures, 0 skipped.
- [x] T022 [US1] Implement `frontend/mcm-app/src/app/bff-api/feature-flags+api.ts`.
  - **Verify GREEN**: the T015 command → expected: 0 failures.
- [x] T023 [US1] Implement `frontend/mcm-app/src/bff-server/feature-unavailable.ts` and
  `frontend/mcm-app/src/utils/feature-unavailable-message.ts`, and wire the message into the app's shared
  request-error path (the axios error handling used by hooks).
  - **Verify GREEN**: the T016 command → expected: 0 failures, and the touched error-path suites still pass.
  - Wired into `getErrorMessage` (`utils/errors.ts`) and `use-movies.ts`'s own `extractErrorMessage`. The fixed
    "Failed to load …" catch blocks in `use-movies.ts` are unchanged: no flag guards those endpoints yet, and the first
    real flag that does changes them.
- [x] T024 [US1] Implement `frontend/mcm-app/src/hooks/use-feature-flags.tsx`, with its provider mounted in the root
  layout.
  - **Verify GREEN**: the T017 command → expected: 0 failures.
- [x] T025 [US1] Add `unleash-api-client` (or the T003-b fallback) to `backend/mc-service/Cargo.toml`. Implement:
  - `backend/mc-service/src/adapters/feature_flags/mod.rs`: a poll task spawned at startup, refreshing every 15 s, and
    in-process evaluation with the `userId` from the validated JWT `sub`;
  - `backend/mc-service/src/api/feature_unavailable.rs`: the RFC 9457 response, using the existing
    `error_handler.rs` base.

  Inject the adapter through the `FeatureFlags` trait (T011). Route the SDK's `log` output through mc-service's
  structured `tracing` subscriber, with levels mapped and no token in any field (constitution: Third-Party Log
  Integration). Prerequisite: T018 is verified RED.
  - **Verify GREEN**: the T018 command → expected: 0 failures. Then `pnpm nx lint mc-service --output-style=static`
    shows 0 clippy warnings.
- [x] T026 [US1] Make `agents/movie-assistant/src/flags.py` a module-level singleton created once at gateway start:
  - non-blocking initialisation (per T003-a);
  - `is_on` and `variant` with the generated default as fallback;
  - a `userId` context from the subject token;
  - unchanged call sites in `kill_switch.py`, `models.py` and `circuit_breaker.py`;
  - the `UnleashClient` stdlib logger bridged to the gateway's structured logger, with levels mapped and no token
    logged (constitution: Third-Party Log Integration).
  - **Verify GREEN**: the T019 command → expected: 0 failures, 0 skipped. Then the T012 suite still passes.
- [x] T027 [US1] Infrastructure:
  - publish `unleash-service` as `19050:4242` in `infrastructure-as-code/docker/observability/compose.prod.yaml`,
    with a reserved-range comment;
  - add `UNLEASH_URL` and `UNLEASH_API_TOKEN` (optional `${VAR}`, never `${VAR:?}`) to
    `infrastructure-as-code/docker/bff/compose.prod.yaml` and `infrastructure-as-code/docker/mc-service/compose.prod.yaml`;
  - add `UNLEASH_API_TOKEN=[[UNLEASH_CLIENT_TOKEN]]` to `prod-mcm-bff` and `prod-mc-service` in
    `infrastructure-as-code/komodo/stacks.toml`;
  - make the local and CI env generation (`scripts/gen-ci-env.mjs` and the local-dev env) give the BFF and mc-service
    the local Unleash URL and client token.
  - **Done when**: `node scripts/check-prod-ci-port-collision.mjs` and `pnpm nx check-no-inline-secrets infrastructure-as-code` pass, and the T014 and T018 suites pass in a fresh
    local stack.
- [x] T028 [US1] Write `docs/runbooks/feature-flags.md`, the operator half:
  - signing in at `http://<prod-host>:19050` with a personal account;
  - release flow: off → on for my `userId` → on for everyone → off;
  - reading the event log (FR-009);
  - rotating the `admin` password;
  - what users see when a flag is switched off.
  - **Done when**: every step in [quickstart §4](quickstart.md#4-operator-path-in-production-after-slice-3) is covered.

**Checkpoint**: US1 integration tiers are green in all four parts against the real local Unleash.

---

## Phase 4: User Story 2 — A flag exists only where warranted, and is fully recorded (P1)

**Goal**: the gate refuses incomplete records, out-of-limit dates, bad extensions, raw flag names, one-state testing,
combinations, and specs or plans without the flag question.

**Independent Test**: [quickstart §1](quickstart.md#1-gate-and-generator-story-2-overdue-check) and
[§5](quickstart.md#5-spec-and-plan-question-fr-014-fr-015).

### Tests for User Story 2 ⚠️

- [x] T029 [P] [US2] Write the gate's record tests in `scripts/__tests__/check-feature-flags.test.mjs` (the
  `record-schema`, `record-consistency`, `removal-limit`, `extension` and `created-immutable` rules of
  [the gate contract](contracts/feature-flags-gate-cli.md)). Fixtures use temporary git repos with a base and a head
  commit, so the base-branch comparisons are real. Each failure must name the rule, the file and the missing field.
  - Rules exercised, from data-model.md: `FlagRecord.reason.guards-against` for `risky-change` (FR-019);
    `FlagRecord.removal` ≤ `created` + 30 (FR-017); `FlagRecord.extension` once only, with a reason, ≤ 60 days (FR-018);
    `FlagRecord.created` immutable, and for a new record within 2 days of the **date of the commit that adds it**
    (never today's date, so a PR left open for a week does not start failing).
  - **Scenarios covered**: US2-AC3, AC4, AC6, AC8, AC9; FR-020.
  - The tests call the library functions with an explicit date, or spawn the CLI with `CI` removed from its
    environment, because `--today` is refused under `CI=true` and this suite runs in CI's script-unit-tests step.
  - **Verify RED**: `node --test --test-name-pattern="record|removal|extension|created" scripts/__tests__/check-feature-flags.test.mjs` → expected: all failing — `Cannot find module '…/scripts/check-feature-flags.mjs'` (node's flags go before the path)
- [x] T030 [P] [US2] Write the gate's code-and-test tests in the same file. Each uses a fixture tree containing TS,
  Rust and Python files, and covers one rule:
  - `generated-drift`;
  - `literal-flag-name`, including `mcm.test.*` outside tests;
  - `unknown-constant`, including a constant whose record has been deleted (a Python reference would otherwise fail
    only at runtime, FR-026);
  - `both-states`, for each part separately;
  - `combination`, with two markers in one test name;
  - `one-flag-per-behaviour`, which warns only.
  - **Scenarios covered**: US2-AC5; FR-016, FR-021 (warning), FR-022, FR-023.
  - **Verify RED**: `node --test --test-name-pattern="drift|literal|constant|both-states|combination|behaviour" scripts/__tests__/check-feature-flags.test.mjs` → expected: all failing — `Cannot find module`
- [x] T031 [P] [US2] Write the `flag-decision` rule tests in the same file
  ([contract](contracts/flag-decision-section.md)). It covers:
  - an added `specs/123-x/spec.md` missing the section, which fails;
  - an unanswered section, which fails;
  - "No — bug fix", which passes;
  - a plan without the "Added for risk" line, which fails;
  - spec 122 and older, which are exempt.
  - **Scenarios covered**: US2-AC1, AC2, AC7; FR-014, FR-015; SC-006.
  - **Verify RED**: `node --test --test-name-pattern="flag-decision" scripts/__tests__/check-feature-flags.test.mjs` → expected: all failing — `Cannot find module`
- [x] T032 [P] [US2] Extend `scripts/__tests__/check-speckit-overrides.test.mjs`: the gate must fail when
  `.specify/templates/overrides/spec-template.md` or `plan-template.md` lacks the `## Feature Flag Decision` section,
  or when the `speckit-specify` or `speckit-plan` skill loses its flag-question marker.
  - **Verify RED**: `node --test scripts/__tests__/check-speckit-overrides.test.mjs` → expected: the new cases fail — `override-missing`/`marker missing`

### Implementation for User Story 2

- [x] T033 [US2] Implement `scripts/check-feature-flags.mjs` and `scripts/lib/feature-flags/usage-scan.mjs`, covering
  every rule but `overdue`, with the CLI, exit codes and refused `--today` under `CI=true` as in
  [the gate contract](contracts/feature-flags-gate-cli.md).
  - Prerequisite: T029 to T031 are verified RED.
  - **Verify GREEN**: `node --test scripts/__tests__/check-feature-flags.test.mjs` → expected: 0 failures, 0 skipped.
    Then `node scripts/check-feature-flags.mjs` on the real tree exits 0.
- [x] T034 [US2] Add a `Feature-flag gate (selftest + scan — feature 122)` step running
  `node scripts/check-feature-flags.mjs` to the required **`guardrails / naming`** job in
  `.forgejo/workflows/guardrails.yml`, beside the Spec Kit override gate.
  - Pass `FLAG_GATE_EVENT`, `FLAG_GATE_PR_AUTHOR` and `FLAG_GATE_PR_HEAD` (used by T042).
  - Set `--base` to `origin/${{ github.base_ref }}` on a PR and to `${{ github.event.before }}` on a push, and give
    the checkout enough history for both.
  - **Done when**: a dispatch-free check, the branch's PR run, shows the step and its summary line. The guardrails
    guard tests (`scripts/__tests__/*guardrails*.test.mjs`, if present) pass.
- [x] T035 [P] [US2] Create `.specify/templates/overrides/spec-template.md` and `.specify/templates/overrides/plan-template.md`
  as forks, with `forked-from` headers, adding the `## Feature Flag Decision` section of
  [contracts/flag-decision-section.md](contracts/flag-decision-section.md).
  - **Done when**: `pwsh -NoProfile -File .specify/scripts/powershell/setup-plan.ps1 -Json` on a scratch branch copies
    the override.
- [x] T036 [P] [US2] Edit `.claude/skills/speckit-specify/SKILL.md` and `.claude/skills/speckit-plan/SKILL.md` (local
  edits) to ask "Does this feature need a flag, and why?" with the four allowed reasons, and to refuse to finish while
  it is unanswered. The plan may add a risk flag with `guards against`.
  - **Done when**: both carry their markers, and Claude Desktop's path is covered, because `proposal-intake` reads this
    same skill (research R15).
- [x] T037 [US2] Register T035 and T036 in `scripts/check-speckit-overrides.mjs` (the overrides list and `LOCAL_EDITS`
  with markers), and record hashes with `node scripts/check-speckit-overrides.mjs --record`. Add their rows to the
  customisation table in `docs/runbooks/spec-kit.md`, which the gate checks names every override and local edit, and
  refresh `openwiki/runbooks/spec-kit.md` with `wiki-refresh` (`--diff`, then `--record`).
  - **Verify GREEN**: `node --test scripts/__tests__/check-speckit-overrides.test.mjs && node scripts/check-speckit-overrides.mjs` → expected: 0 failures, gate passes.

**Checkpoint**: an incomplete record, a one-state test or a spec with no flag answer fails the PR.

---

## Phase 5: User Story 3 — An overdue flag cannot be ignored (P2)

**Goal**: the overdue check warns for 7 days and then fails, except for dependency-bot PRs and pushes to `main`, which
only warn. Daily housekeeping files cleanup items, decision issues and removal items at no cost.

**Independent Test**: quickstart §1 (the overdue fixtures) and [§3](quickstart.md#3-housekeeping-and-the-report-stories-3-and-4).

### Tests for User Story 3 ⚠️

- [x] T038 [P] [US3] Write the `overdue` rule tests in `scripts/__tests__/check-feature-flags.test.mjs`
  ([contract § warn-only](contracts/feature-flags-gate-cli.md#warn-only-contexts-for-overdue); data-model.md
  `FlagRecord.removal` lifecycle). Cases:
  - 3 days overdue: WARN, exit 0;
  - 8 days overdue: FAIL, exit 1;
  - the record deleted, or validly extended, in the same tree: pass;
  - a kill switch 400 days old: silent;
  - `FLAG_GATE_PR_AUTHOR=mcm-renovate` and `FLAG_GATE_PR_HEAD=renovate/digest-pins` at 8 days: WARN, exit 0;
  - a `renovate/` branch with another author: FAIL;
  - `FLAG_GATE_EVENT=push`: WARN;
  - other rules still fail on a Renovate PR;
  - no network needed (FR-035);
  - the message names how to clear the flag, including "extend first" for an urgent fix, and the no-extension path once already extended.
  - **Scenarios covered**: US3-AC5, AC11, AC12, AC13, AC14, AC15; FR-028, FR-034, FR-035; SC-018.
  - **Verify RED**: `node --test --test-name-pattern="overdue" scripts/__tests__/check-feature-flags.test.mjs` → expected: all failing — `AssertionError` (no `overdue` rule yet)
- [x] T039 [P] [US3] Write the `decide()` tests in `scripts/__tests__/feature-flag-housekeeping.test.mjs`, covering
  every row of [the housekeeping decisions](contracts/flag-housekeeping-cli.md#decisions-pure-function-unit-tested-with-fixtures).
  Production states follow data-model.md §2. Item markers and labels follow data-model.md §4.
  - Cases:
    - a fully-on overdue flag produces one cleanup item, and a re-run produces none (AC1, AC6);
    - a partial, off or absent overdue flag produces a decision issue (AC7), and the extend choice is absent once extended (AC10);
    - `flag-decision/remove` produces a removal item (AC8);
    - a flag turned fully on while its decision issue is open produces a cleanup item (AC9);
    - a kill switch produces nothing (AC5);
    - `unknown` produces no action and exit 1.
  - **Scenarios covered**: US3-AC1, AC5 to AC10; FR-024, FR-028 to FR-030; SC-010, SC-015.
  - **Verify RED**: `node --test scripts/__tests__/feature-flag-housekeeping.test.mjs` → expected: all failing — `Cannot find module '…/scripts/feature-flag-housekeeping.mjs'`
- [x] T040 [P] [US3] Write the Unleash state classifier tests in
  `scripts/__tests__/feature-flag-unleash-state.test.mjs`. Recorded admin-API JSON fixtures are captured from the
  local Unleash in T003-c and checked in. Cases map to `on-for-everyone`, `partial`, `off` and `absent`, following
  data-model.md §2.
  - **Verify RED**: `node --test scripts/__tests__/feature-flag-unleash-state.test.mjs` → expected: failing — `Cannot find module '…/scripts/lib/feature-flags/unleash-state.mjs'`
- [x] T041 [P] [US3] Write the live-read integration test in
  `scripts/__tests__/feature-flag-housekeeping.integration.test.mjs`, against the **real** local Unleash. It creates
  `mcm.test.*` flags in each state and asserts the classifier's output. It also toggles one flag and asserts that the
  event-tail read returns that change with its actor and time (US1-AC6, FR-009). It is skipped unless
  `MCM_REQUIRE_LIVE_STACK=1`, and then it must not skip.
  - **Verify RED**: `MCM_REQUIRE_LIVE_STACK=1 node --test scripts/__tests__/feature-flag-housekeeping.integration.test.mjs` → expected: failing — `Cannot find module`
  - **Done 2026-12-24**: written after T043, so it never saw RED; it passed at once (2 tests, 0 skipped with
    `MCM_REQUIRE_LIVE_STACK=1`). T039 and T040 did see RED (`Cannot find module`). The T040 fixtures in
    `scripts/__tests__/fixtures/feature-flags-unleash/` were captured from the local Unleash 8.4 on 2026-12-24.
    Measured: the project feature list carries only `enabled`/`hasStrategies` per environment, so the classifier
    reads each flag's detail; `search/events` needs `from=IS:<date>` (a bare date answers 400).

### Implementation for User Story 3

- [x] T042 [US3] Add the `overdue` rule and its warn-only contexts to `scripts/check-feature-flags.mjs`. Read the bot
  login from `.forgejo/dependency-automerge-policy.json` `accounts.dependencyBot`, never hard-coded. Look up the
  backlog link read-only and best-effort.
  - **Verify GREEN**: the T038 command → expected: 0 failures, 0 skipped.
- [x] T043 [US3] Implement `scripts/lib/feature-flags/unleash-state.mjs`, the read-only admin client and classifier.
  - **Verify GREEN**: the T040 and T041 commands → expected: 0 failures, 0 skipped.
- [x] T044 [US3] Implement `scripts/feature-flag-housekeeping.mjs`:
  - the CLI from the contract, with dry-run the default on dispatch;
  - `decide()`;
  - issue writes through `scripts/backlog.mjs` library functions, with dedupe by the `[flag:<name>]` marker;
  - the per-run token first, and `CI_DIGEST_TOKEN` on 401 or 403.

  Add the labels `feature-flag`, `flag/needs-decision`, `flag-decision/remove` and `report` to `backlog.mjs`'s locally
  resolved label set (data-model.md §4), and create them on the forge.
  - **Verify GREEN**: the T039 command → expected: 0 failures. Then `node --test scripts/__tests__/backlog*.test.mjs`
    still passes.
- [x] T045 [US3] Create `.forgejo/workflows/feature-flag-housekeeping.yml`:
  - triggers: `schedule: '15 5 * * *'`, and `workflow_dispatch` with `report` and `dry-run` inputs;
  - `UNLEASH_HOUSEKEEPING_URL` as an Actions variable and `UNLEASH_HOUSEKEEPING_TOKEN` as a secret;
  - no model credential and no install beyond the scripts' own dependencies;
  - never a required context.

  The workflow must also pass the existing `guardrails / naming` gates:
  - a **failure-digest** step (CI-digest coverage gate, feature 042);
  - action pins served from the digest record (matured-digest coverage gate, feature 121);
  - a pinned `setup-node` matching the repository's Node version (toolchain-consistency gate).

  Add a guard test, `scripts/__tests__/feature-flag-housekeeping-workflow.guard.test.mjs`, asserting there is no
  model or paid-API secret, the cron, and dispatch dry-run by default.
  - **Verify GREEN**: `node --test scripts/__tests__/feature-flag-housekeeping-workflow.guard.test.mjs` → expected: 0 failures.
    Then the CI-digest, matured-digest and toolchain-consistency gates pass locally (their `node scripts/check-*.mjs`
    commands, as run in the `naming` job).
- [x] T046 [US3] Fill in the "clear an overdue flag" half of `docs/runbooks/feature-flags.md`:
  - the grace period;
  - extending: once, with a reason, up to 60 days;
  - the urgent-fix path: extend first;
  - the dependency-update exemption;
  - writing a cleanup PR from a cleanup item: remove the record, the constant, the dead path and the flag-only tests,
    and keep the kept-state tests without a marker (FR-025 to FR-027);
  - the decision-issue choices.
  - **Done when**: every US3 acceptance scenario has a runbook step or rule.
  - **Done 2026-12-24**: also the "Housekeeping and the weekly report" section, the one-off housekeeping-account
    setup and two troubleshooting rows. Two repository gates moved with the new workflow, updated at the cause:
    `registry-retention.yaml` keeps 800 failure bundles (25 workflows × 31 days = 775), and
    `feature-outcomes.config.json` registers the app-e2e live-read step `flag-housekeeping-read`.

**Checkpoint**: an overdue fixture warns and then blocks, Renovate PRs only warn, and housekeeping dry-run prints the
right items.

---

## Phase 6: User Story 4 — See every flag at a glance (P2)

**Goal**: a pinned weekly report of every flag, with mismatches and recent changes.

**Independent Test**: quickstart §3 (report fixtures and a live dispatch with `report: true`).

### Tests for User Story 4 ⚠️

- [x] T047 [P] [US4] Write the report renderer tests in `scripts/__tests__/feature-flag-report.test.mjs`. Rows follow
  data-model.md §6. Cases:
  - one flag of each kind: kind, age, removal and production state (AC1);
  - overdue grace or BLOCKING, with a link to the item (AC2);
  - extension and reason shown (AC3);
  - no records: "No feature flags exist." (AC4);
  - mismatches in both directions;
  - the event-log tail.
  - **Scenarios covered**: US4-AC1 to AC4; FR-031, FR-032; SC-012.
  - **Verify RED**: `node --test scripts/__tests__/feature-flag-report.test.mjs` → expected: failing — `Cannot find module '…/scripts/lib/feature-flags/report.mjs'`

### Implementation for User Story 4

- [x] T048 [US4] Implement `scripts/lib/feature-flags/report.mjs`, and the Monday or `--report` rewrite of the single
  pinned `Feature flag report` issue in `scripts/feature-flag-housekeeping.mjs` (create it on the first run, then
  rewrite its body only).
  - **Verify GREEN**: the T047 command → expected: 0 failures. Then T039 still passes.

**Checkpoint**: a dry-run with `--report` prints the full report.

---

## Phase 7: User Story 5 — Compare two variants (P3)

**Goal**: an experiment flag selects between two variants, sticky per user. The Product Owner picks their own.

**Independent Test**: an integration test with a fixture experiment flag, `mcm.test.experiment`.

### Tests for User Story 5 ⚠️

- [x] T049 [P] [US5] Extend `frontend/mcm-app/tests/integration/feature-flags.integration.test.ts` and
  `backend/mc-service/tests/integration/feature_flags.rs` with an experiment flag. Its two variants follow data-model.md
  `FlagRecord.variants`. It asserts:
  - a strategy constrained to one `userId` gives that user the chosen variant (AC1, FR-008);
  - a 50% split over 1,000 synthetic ids lands within 45% to 55%, with the same variant per id on repeat (AC2, FR-007, SC-004);
  - the route payload carries `variant` (contract).
  - **Scenarios covered**: US5-AC1, AC2; SC-005.
  - **Verify RED**: `MCM_REQUIRE_LIVE_STACK=1 pnpm nx run mcm-app:test:integration --output-style=static -- tests/integration/feature-flags.integration.test.ts -t variant` → expected: failing — `expected variant 'b', received undefined`
  - **Done 2026-12-24**: no RED was possible. `variant()` was already built in every server part by T012, T021 and
    T025 (PRs 2 and 3), so these tests passed against it at once; the route payload's `variant` arrived with T022.
    Measured: Unleash 8.4 refuses a strategy variant with `weightType: fix` unless another is `variable` (400 "There
    must be at least one variable variant"), and the client can see a new flag before its strategy's variants, so
    the split test waits for a served variant, not a known flag (it failed once in a parallel run otherwise).
    mc-service's run is `cargo test --manifest-path backend/mc-service/Cargo.toml --test feature_flags` (see T018).

### Implementation for User Story 5

- [x] T050 [US5] Implement `variant()` end to end:
  - BFF adapter and route (`frontend/mcm-app/src/bff-server/feature-flags.ts`, `feature-flags+api.ts`);
  - the hook (`use-feature-flags.tsx`);
  - mc-service (`adapters/feature_flags/mod.rs`);
  - the assistant (`src/flags.py`).

  Document selecting your own variant in `docs/runbooks/feature-flags.md`, and fill in `feature-flags/README.md`:
  kinds, rules, lifecycle and the marker convention. US5-AC3 (the experiment removal limit) is already covered by T029.
  - **Verify GREEN**: the T049 commands → expected: 0 failures, 0 skipped.

**Checkpoint**: variants work in every server part and in the app payload.

---

## Phase 8: User Story 6 — The assistant's existing flags follow the rules (P3)

**Goal**: `mcm.agent.kill-switch`, `mcm.agent.degrade` and `mcm.agent.frontier-escalation` have records, generated
defaults and both-state tests. The env fallback is retired.

**Independent Test**: `node scripts/check-feature-flags.mjs` reports 3 kill-switch records, 0 failures; the assistant
flag tests run on and off; the report lists all three.

### Tests for User Story 6 ⚠️

- [x] T051 [P] [US6] Rename and extend the assistant flag unit tests:
  - in `agents/movie-assistant/tests/unit/test_flags.py`, `test_graceful_degradation.py` and `test_circuit_breaker.py`,
    each flag gets one `[flag:<name>=on]` and one `[flag:<name>=off]` test, through the `fixed_flag` seam, and none
    sets two flags;
  - in `test_flags.py`, a test that `AGENT_KILL_SWITCH=1` with no Unleash yields the **declared default**
    (FR-010, R11).
  - **Scenarios covered**: US6-AC2, AC4; FR-022, FR-023, FR-033.
  - **Verify RED**: `pnpm nx test movie-assistant --output-style=static -- tests/unit/test_flags.py` → expected: failing — `AssertionError: kill switch engaged by AGENT_KILL_SWITCH; expected declared default off`

### Implementation for User Story 6

- [x] T052 [US6] Add `feature-flags/mcm.agent.kill-switch.yaml`, `mcm.agent.degrade.yaml` and
  `mcm.agent.frontier-escalation.yaml`:
  - kind `kill-switch`, category `operational-kill-switch`, default `off`, parts `[assistant]`, `spec: specs/012-multi-agent-mvp`;
  - `created` set to the date of the commit adding them, which is the migration date and within the gate's 2-day window of
    that commit.

  Fields follow data-model.md `FlagRecord.*`. Regenerate `agents/movie-assistant/src/flag_registry.py`. Make
  `src/flags.py` read its defaults from it, and delete `EnvFlags` and the `AGENT_KILL_SWITCH` path.
  - **Verify GREEN**: the T051 command → expected: 0 failures. Then
    `node scripts/check-feature-flags.mjs` → `3 records (3 kill-switch …) · 0 failures`, and the T019 suite still
    passes.

**Checkpoint**: US6 done. The three flags appear in a housekeeping dry-run report.

---

## Phase 9: Polish & cross-cutting

- [x] T053 [P] Write the doc fixes for the `AGENT_KILL_SWITCH` / env-fallback hits in `agents/movie-assistant/README.md`
  (lines 134, 159, 167; also drop the nonexistent `AGENT_DEGRADE`) and `docs/runbooks/agent-layer.md` (413-419):
  flags come from Unleash, and with no Unleash every flag takes its declared default. Link `docs/runbooks/feature-flags.md`.
  - **Done when**: the T058 re-search shows no current-procedure hit.
- [x] T054 [P] Write the port-list fixes in `docs/runbooks/prod-reboot-resilience.md` (line 86 "four (and only)" → five,
  and a table row for `unleash-service` `19050:4242`) and `docs/runbooks/Server-Setup-Runbook.md:881` (add 19050).
  Refresh `openwiki/invariants/published-port-reservation.md` (its `resource` is prod-reboot-resilience.md) and its
  line in `openwiki/invariants/index.md` with `node scripts/wiki-refresh.mjs --diff` / `--record`.
  - **Done when**: `node scripts/wiki-refresh.mjs --stale` reports nothing.
- [x] T055 [P] Update `docs/runbooks/prod-control-tower.md`: Unleash's client token now also reaches `prod-mcm-bff`
  and `prod-mc-service`, the UI is at 19050, and personal accounts are used. Refresh
  `openwiki/runbooks/prod-control-tower.md` (line 61) and `openwiki/projects/infrastructure-stacks.md` (line 278) for
  the compose and stack changes of T027.
  - **Done when**: `node scripts/wiki-refresh.mjs --stale` reports nothing, and `pnpm nx okf-lint infrastructure-as-code`
    and `pnpm nx okf-governance infrastructure-as-code` pass.
- [x] T056 [P] Add the concept `openwiki/runbooks/feature-flags.md`, citing `docs/runbooks/feature-flags.md`, with
  index entries in `openwiki/runbooks/index.md` and the `AGENTS.md` knowledge index (one line, within the G16 budget).
  - **Done when**: `node scripts/check-openwiki-governance.mjs` passes.
- [x] T057 Run the quickstart end to end (§1 to §3, §5) in the worktree. Then run the full-stack regression
  `E2E_BFF_TARGET=dev-container pnpm nx e2e mcm-app --output-style=static`, after rebuilding the BFF, mc-service and
  the gateway (constitution: Definition of Done includes the web E2E regression).
  - **Done when**: every quickstart command meets its expected outcome, with pass and skip counts quoted, and the E2E
  - **Done 2026-12-24**: in the worktree, with `MCM_REQUIRE_LIVE_STACK=1` and the local Unleash:
    - §1: 62 pass, 0 skipped; the gate reads 3 records, 0 failures; the registries are current;
    - §2: BFF flags 7 pass and route 3 pass, mc-service `feature_flags` 8 pass, assistant `-k flags` 3 pass, 0 skipped;
    - §3: 47 pass, 0 skipped; the housekeeping dry run against the local Unleash exits 0 (3 kill switches, off);
    - §5: `speckit-overrides` passes and both templates carry the section.

    Deviation, operator-accepted: the full web E2E regression was not run locally. It ran, and passed, in the app-e2e
    job of each 122 PR, against the merged stack, and the operator accepted that run in its place.
    suite passes.
- [x] T058 **Close-out re-search**: re-run T001's searches for `AGENT_KILL_SWITCH`, `EnvFlags`, "four production
  publishes", "only** published ports" and "never `prod-mcm-bff`". Every remaining hit in a doc that states current
  procedure is fixed, or justified here.
  - **Done 2026-12-24**: two hits remain, both correct as written. `openwiki/invariants/published-port-reservation.md`
    "five ports only" counts the reservation after 122 added 19050. `docs/runbooks/prod-control-tower.md` "never
    `prod-mcm-bff`" is about the LangFuse secrets, which still never reach the BFF.
- [x] T059 **Record the test count** (feature 108, FR-027). After the last code commit and immediately before opening
  each PR, run `node scripts/backlog.mjs record-tests --spec specs/122-governed-feature-flags --point close-out`.
  Record here the count, the delta since the merge base and the exit code. On a non-zero exit, record them, say so,
  and continue.
  - **PR 5, 2026-12-24**: 7330 test declarations at a3fd551 (nodeTest 3221, jest 2233, playwright 214, pytest 1237,
    rust 367, maestro 47, rego 9, shell 2), +47 since the merge base 1a8afd3. It succeeded and posted on proposal
    #1325 (its exit code was masked by a pipe, so it is not quoted).
  - **Close-out docs PR, 2026-12-24**: 7349 at 7e5e4e6, +0 since the merge base 759d52b (docs only), exit 0, posted on
    proposal #1325.
- [x] T060 **Open the PRs** from real branches (`git push origin HEAD:<branch>`, then `node scripts/forge-pr.mjs open`),
  in the Implementation Strategy order. Every 122 PR is titled `… [Partial Feature]`; the `[Full Feature]` PR is the
  first real flagged feature's, which closes SC-001 and SC-014.
  - Tick this task in the last commit of the final 122 PR, and quote the branch, PR number and commit sha.
  - CI evidence (run ids, the `ci-status.mjs` VERDICT **and** COMBINED state, the merge sha) goes in the PR's closing
    comment and in proposal #1325, never in this file.
  - **Done 2026-12-24**: branch `122-governed-feature-flags`, five `[Partial Feature]` PRs, merged as #1329
    (731b7e4c), #1330 (9ad486cd), #1331 (e0080297), #1332 (51c50e05) and #1333 (c3a86236), then this close-out docs PR.
    The `[Full Feature]` PR stays the first real flagged feature's.
- [x] T061 (after merge) Operator setup in production (`docs/runbooks/feature-flags.md`), with no secret on a command
  line:
  - create the PO's personal Unleash account (Admin) and rotate the `admin` password into a Komodo Variable;
  - create the Viewer user `flag-housekeeping` and its personal access token as the Actions secret
    `UNLEASH_HOUSEKEEPING_TOKEN`, and set the Actions variable `UNLEASH_HOUSEKEEPING_URL`;
  - redeploy `prod-observability`, `prod-mcm-bff` and `prod-mc-service`.
  - **Done when**: quickstart §4 passes in production and the event log shows the PO's account.
  - **Done 2026-12-24**, by the operator, guided step by step. Quickstart §4 passed in production: with the kill switch
    on, the assistant answered "The movie assistant is temporarily unavailable."; off, it answered normally; the event
    log shows both production changes under the PO's personal account. Two corrections, now in the runbook:
    - production's `UNLEASH_CLIENT_TOKEN` was **development**-scoped (the local generator's format), so the first try
      had no effect. A production token was created under **Admin → API access**, set in Komodo, the three stacks
      redeployed and the old token deleted. Measured locally: `INIT_CLIENT_API_TOKENS` creates its token only on an
      empty database, so changing the Variable alone cannot fix it;
    - the new-user form needs an email (it is the sign-in), and a personal token keeps its `user:` prefix.
- [x] T062 (after merge) Dispatch `feature-flag-housekeeping` with `dry-run: true`, then with `report: true, dry-run: false`.
  - **Done when**: the pinned **Feature flag report** issue lists the three `mcm.agent.*` kill switches with
    production state, and no cleanup or decision items were filed.
  - **Done 2026-12-24**: the dry run succeeded with `3 records · 0 open flag items · 0 actions`; the report run, started
    from the web UI because the dispatch script takes one input, wrote the **Feature flag report** (item #1344): the
    three `mcm.agent.*` kill switches, all `off`, no mismatches. No cleanup or decision item was filed.

---

## Platform Parity Table

| Scenario | Web (Playwright) | Mobile (Maestro) | Status |
|---|---|---|---|
| US1-AC1/AC2/AC3: a flagged screen hidden, shown for the PO, hidden again | N/A — 122 adds no user-visible flagged feature (FR-013 forbids a probe flag); the first real flag's both-state rule forces this pair of tests | N/A — same justification | N/A |
| US1-AC8: "temporarily unavailable" after a flag goes off mid-session | N/A — needs a real flagged route; covered now by T016 (unit) and T014/T018 (integration); the first real flag adds the E2E | N/A — same justification | N/A |
| US5-AC1: the PO sees the chosen variant after reload | N/A — no real experiment exists; covered by T049 (integration) | N/A — same justification | N/A |
| US2, US3, US4, US6 scenarios | N/A — repository tooling and server behaviour, not a UI flow | N/A — toolchain/process, not a UI flow | N/A |
| Full-stack regression (no flags change existing screens) | existing `mcm-app` web E2E suite (T057) | existing Maestro flows, unchanged | ✅ |

---

## Dependencies & Execution Order

- **Setup (T001 to T003, then T063)** → **Foundational (T004 to T013)** → the stories.
- **US2 (T029 to T037)** depends only on Foundational, and ships **first**, so every later flag is governed.
- **US6 (T051, T052)** needs US2's gate (T033) and the Python seam (T013). Its T052 needs T026 (singleton).
- **US1 (T014 to T028)** needs Foundational.
- **US5 (T049, T050)** needs US1's adapters.
- **US3 (T038 to T046)** needs US2's gate (T033). T041 and T043 need the local Unleash.
- **US4 (T047, T048)** needs US3's housekeeping script (T044).
- **Polish** follows the stories it documents. T053 follows T052; T054 and T055 follow T027.
- **Within each story**: tests are verified RED, then the implementation is verified GREEN.

## Parallel Opportunities

- Foundational: T004, T006, T008, T010 and T012 are separate files in separate languages.
- US1 tests: T014 to T019 all run in parallel.
- US2 tests: T029 to T031 share one file, so one author writes them in sequence. T032 runs in parallel with them. T035
  and T036 run in parallel.
- US3 tests: T038 (gate file), T039, T040 and T041 run in parallel.
- Polish: T053 to T056 run in parallel.

### Parallel Example: User Story 1

```bash
Task: "BFF SDK integration test in frontend/mcm-app/tests/integration/feature-flags.integration.test.ts"   # T014
Task: "mc-service integration test in backend/mc-service/tests/integration/feature_flags.rs"              # T018
Task: "assistant singleton integration test in agents/movie-assistant/tests/integration/test_unleash_flags.py"  # T019
```

## Implementation Strategy (PR order; plan "Delivery slices")

1. **PR 1, registry and gate**: T001, T002, T063, T004 to T007, T029 to T037, T038 and T042 (the overdue rule; see the note
   below). It is repository tooling only. The generated registries are created empty, with no product code using them.
   Title: `… [Partial Feature]`.
2. **PR 2, assistant onto the rules**: T003 (spike; a and d first), T012, T013, T019, T026, T051, T052, T053.
3. **PR 3, server parts**: T003 (b, c, e, if not done in PR 2), T008 to T011, T014, T018, T020, T021, T025, T027, T028, T054, T055.
4. **PR 4, app and variants**: T015 to T017, T022 to T024, T049, T050.
5. **PR 5, housekeeping and report**: T039 to T041, T043 to T048, T056, then T057 to T060. After the merge: T061, T062.

Note: the overdue rule (T038, T042) ships in PR 1 with the rest of the gate, because it needs nothing from Unleash
(FR-035). Its phase placement under US3 is about traceability, not order.

**MVP**: PR 1 plus PR 3, which give governed flags and runtime control in the server parts.

---

## Completion Checklist

- [ ] **SC-001**: a feature in each of the four parts deployed off and switched on with zero deployments (closed by the first real flagged feature)
- [ ] **SC-002**: after a flag goes off, screens lose the feature by the next load, and open sessions within 1 minute (T014, T018, T019)
- [ ] **SC-003**: named-user targeting reaches that user only (T014, T018)
- [ ] **SC-004**: the percentage share is within tolerance and sticky (T049)
- [ ] **SC-005**: the PO switches variants (T049, T050)
- [ ] **SC-006**: every new spec and plan answers the flag question (T031, T035 to T037)
- [ ] **SC-007**: an incomplete record fails every time (T029, T033)
- [ ] **SC-008**: Unleash unreachable means declared defaults with no user-visible error (T014, T017 to T019)
- [ ] **SC-009**: both-state tests and no combinations (T030, T051)
- [ ] **SC-010**: a cleanup item within a day, at zero cost (T039, T044, T045)
- [ ] **SC-011**: after a cleanup, no references remain and kept-state coverage holds (the gate's `literal-flag-name` / `both-states` rules plus the runbook, T046; exercised by the first real cleanup)
- [ ] **SC-012**: the weekly report matches records and state (T047, T048, T062)
- [ ] **SC-013**: the assistant's flags have records and both-state tests, and appear in the report (T051, T052, T062)
- [ ] **SC-014**: a real feature released and its flag removed through a cleanup PR (the first real flagged feature)
- [ ] **SC-015**: a decision issue within a day, and none of those flags has a cleanup item (T039)
- [ ] **SC-016**: no release or experiment flag over 60 days without an item (T029 extension ceiling, T039)
- [ ] **SC-017**: the "temporarily unavailable" message every time (T016, T023)
- [ ] **SC-018**: warn, then fail; dependency-bot PRs and `main` only warn; the clearing PR passes (T038, T042)
- [ ] Platform parity table: no ❌ gaps remain
- [ ] All test tasks used the TDD checkpoint format (Verify RED confirmed before implementation)
- [ ] `pnpm nx test mcm-app`, `pnpm nx run mc-service:test:unit`, `pnpm nx test movie-assistant`: unit tests pass
- [ ] `pnpm nx run mcm-app:test:integration`, `mc-service:test:integration`, `movie-assistant:test:integration` with `MCM_REQUIRE_LIVE_STACK=1`: pass, 0 skipped
- [ ] `node --test scripts/__tests__/*feature-flag*.test.mjs scripts/__tests__/check-feature-flags.test.mjs scripts/__tests__/check-speckit-overrides.test.mjs`: pass, 0 skipped
- [ ] `pnpm nx lint` for mcm-app, mc-service and movie-assistant: no warnings
- [ ] `app-ci / coverage` passes (generated registries excluded, T007)
- [ ] `E2E_BFF_TARGET=dev-container pnpm nx e2e mcm-app`: web E2E regression passes after rebuilding (T057)
- [ ] **Coverage floors raised** for each `raise due` on the final PR run (`scripts/coverage-policy.json`)
- [ ] `rtk gain`: >80% compression (run last)

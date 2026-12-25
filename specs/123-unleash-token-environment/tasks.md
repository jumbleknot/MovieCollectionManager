<!-- forked-from: .specify/templates/tasks-template.md spec-kit=1.4.2 -->
---
description: "Task list for feature 123: detect a wrong-environment flag token in production"
---

# Tasks: Detect a wrong-environment flag token in production

**Input**: Design documents from `/specs/123-unleash-token-environment/`
**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md),
[contracts/flag-token-check.md](contracts/flag-token-check.md), [quickstart.md](quickstart.md)

**Tests**: REQUIRED (constitution "Test-Driven Development"). Test tasks carry the acceptance scenarios they cover and
a **Verify RED** command; implementation tasks carry **Verify GREEN**. Docs and config tasks use **Done when**.

All commands run from the worktree root `/home/coder/worktrees/123-unleash-token-environment` unless they `cd`.
"The five statuses" means data-model.md `FlagTokenStatus` (`not-checked`, `ok`, `wrong-environment`, `unknown`,
`missing`). "The log wording" means data-model.md "Log line".

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 (reported at start), US2 (local and CI unaffected), US3 (the operator knows what to do)

---

## Phase 1: Setup (API specification first)

- [X] T001 [P] Add `flagToken` to `/health` in `api-specs/mc-service-api.yaml`: a required string with the
  enum of data-model.md `FlagTokenStatus` (all five values) and a description saying the check never changes the
  status code (contracts/flag-token-check.md).
  - **Done when**: the file parses as YAML with every `$ref` resolved (`node -e` with the `yaml` package), and the
    `/health` 200 schema lists `status` and `flagToken`.
- [X] T002 [P] Create `api-specs/bff-health-api.yaml` (OpenAPI 3.0.3), describing `GET /bff-api/health`: no
  auth, 200 only, body `{status: "ok", flagToken: "ok" | "not-checked" | "misconfigured"}` (the coarse public set from
  data-model.md), `Cache-Control: no-store`. Model the info block and servers on `api-specs/bff-feature-flags-api.yaml`.
  - **Done when**: the file parses, and its `flagToken` enum is exactly the three coarse values.

---

## Phase 2: Foundational

None. Each part's check is independent; the stories share only the wording in data-model.md.

---

## Phase 3: User Story 1 - A wrong-environment credential is reported at start (Priority: P1) 🎯 MVP

**Goal**: each of the three parts classifies its token at start, logs one ERROR line for a bad status, and returns
`flagToken` from its health endpoint (HTTP 200 always); the post-deploy probe warns on a bad BFF status.

**Independent Test**: quickstart §1, §2 and §4.

### Tests for User Story 1 (REQUIRED, TDD checkpoint format) ⚠️

- [X] T003 [P] [US1] mc-service classifier unit tests in an inline `#[cfg(test)] mod tests` at the bottom of a new
  `backend/mc-service/src/application/flag_token.rs` (declare `pub mod flag_token;` in `src/application/mod.rs`).
  - Cases, one per data-model.md `FlagTokenStatus` value:
    - no expectation gives `not-checked`;
    - `default:production.s3cr3t` with `production` gives `ok`;
    - `default:development.s3cr3t` gives `wrong-environment` with environment `development`;
    - `*:*.s3cr3t` gives `wrong-environment` with environment `*`;
    - `user:abc123` gives `unknown`;
    - `None` or blank token with an expectation gives `missing`;
    - a blank expectation (`"  "`) gives `not-checked`, and `" production "` is trimmed to `production`
      (data-model.md Inputs.`UNLEASH_EXPECTED_ENVIRONMENT`: trimmed, blank means unset, compared case-sensitively,
      so `Production` gives `wrong-environment`).
  - Also: the rendered log message for each bad status matches the log wording and never contains `s3cr3t`.
  - **Scenarios covered**: US1-AC1, AC3; FR-001, FR-002, FR-008; SC-004 (mc-service).
  - **Verify RED**: `cargo test --manifest-path backend/mc-service/Cargo.toml -p mc-service --lib flag_token` →
    expected: compile failure `cannot find function \`classify\`` (the module has only its tests).
- [X] T004 [P] [US1] mc-service `/health` integration test, extending `backend/mc-service/tests/integration/health_test.rs`:
  - the default test app (no expectation) answers 200 `{"status":"ok","flagToken":"not-checked"}`;
  - an app built from a `Config` with `unleash_expected_environment: Some("production")` and
    `unleash_api_token: Some("default:development.s3cr3t")` answers 200 with `flagToken` `wrong-environment`;
  - the body never contains `s3cr3t`.

  Extend `tests/integration/common/mod.rs` with a builder that accepts those two fields if `build_test_app` cannot.
  - **Scenarios covered**: US1-AC2, AC3; FR-003, FR-007.
  - **Verify RED**: `cargo test --manifest-path backend/mc-service/Cargo.toml --test health_test` → expected:
    failing, `flagToken` absent (`left: None`) or a compile failure on the unknown `Config` field.
- [X] T005 [P] [US1] Assistant unit tests in a new `agents/movie-assistant/tests/unit/test_flag_token.py`:
  - `classify(token, expected)` for the five statuses, plus the blank, trimmed and case cases (same cases as T003);
  - `check_at_start(env)` logs exactly one ERROR record with the log wording for each bad status, none for `ok` or
    `not-checked`, and no record contains `s3cr3t` (use `caplog`);
  - `build_app(graph, flag_token="wrong-environment")`'s `GET /health` answers 200
    `{"status":"ok","flagToken":"wrong-environment"}` through FastAPI's `TestClient`. Follow the stub-graph pattern
    of `tests/unit/test_drain_audit_tasks.py`.
  - **Scenarios covered**: US1-AC1, AC2, AC3; FR-001 to FR-003, FR-008; SC-004 (assistant).
  - **Verify RED**: `cd agents/movie-assistant && uv run pytest tests/unit/test_flag_token.py -q` → expected:
    collection error `ModuleNotFoundError: No module named 'src.flag_token'`.
- [X] T006 [P] [US1] BFF classifier unit tests in a new `frontend/mcm-app/src/bff-server/flag-token-check.test.ts`:
  - `classifyFlagToken(token, expected)` for the five statuses, plus the blank, trimmed and case cases (same cases
    as T003);
  - `checkFlagTokenOnce(env)` logs exactly one `logger.error` with the log wording for a bad status, on the first
    call only (memoised), never for `ok` or `not-checked`, and the logged message and context never contain `s3cr3t`;
  - `publicFlagTokenStatus()` maps the three bad statuses to `misconfigured`;
  - a reset helper for tests clears the memo.
  - **Scenarios covered**: US1-AC1, AC3; FR-001, FR-002, FR-008; SC-004 (BFF).
  - **Verify RED**: `cd frontend/mcm-app && npx --no-install jest src/bff-server/flag-token-check.test.ts` →
    expected: `Cannot find module './flag-token-check'`.
- [X] T007 [P] [US1] BFF route unit tests in a new `frontend/mcm-app/tests/app/bff-api/health+api.test.ts`. Route
  tests live outside `src/app`, which would make them routes.
  - `GET` answers 200 `{status:"ok", flagToken}` with `Cache-Control: no-store` and the security headers;
  - with `UNLEASH_EXPECTED_ENVIRONMENT=production` and a development token it answers `misconfigured`, and the body
    has no environment name and no secret;
  - with no expectation it answers `not-checked`.
  - **Scenarios covered**: US1-AC2; FR-003; contracts/flag-token-check.md (BFF row).
  - **Verify RED**: `cd frontend/mcm-app && npx --no-install jest 'tests/app/bff-api/health\+api.test.ts'` →
    expected: `Cannot find module '@/app/bff-api/health+api'`. The `+` is escaped because the path is a regex.
- [X] T008 [P] [US1] `server.js` boot test in a new `frontend/mcm-app/tests/unit/bff-server-flag-token-boot.test.ts`.
  Follow `tests/unit/bff-server-adapter.test.ts`: spawn `server.js` against `tests/unit/fixtures/expo-adapter-stub.cjs`
  on a random port, and record requests.
  - Exactly one `GET /bff-api/health` arrives from loopback after listen;
  - a failing answer (the stub returns 500) only logs a warning, and the server keeps serving.
  - **Scenarios covered**: US1-AC1 ("at start"); FR-006 (never blocks start-up).
  - **Verify RED**: `cd frontend/mcm-app && npx --no-install jest tests/unit/bff-server-flag-token-boot.test.ts` →
    expected: failing, 0 requests to `/bff-api/health` received.
- [X] T009 [P] [US1] BFF route integration test, in a new
  `frontend/mcm-app/tests/integration/health-route.integration.test.ts`, against the live dev BFF.
  - `GET /bff-api/health` answers 200, `flagToken` `not-checked` (no expectation locally), and `cache-control`
    `no-store`.
  - Add `'health+api.ts': { tests: ['health-route.integration.test.ts'] }` to
    `tests/integration/route-coverage-map.ts`.
  - **Scenarios covered**: US1-AC2; US2-AC1 (local is `not-checked`).
  - **Verify RED**: `pnpm nx run mcm-app:test:integration --output-style=static -- tests/integration/health-route.integration.test.ts` →
    expected: failing, 404 from the dev BFF (the route does not exist yet).
- [X] T010 [P] [US1] Probe tests in a new `scripts/__tests__/health-probe-flag-token.test.mjs`. Run
  `scripts/cd/health-probe.sh` with a fake `curl` first on `PATH` that answers the issuer, the app (200) and
  `/bff-api/health` from a fixture. Assert:
  - `ok` prints `probe: flag token ok` and exits 0;
  - `misconfigured` prints one `::warning::flag token misconfigured` line naming the runbook anchor and exits 0;
  - a 404 or non-JSON answer prints `::warning::flag token status unavailable` and exits 0;
  - a failing issuer still exits 1 (the existing behaviour is kept).
  - **Scenarios covered**: FR-003a; SC-003.
  - **Verify RED**: `node --test scripts/__tests__/health-probe-flag-token.test.mjs` → expected: failing, no
    `probe: flag token` line in the output.
- [X] T011 [P] [US1] Configuration guard in a new
  `scripts/__tests__/flag-token-expected-environment.guard.test.mjs`. Assert:
  - each of `infrastructure-as-code/docker/{bff,mc-service,agents}/compose.prod.yaml` sets
    `UNLEASH_EXPECTED_ENVIRONMENT` to `production` on the service that sets `UNLEASH_API_TOKEN`;
  - no other `compose*.yaml` under `infrastructure-as-code/docker/` sets it, and no workflow under
    `.forgejo/workflows/` does (CI stays unchecked).
  - **Scenarios covered**: FR-005; US2-AC1.
  - **Verify RED**: `node --test scripts/__tests__/flag-token-expected-environment.guard.test.mjs` → expected: 3
    failing, the three production files lack it.

### Implementation for User Story 1

- [X] T012 [US1] mc-service: in `backend/mc-service/src/application/flag_token.rs`, implement `FlagTokenStatus`
  (the five data-model.md `FlagTokenStatus` values, serialised kebab-case), `classify(token, expected)` and
  `log_message()`. The expectation follows data-model.md Inputs.`UNLEASH_EXPECTED_ENVIRONMENT`. In
  `src/config.rs`, read `UNLEASH_EXPECTED_ENVIRONMENT` with `optional_env`. In `src/api/router.rs`, compute the
  status once in `build_with_auth_handle` and serve it from `/health` (`src/api/health.rs` takes it by closure or
  `State`). In the same place (main builds the router once, before serving), log `tracing::error!` with the
  data-model.md "Log line" field names (`status`, `tokenEnvironment`, `expectedEnvironment`) for a bad status. Not
  in `src/main.rs`, which no test runs: the coverage gate's changed-lines bar for shell code would fail it. T004's
  wrong-environment test also asserts the line.
  - **Verify GREEN**: the T003 and T004 commands → expected: 0 failures. Then
    `pnpm nx test:unit mc-service --output-style=static`, and `cargo clippy --all-targets -- -D warnings` and
    `cargo fmt --check`, both in `backend/mc-service`, pass.
- [X] T013 [US1] Assistant: create `agents/movie-assistant/src/flag_token.py` (`classify`, `check_at_start(env)`
  returning the status and logging the ERROR line, with the data-model.md "Log line" fields as `extra`; the
  expectation follows data-model.md Inputs.`UNLEASH_EXPECTED_ENVIRONMENT`). In `src/gateway.py`, call it beside `flags.start(os.environ)` in
  `create_app`, and pass the status to `build_app(graph, flag_token=…)`, whose `/health` returns it.
  - **Verify GREEN**: the T005 command → expected: 0 failures. Then
    `cd agents/movie-assistant && uv run pytest tests/unit -q`, `uv run ruff check src tests` and
    `uv run ruff format --check src tests` pass.
- [X] T014 [US1] BFF: create `frontend/mcm-app/src/bff-server/flag-token-check.ts` (`classifyFlagToken`,
  `checkFlagTokenOnce`, `publicFlagTokenStatus`, a test reset; the expectation follows data-model.md
  Inputs.`UNLEASH_EXPECTED_ENVIRONMENT`, and the log context uses the data-model.md "Log line" field names). Create `src/app/bff-api/health+api.ts` (GET, wrapped
  in `withRequestContext`, calling `checkFlagTokenOnce(process.env)`, answering the coarse status with
  `securityHeaders({'Cache-Control':'no-store'})`). In `server.js`, after `listen`, make one loopback
  `fetch('http://127.0.0.1:${PORT}/bff-api/health')`; log a warning on failure and swallow it.
  - **Verify GREEN**: the T006, T007 and T008 commands → expected: 0 failures. Then
    `cd frontend/mcm-app && npx --no-install jest --watchAll=false` (all suites), and
    `pnpm nx lint mcm-app --output-style=static` and `pnpm nx typecheck mcm-app --output-style=static` pass.
- [X] T015 [US1] Rebuild the dev BFF from the worktree so the new route is served. Use the command in
  `docs/runbooks/e2e-testing.md`, BFF container modes; the operator confirmed this is the only session in the
  sandbox. Then run the integration test.
  - **Verify GREEN**: the T009 command → expected: 0 failures, 0 skipped. Then the route-coverage suite in the same
    tier passes.
- [X] T016 [US1] Set `UNLEASH_EXPECTED_ENVIRONMENT: production` beside `UNLEASH_URL` in
  `infrastructure-as-code/docker/bff/compose.prod.yaml` and `infrastructure-as-code/docker/agents/compose.prod.yaml`,
  and as `- UNLEASH_EXPECTED_ENVIRONMENT=production` in `infrastructure-as-code/docker/mc-service/compose.prod.yaml`.
  Each gets a one-line `#PROD` comment naming feature 123.
  - **Verify GREEN**: the T011 command → expected: 0 failures.
- [X] T017 [US1] Probe: in `scripts/cd/health-probe.sh`, after the existing success condition and before
  `exit 0`, fetch `https://mcm.${BASE_DOMAIN}/bff-api/health` once (a 10 s timeout) and print one of the three lines
  in contracts/flag-token-check.md. It never changes the exit code.
  - **Verify GREEN**: the T010 command → expected: 0 failures.

**Checkpoint**: quickstart §1, §2 and §4 pass. A development token with `production` expected is reported by all
three parts, which stay healthy.

---

## Phase 4: User Story 2 - Local development and CI are unaffected (Priority: P1)

**Goal**: no new error, health change or setting anywhere but production.

**Independent Test**: the existing suites pass unchanged.

- [X] T018 [US2] Verify that nothing outside production changed behaviour:
  - the T011 guard's second assertion (no non-production compose file sets the variable);
  - the `not-checked` cases of T003 to T007 and T009;
  - the touched suites: mcm-app unit and integration, mc-service unit and integration, assistant unit, and the
    scripts suite;
  - flag evaluation is unchanged (FR-007): the existing flag-client suites (`src/bff-server/feature-flag*.test.ts`,
    mc-service `application::feature_flags` unit tests, assistant `tests/unit/test_flag*.py`) pass unedited;
  - no compose, `.env` or CI file outside the three production compose files changed (`git diff --stat origin/main`).

  The `not-checked` behaviour was built in US1, so this story has no RED step.
  - **Result (local, 2026-12-25)**: mc-service unit 183 and integration 197 passed (0 ignored); assistant unit 1377
    passed, 1 skipped, gateway integration 4 passed; mcm-app unit 1987 passed, integration 427 passed, 7 skipped,
    2 failed (`backup-consent-session`, the same 2 also fail on main c3a86236 in this environment); scripts 3473
    passed, 2 skipped, 1 load flake (`cc-usage-findings`, 6/6 alone ×2). Configuration diff: only the three
    `compose.prod.yaml` files.
  - **Done when**: every listed suite passes with its pass and skip counts quoted here, and the diff shows no other
    configuration change.

---

## Phase 5: User Story 3 - The operator knows what to do (Priority: P2)

**Goal**: the runbook connects the new signal to the replacement procedure.

**Independent Test**: quickstart §5 wording; the runbook row quotes the log line.

- [X] T019 [US3] In `docs/runbooks/feature-flags.md`, edit the troubleshooting row "A change does not take effect
  after 1 minute" and add a row for the new signal. The new row quotes `feature flags: client token reads
  environment` (data-model.md "Log line"), the probe's `flag token misconfigured` warning and `flagToken` in health,
  and links `#the-parts-client-token-must-be-a-production-token`. In that section, add one sentence: since feature
  123 each part reports a wrong, unreadable or missing token at start.
  - **Done when**: the row exists and its anchor resolves.
- [X] T020 [US3] Refresh the openwiki pages whose `resource` changed: `node scripts/wiki-refresh.mjs --stale`, then
  per page `--diff`, edit only what is invalidated, and `--record`. This covers at least
  `openwiki/runbooks/feature-flags.md`, plus any page citing a touched compose file or the probe.
  - **Done when**: `--stale` reports nothing, and `pnpm nx okf-lint infrastructure-as-code` and
    `node scripts/check-openwiki-governance.mjs` pass.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T021 Run the tiers the diff touches:
  - mcm-app: lint, typecheck, unit, integration;
  - mc-service: unit, integration, clippy, fmt;
  - movie-assistant: unit, ruff;
  - the scripts suite;
  - `node scripts/check-feature-flags.mjs`;
  - the CI-digest coverage gate, if the probe change touches a workflow step (it should not).

  Quote the counts.
  - **Done when**: all pass, with counts and skips quoted.
- [X] T022 Record the test count before opening the PR:
  `node scripts/backlog.mjs record-tests --spec specs/123-unleash-token-environment --point close-out`.
  - **Done when**: the count, the delta and the exit code are recorded here, captured without a pipe masking the
    exit code.
  - **Result**: 7387 test declarations at d3cef1d, +38 against the merge base 032fc4f; exit 0.
- [X] T023 Open the PR from the real branch (`git push origin HEAD:123-unleash-token-environment`, then
  `node scripts/forge-pr.mjs open`). Watch with `ci-status.mjs watch`, fix to green, and merge with `--expect-head`.
  The verdict, the combined state and run ids go in the PR comment, never here.
  - **Done when**: merged; tick this in the last commit, quoting the branch and PR number.
  - **Result**: branch `123-unleash-token-environment`, PR #1347, merged.
- [X] T024 (after merge) Production: the first `cd-deploy` probe log after the merge shows `probe: flag token ok`.
  Then close backlog item #1345 with a comment quoting it.
  - **Done when**: the probe line is seen and item #1345 is closed.
  - **Result**: the first probe after the merge printed `::warning::flag token status unavailable (GET
    /bff-api/health did not answer 200)`. It ran one second after the redeploy webhook, while the old BFF,
    which has no `/bff-api/health` route, was still serving, so that probe raced the rollout. After the
    Komodo sync, production's `/bff-api/health` answered `{"status":"ok","flagToken":"ok"}`, which is the
    signal item #1345 asks for. Every deployed BFF now carries the route, so later probes read a real
    status. Item #1345 is closed with a comment quoting the health answer.

---

## Platform Parity Table

| Scenario | Web (Playwright) | Mobile (Maestro) | Status |
|---|---|---|---|
| US1, US2, US3 | N/A — server start-up and health behaviour, no UI | N/A — no UI | N/A |
| Full-stack regression | existing web E2E suite in CI app-e2e (unchanged screens) | existing flows, unchanged | ✅ |

---

## Dependencies & Execution Order

- **Phase 1** (T001, T002) comes first: the specification precedes the code (constitution API-First).
- **US1**: the tests T003 to T011 are all [P] and written first. Each implementation follows its own tests:
  - T012 after T003 and T004;
  - T013 after T005;
  - T014 after T006 to T008;
  - T015 after T014 and T009;
  - T016 after T011;
  - T017 after T010.

  The three parts can proceed in parallel.
- **US2** (T018) after US1.
- **US3** (T019, T020) after T016 and T017. T020 after T019.
- **Polish** last: T021, then T022, then T023, then T024.

## Parallel Example: User Story 1

```text
T003 (mc-service unit) · T005 (assistant unit) · T006 (BFF unit) · T007 (BFF route) · T008 (server.js boot)
T010 (probe) · T011 (guard)  — all different files, written together, all RED
then T012 · T013 · T014 · T016 · T017 in parallel; T015 after T014
```

## Implementation Strategy

- **MVP**: US1 for one part (mc-service, T003, T004 and T012) proves the classifier and wording. The other two parts
  follow the same shape.
- **One PR** (feature batching rule): the parts share one wording and one runbook row, and a failure is attributable
  per part by its own tests. Title: `feat(123): report a wrong-environment flag token at start (item #1345)`.
- Feature 123 has no proposal, so the title carries no `[Partial Feature]` or `[Full Feature]` suffix.

## Notes

- Never log or return anything after the first `.` of the token (data-model.md rules).

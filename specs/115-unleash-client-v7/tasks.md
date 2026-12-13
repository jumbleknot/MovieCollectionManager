---

description: "Task list for feature 115: the agent's Unleash client on unleashclient 7"
---

# Tasks: The agent's Unleash client on unleashclient 7

**Input**: Design documents from `specs/115-unleash-client-v7/`

**Prerequisites**: plan.md, spec.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Test tasks carry **Verify RED**, and their implementation tasks carry **Verify GREEN**.

**Organization**: by user story. Backlog item #1244. Not from a proposal, so the count tasks are left out. Commands run from `agents/movie-assistant/`, in the worktree's `uv sync --frozen` venv.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 **Doc-impact sweep** (constitution "Documentation"). Run `git grep -n -i` for `unleashclient`, `custom_headers`, `UnleashClient` and `unleash-python`, outside `specs/` and the lock files.
  - **Done when**: every hit is routed to a task, or recorded as needing no change.
  - **Result (2026-12-12, at `320b330c`)**: hits only in `pyproject.toml` (the dependency → T002; the mypy `implicit_reexport` override, still needed — `mypy src` passes with it unchanged), `src/flags.py` → T004, `tests/unit/test_flags.py` → T003, `tests/integration/test_unleash_flags.py` → T005. No document under `docs/`, `openwiki/` or a README names the SDK's constructor.
- [x] T002 (FR-005) Set `unleashclient>=7.0.1,<8` in `pyproject.toml`, then `uv lock --upgrade-package unleashclient`.
  - **Done when**: the lock moves only `unleashclient` 6.9.1 → 7.0.1 and `yggdrasil-engine` 2.0.1 → 3.0.1, and `git diff origin/renovate/major-python-deps -- agents/movie-assistant/{pyproject.toml,uv.lock}` is empty.
  - **Result**: `uv lock` → `unleashclient v6.9.1 -> v7.0.1`, `yggdrasil-engine v2.0.1 -> v3.0.1`; the diff against Renovate's branch (`efa9bfe2`) is empty for both files. The lock carries the `cp310-abi3-manylinux2014_x86_64` wheel the image needs.

---

## Phase 3: User Story 1 - The kill switch and flags keep working on unleashclient 7 (Priority: P1) 🎯 MVP

**Independent Test**: `uv run pytest tests/unit/test_flags.py`.

- [x] T003 [US1] (FR-001, FR-003) In `tests/unit/test_flags.py`, add:
  - `test_unleashflags_builds_real_v7_client`: the real `UnleashClient`, with only `UnleashClient.initialize_client` patched to a no-op. With a token set, assert construction does not raise and the client's `_config.api_key` is the token (the value v7's header builder sends as `Authorization`; v7 keeps no other header source). With the token unset or blank, assert `_config.api_key` is `None`.
  - `test_unleashflags_passes_token_as_api_key` (mock-based, beside the cache-directory tests): assert `kwargs["api_key"]` is the token, and that `custom_headers` is not passed.
  - **Scenarios covered**: US1-AC1 to US1-AC3.
  - **Verify RED**: `uv run pytest tests/unit/test_flags.py` → expected: the real-client test fails with `TypeError … unexpected keyword argument 'custom_headers'`. The mock test fails on the missing `api_key`.
  - **Result (RED)**: 2 failed, 12 passed — `test_unleashflags_builds_real_v7_client` with `TypeError: UnleashClient.__init__() got an unexpected keyword argument 'custom_headers'` (`src/flags.py:57`), and `test_unleashflags_passes_token_as_api_key` with `assert None == 'client-token'`. Before the new tests, the old file passed 12 of 12 on v7: the mock gap the spec names.
- [x] T004 [US1] (FR-001, FR-002) In `src/flags.py`, pass `api_key=<token or None>` and drop `custom_headers`. Keep `cache_directory`, and update the comment.
  - **Verify GREEN**: `uv run pytest tests/unit/test_flags.py` → 0 failures. Then `pnpm nx run movie-assistant:test --output-style=static` and `pnpm nx run movie-assistant:lint --output-style=static` → 0 failures.
  - **Result (GREEN)**: `test_flags.py` 14 passed. `tests/unit` 1343 passed, 1 skipped (`test_resolvers_properties.py:428`, a data-dependent property case, unrelated). `ruff format --check`, `ruff check`, `mypy src` clean (the lint target's commands, run with `uv run --frozen`).

**Checkpoint**: the agent constructs its flag provider on v7.

---

## Phase 4: User Story 2 - A real toggle in a live Unleash still reaches the agent (Priority: P2)

**Independent Test**: the integration test against the local Unleash, with skips failing.

- [x] T005 [US2] (FR-004) **Verify RED** first: with the local Unleash up (`docker compose -p observability -f infrastructure-as-code/docker/stacks/observability.compose.yaml --profile observability up -d unleash-service`) and the tokens exported from `stacks/observability.env`, run `MCM_REQUIRE_LIVE_STACK=1 uv run pytest tests/integration/test_unleash_flags.py` on the unchanged test → expected: fails with `TypeError` on `refresh_interval` or `custom_headers`.
  - Then construct the test's client with `api_key=_CLIENT_TOKEN`, `mode=PollingOptions(interval=_SDK_REFRESH_INTERVAL_S)` and `metrics=MetricsOptions(disabled=True)`.
  - **Verify GREEN**: the same command → 1 passed, 0 skipped.
  - **Result**: RED — `TypeError: … unexpected keyword argument 'refresh_interval'` (`test_unleash_flags.py:135`). Once constructed on v7, the first toggle answered 404 `There's no feature named "mcm.agent.kill-switch"`: a freshly created local Unleash has no flags, so the test now creates the flag when missing (`_ensure_flag`, type kill-switch, every environment off). GREEN — `MCM_REQUIRE_LIVE_STACK=1`: 1 passed, 0 skipped, on a run that created the flag and on a second run where it existed.

---

## Phase 5: User Story 3 - No flag decision changes because `environment` left the constructor (Priority: P3)

- [x] T006 [US3] (FR-006) List every feature's strategies in the local Unleash through the admin API (`GET /api/admin/projects/default/features/<flag>`), and check the constraints for `contextName: "environment"`. Record the result here.
  - **Done when**: the result is recorded, and any constraint found is either removed or routed to a task.
  - **Result**: the local server's only flag is `mcm.agent.kill-switch` (`development` flexibleRollout, `production` none), with no constraints at all. The local client token's environment is `development`, so v7 now sends `environment=development` where v6 sent `default`; with no constraint on it, no decision changes. Production is T080.

---

## Phase 6: Polish

- [x] T007 Run the tiers the diff touches: the agent's `test`, `lint` and `test:integration` (the full integration run with the local stack as available, with its skip count recorded). Run `node scripts/wiki-refresh.mjs --stale` too.
  - **Done when**: all are green, the skip count is recorded, and no stale page remains.
  - **Result (2026-12-12)**: `test` 1343 passed, 1 skipped (T004); `lint` clean (T004). Full `tests/integration` with only the local Unleash up: **29 passed, 0 failed, 99 skipped** in 9m59s. The skips need the full app stack (Keycloak, BFF, gateway; the worktree had no generated `.env.local`, e.g. `E2E_ROPC_CLIENT_ID`, `KEYCLOAK_SERVICE_CLIENT_SECRET`), and none touches Unleash; the Unleash test itself ran with skips failing (T005). `wiki-refresh --stale`: nothing stale. CI on PR #1245 (run 9729): every required context green, including `app-e2e` and `coverage`.

## After merge (operator)

- [x] T080 (FR-006, SC-003) In production Unleash, check that no flag strategy constrains `environment`. Then toggle `mcm.agent.kill-switch` on: the assistant answers "unavailable". Toggle it off: the assistant answers again.
  - **Result (2026-12-13)**: the gateway first stayed on its pre-#1245 image (`230ccbc1…`, unleashclient 6.9.1): neither cd-deploy's Komodo sync webhook (runs 9740, 9745) recreated it. A manual Execute Sync of `mcm-stacks` did, at 00:59:32Z, onto the promoted `b841ada3…` with unleashclient **7.0.1**. The client token's environment is `development` (v7 sends that where v6 sent `default`). The constraint query over `feature_strategies` and `segments` returned no row that uses `environment`. Kill switch on (`development`, HTTP 200): the assistant replied "The movie assistant is temporarily unavailable."; off (HTTP 200): it answered normally ("I found The Abyss (1989) in My Movies…"). Gateway logs since the deploy: no `ValueError`/`TypeError`, and the v7 polling job runs every 15 s successfully.
- [x] T081 Renovate's next run closes #1242 as satisfied. Confirm it is closed.
  - **Result**: PR #1245 merged as `449f21a6`. Renovate run 9736 (live, dispatched on `449f21a6`) closed #1242 at 2026-12-12T21:57:58Z, titled `… - autoclosed`, unmerged.
- [x] T082 After T080, close backlog item #1244 against its acceptance criteria.
  - **Result**: every acceptance criterion checked off on item #1244 and the item closed (2026-12-13). PR #1245 was the merged successor of Renovate's #1242.

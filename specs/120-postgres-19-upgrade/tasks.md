---
description: "Tasks for feature 120: PostgreSQL 19, one database stack at a time"
---

# Tasks: PostgreSQL 19, one database stack at a time

**Input**: Design documents from `specs/120-postgres-19-upgrade/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Guard changes use the Verify RED / Verify GREEN
checkpoint format. Documentation, config and operator tasks use "Done when".

**Delivery**: ONE PR PER STORY (operator decision, 2026-12-16). US1 is safe to merge on green CI. Each of US2-US5
merges ONLY after the operator has pre-seeded that stack's 19 volume (contracts/stack-move.md). US6 follows US5.
Every PR title ends `[Partial Feature]` except US6's, which ends `[Full Feature]`.

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [x] T001 **Doc-impact sweep**. Terms: `mcm-postgres:18`, `postgres-image`, `docker/postgres`,
  `keycloak-store-postgres-data`, `movie-assistant-store-postgres-data`, `dev-usage-postgres-data`,
  `postgres-v18-data`, `in-tree-image-scan`. Command, per term:
  `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'` (run 2026-12-16).
  - `docs/runbooks/infra-image-scanning.md:63-86` (the image, the Nx target, the in-tree job) → T008
  - `openwiki/runbooks/infra-image-scanning.md:123-128,355` (summary of the runbook above) → T009
  - `docs/MCM-Architecture.md:629` (`mcm-postgres:18` for every service) → no change in US1 (still true); T040 (US6)
  - `docs/runbooks/dev-usage.md:89`, `openwiki/projects/infrastructure-stacks.md:499` → T016 (US2)
  - `docs/runbooks/local-dev.md:19`, `docs/runbooks/Server-Setup-Runbook.md:310`,
    `docs/runbooks/Phase-15-Operator-Checklist.md:59-61`, `docs/runbooks/agent-layer.md:81` → T022 (US3)
  - `docs/runbooks/prod-control-tower.md` (32, 40, 253, 450-657), `openwiki/runbooks/prod-control-tower.md:517`,
    `openwiki/projects/infrastructure-stacks.md:174-175` → T028 (US4); the 081 US8b record lines are history
    ("Done in prod 2026-10-20 …"): no change
  - `README.md:115`, `docs/runbooks/local-dev.md:16,50,54,118,294`, `docs/runbooks/Server-Setup-Runbook.md:307`,
    `infrastructure-as-code/docker/keycloak/README.md:44`, `openwiki/projects/keycloak.md:121,142,531,630`,
    `openwiki/runbooks/local-dev.md:382` → T034 (US5); `docs/runbooks/devcontainer.md:529` and
    `docs/runbooks/prod-reboot-resilience.md:119` → decided in T034 (they name the volume as history or as a
    wipe instruction)
- [x] T002 **Record the test baseline**: `node scripts/backlog.mjs record-tests --spec specs/120-postgres-19-upgrade
  --point baseline`; record the count, the commit and the exit code here.
  **Recorded 2026-12-16**: 6932 test declarations at `b633264` (nodeTest 2940, jest 2160, playwright 214, pytest
  1212, rust 348, maestro 47, rego 9, shell 2); posted on proposal #1269; exit 0.

---

## Phase 2: Foundational

None: US1 is itself the foundation of US2-US6.

---

## Phase 3: User Story 1 - A PostgreSQL 19 image is ready, and no database has moved (P1) 🎯 MVP

**Goal**: `mcm-postgres:19` is built, scanned and guarded beside `mcm-postgres:18`; nothing that runs changes.

**Independent Test**: quickstart.md § US1.

- [x] T003 [US1] Guard RED: update `scripts/__tests__/postgres-image.guard.test.mjs` at the cause (research R5).
  Replace the single `IMAGE_DIR`/`VARIANT` with the table `mcm-postgres:18 → infrastructure-as-code/docker/postgres`,
  `mcm-postgres:19 → infrastructure-as-code/docker/postgres-19`. Run every 119 hardening test per Dockerfile. FROM
  must be `postgres:<M>[.x]-alpine<y>@sha256:<64>` with M equal to the tag's major. Every compose service on
  `mcm-postgres:<M>` builds from M's directory with `pull_policy: build`. No compose service names an
  `mcm-postgres` tag outside the table. The Nx `postgres-image` command builds exactly the table's tags from their
  directories. The ≥14 service count is kept across the table. Covers US1-AC2, US1-AC3.
  **Verify RED**: `node --test scripts/__tests__/postgres-image.guard.test.mjs`
  **Expected RED**: the 19 Dockerfile tests fail (`ENOENT … postgres-19/Dockerfile`) and the Nx-target test fails
  (it builds only `mcm-postgres:18`). **Observed RED** (Dockerfile moved aside): 14 tests, 8 pass, 6 fail, exactly
  those.
- [x] T004 [US1] Add `infrastructure-as-code/docker/postgres-19/Dockerfile`: 119's body on
  `FROM postgres:19.0-alpine3.25@sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89`. Its header
  says why (research R1). Change the Nx `postgres-image` target in `infrastructure-as-code/project.json` to build both
  tags, and update its description.
  **Verify GREEN**: `node --test scripts/__tests__/postgres-image.guard.test.mjs` → 0 failures. **Observed**: 14/14.
- [x] T005 [US1] Guard RED: update `scripts/__tests__/in-tree-image-scan.guard.test.mjs` at the cause: for EACH
  tag (18, 19) the job runs `infra-image-scan.mjs --image mcm-postgres:<M>` followed by a
  `check-infra-image-findings.mjs` gate before the next scan (the report is rewritten per scan, research R3), and an
  `always()` step removes both tags. Update the uncalibrated-step list if the guard in
  `scripts/__tests__` that pairs `ci-log-step.sh` names with `scripts/ci-step-ceilings.tsv` requires it.
  **Verify RED**: `node --test scripts/__tests__/in-tree-image-scan.guard.test.mjs`
  **Expected RED**: fails: no `--image mcm-postgres:19` scan, and no removal of `mcm-postgres:19`. **Observed**:
  1 of 3 fails, `mcm-postgres:19 is built but never scanned`. No ceiling row is needed: uncalibrated steps fall
  back to the job-wide bound.
- [x] T006 [US1] Edit `.forgejo/workflows/infra-image-scan.yml` `in-tree-image-scan`: rename the build step
  (both tags), add a `mcm-postgres:19` scan and gate after the 18 pair, and remove both tags in the `always()`
  step. Covers US1-AC1.
  **Verify GREEN**: `node --test scripts/__tests__/in-tree-image-scan.guard.test.mjs scripts/__tests__/host-runner-shared-state.guard.test.mjs scripts/__tests__/ci-log-step*.test.mjs`
  → 0 failures. **Observed**: 46/46.
- [x] T007 [US1] Renovate hold (research R4). Guard RED in `scripts/__tests__/renovate-workflow.guard.test.mjs`: a
  postgres dep in `infrastructure-as-code/docker/postgres/Dockerfile` resolves `allowedVersions` `<19`; the same dep
  in `infrastructure-as-code/docker/postgres-19/Dockerfile` and in a compose file resolves none; and a postgres major
  still resolves `dependencyDashboardApproval: true`. Then add the `matchFileNames`-scoped rule to `renovate.json`,
  with its reason inline.
  **Verify RED**: `node --test scripts/__tests__/renovate-workflow.guard.test.mjs` → **Expected RED**: the new
  test fails (no hold on the 18 Dockerfile).
  **Verify GREEN**: the same command → 0 failures; also `node scripts/check-renovate-config.mjs` if present, else
  the guardrails `renovate-config` job's command. **Observed**: RED `the mcm-postgres:18 Dockerfile is not held below
  19 (patch)`; GREEN 185/185; `renovate-config-validator --strict` "Config validated successfully";
  `check-version-pins` 0 stale/invalid.
- [x] T008 [P] [US1] Update `docs/runbooks/infra-image-scanning.md` § "Images built in the tree": two tags, one
  directory each, name ↔ major (guarded), the per-tag scan and gate, and the 18 Dockerfile's Renovate hold.
  **Done when**: it names both tags, both directories, and the rehearsal target.
- [x] T009 [US1] Refresh `openwiki/runbooks/infra-image-scanning.md` with the wiki-refresh skill
  (`node scripts/wiki-refresh.mjs --stale`, `--diff`, edit, `--record`), and any other page `--stale` names for the
  files this story touched. **Done when**: `node scripts/wiki-refresh.mjs --stale` lists none of them.
  **Done**: `openwiki/runbooks/infra-image-scanning.md` (body edited), `openwiki/process/wiki-maintenance.md`
  (fingerprint only: it does not describe these targets); `--stale` exit 0.
- [x] T010 [US1] Add the Nx target `postgres-major-rehearsal` (dependsOn `postgres-image`) running
  `infrastructure-as-code/docker/postgres-19/rehearse-major-move.sh`. Covers US1-AC2 (start on an empty volume and on
  a volume restored from an 18 dump).
  **Done when**: `pnpm nx postgres-major-rehearsal infrastructure-as-code --output-style=static` prints
  `rehearse: 18 -> dump -> 19 restore matched, and the 18 volume rolled back unchanged`. Pre-implementation run of
  the script, 2026-12-16: `18=1000:f138b8f3… 19=1000:f138b8f3… rollback=1000:f138b8f3… 19-refused-18-volume=yes
  19-version=190000`. **Through Nx, 2026-12-16**: the same line, "rehearse: 18 -> dump -> 19 restore matched, and the
  18 volume rolled back unchanged", "Successfully ran target postgres-major-rehearsal … and 1 task it depends on".
- [x] T011 [US1] Prove US1-AC4: `git grep -n 'mcm-postgres:19' -- 'infrastructure-as-code/**/compose*.yaml'` prints
  nothing, and `git diff origin/main --stat -- 'infrastructure-as-code/docker/*/compose*.yaml'` is empty.
  Prove US1-AC1 locally: the scanner with the Trivy shim, then the gate, on `mcm-postgres:19` → 0 blocking.
  **Done when**: both outputs are recorded here; then `docker image rm mcm-postgres:19`.
  **Recorded 2026-12-16**: the grep and the compose diff both print nothing. Scan (Trivy 0.77.0 via the runbook
  shim): `scanned 1 images → 19 findings (0 blocking)`, then "Infra-image gate passed". The upstream base
  `postgres:19.0-alpine3.25` alone reports CVE-2025-68121 CRITICAL in `usr/local/bin/gosu` (research R1).
- [x] T012 [US1] Run the touched suites: `node --test scripts/__tests__/*.test.mjs`,
  `pnpm nx okf-lint infrastructure-as-code --output-style=static`,
  `pnpm nx okf-governance infrastructure-as-code --output-style=static`.
  **Done when**: 0 failures (record the counts). **Recorded 2026-12-16**: `node --test scripts/__tests__/*.test.mjs`
  3161 tests, 3160 pass, 1 fail: `cc-usage-findings.test.mjs` ("store unreachable" under full-suite load); that file
  alone passes 6/6 and this feature does not touch it. okf-lint "78 concepts conformant", okf-governance "protected
  passages intact". The guardrails naming gates (`check-resource-naming`, `check-komodo-sync`,
  `check-ci-digest-coverage`, `check-no-*-secrets`, `check-speckit-overrides`, `check-toolchain-consistency`,
  `check-topology-scrub`, `check-prod-restart-policy`, `check-override-consistency`): all exit 0.
- [x] T013 [US1] **Open the PR** for US1 from the real branch `120-postgres-19-upgrade`: title
  `feat(infra): mcm-postgres:19 image beside 18, no database moved (120 US1) [Partial Feature]`. Tick this task in
  the branch's last commit; quote the PR number and the sha.
  **Opened**: PR #1276 from `120-postgres-19-upgrade`; implementation commit `f7b4630b`; this tick is the branch's
  last commit.

**Checkpoint**: US1 is green and safe to merge. No operator action is needed.

---

## Phase 4: User Story 2 - The token usage store runs 19 (P2), its own PR

- [x] T014 [US2] Guard RED: extend `scripts/__tests__/postgres-image.guard.test.mjs` (or the dev-usage stack guard)
  with: dev-usage's three services in `infrastructure-as-code/docker/dev-usage/compose.yaml` and `compose.prod.yaml`
  are on `mcm-postgres:19`, and the prod store mounts the external volume `dev-usage-postgres-v19-data`, never
  `dev-usage-postgres-data`. **Verify RED**: that test file → fails (still 18).
  **RED (2026-12-16)**: 14 pass, 2 fail (both new `(120) dev-usage` tests: still on 18; still mounts `dev-usage-postgres-data`). Generalised as a `MOVED_STACKS` table that US3-US5 extend.
- [x] T015 [US2] Move dev-usage (local + prod compose, and `SEED_IMAGE` in
  `infrastructure-as-code/docker/dev-usage/tests/run-integration.mjs`) to `mcm-postgres:19`, `build: ../postgres-19`
  and the new volume. **Verify GREEN**: the guard → 0 failures; then
  `pnpm nx dev-usage-integration infrastructure-as-code --output-style=static` passes (US2-AC4, FR-009: PostgREST and
  both init jobs on 19).
  **GREEN**: guard 16/16. `MCM_REQUIRE_LIVE_STACK=1 pnpm nx dev-usage-integration` on 19: 23 pass, 0 fail, 0 skipped. The 18 volume name is gone from both compose files; `stacks.toml` names the new volume.
- [x] T016 [US2] Runbook: add the dev-usage move to `docs/runbooks/dev-usage.md` (contracts/stack-move.md shape, with
  the per-table counts of the `usage` schema), update its §3.3 volume creation, and refresh
  `openwiki/projects/infrastructure-stacks.md` and the dev-usage wiki page through wiki-refresh.
  **Done**: `docs/runbooks/dev-usage.md` §10 (paste-safe blocks; counts over EVERY base table of `usage`, so a later table is counted too) and §3.3 (first install creates the 19 volume). Wiki: `openwiki/runbooks/dev-usage.md`, `openwiki/projects/infrastructure-stacks.md` recorded; `--stale` clean.
- [x] T017 [US2] Local rehearsal on representative data (FR-007): seed the local 18 store, run the runbook's steps
  against the local stack, then show counts equal and a rollback to 18. **Done when**: the evidence is recorded here.
  **Evidence (2026-12-16)**: a harness ran the runbook's OWN §10 blocks, extracted verbatim, against a local 18 `dev-usage-postgres` with the schema applied and representative rows (features 40, findings 12, model_calls 14400, sessions 600, skill_use 120, token_weights 1, tool_use 14400, turns 4800). Restore errors were exactly the two expected; `COUNTS-EQUAL`; the simulated deploy re-applied every schema file on the restored data; superuser TCP login and `usage_reader` (Grafana) read `v_session_totals` = 600; `LIVE-COUNTS-EQUAL` on 19.0 with only `dev-usage-postgres-v19-data` mounted; rollback to 18.7 on the untouched volume `ROLLBACK-COUNTS-EQUAL`. Everything removed afterwards.
- [x] T018 [US2] Open the PR (`… (120 US2) [Partial Feature]`), its description headed **DO NOT MERGE until
  `dev-usage-postgres-v19-data` is pre-seeded**.
  **Done**: PR #1277, held for the pre-seed.
- [x] T019 [US2] (after merge) Operator: run the runbook's production steps; record the counts and the verification
  on proposal #1269.
  **Done (2026-12-16)**: PR #1277 merged as `ccc58ff8` after the pre-seed (`COUNTS-EQUAL`); after the redeploy 19.0 on `dev-usage-postgres-v19-data` only, `LIVE-COUNTS-EQUAL` (features 46, findings 0, model_calls 11971, sessions 65, skill_use 120, token_weights 1, tool_use 3983, turns 868); a forced `cc-usage sync` shipped to 19 (`spool: 0`, no back-off). Recorded on #1269.

## Phase 5: User Story 3 - The assistant checkpoint store runs 19 (P3), its own PR

- [x] T020 [US3] Guard RED: `movie-assistant-store-postgres` in `infrastructure-as-code/docker/agent-db/compose.yaml`
  and `infrastructure-as-code/docker/agents/compose.prod.yaml` is on `mcm-postgres:19` with the external volume
  `movie-assistant-store-postgres-v19-data`; app-ci creates and removes the new name. **Verify RED** → fails.
  **RED (2026-12-16)**: 16 pass, 2 fail (both new `(120) agents` tests). The guard now also checks the LOCAL file's external volume and that `app-ci.yml` names only the new volume (a suffix-safe match, so `…-v19-data` never counts as `…-data`).
- [x] T021 [US3] Move it; rename the volume in `.forgejo/workflows/app-ci.yml` (the three jobs that create or remove
  it). **Verify GREEN**: the guard → 0 failures. The local agents stack starts, and an assistant turn on an existing
  thread succeeds on 19 (FR-009: the checkpointer).
  **GREEN**: postgres-image + app-ci-stateful-reset + host-runner-shared-state guards 28/28; the four app-ci create/remove lines renamed. **Finding**: the gateway never opens `AGENT_DB_URL` (checkpoints are in memory, `BoundedInMemorySaver`, spec 102; `backup.sh` already says "agent_db has no tables by design"), so "an assistant turn on an existing thread" exercises no database. What proves FR-009 here is the store starting on 19 with the gateway's URL credentials (rehearsal) and app-e2e bringing the agents stack up on 19 in CI.
- [x] T022 [US3] Runbooks: the agents move section (contracts/stack-move.md; counts of the checkpoint tables) and the
  volume-name hits listed in T001 for US3; refresh the wiki pages `--stale` names.
  **Done**: `docs/runbooks/agent-layer.md` "Moving the checkpoint store to PostgreSQL 19" (no writer stopped; pre-flight asserts nothing is connected; counts over every non-system schema). First-install volume names in `local-dev.md`, `Server-Setup-Runbook.md`, `agent-layer.md`; `MCM-Architecture.md` image row. Seven wiki pages recorded; `--stale` clean.
- [x] T023 [US3] Local rehearsal with evidence (FR-007).
  **Evidence (2026-12-16)**: the runbook's own four blocks, names prefixed `rh120-` (a real local `movie-assistant-store-postgres-data` exists and was not touched), twice: (a) an empty `agent_db`, as prod: pre-flight 18.7, 0 connections, 0 tables; dump marker 1; `READY`; 190000 at `/var/lib/postgresql/19/docker`; only the two expected restore errors; `COUNTS-EQUAL`; the simulated deploy on `mcm-postgres:19` accepts the gateway's password login over TCP; `LIVE-COUNTS-EQUAL` on 19.0 with only the -v19 volume; rollback 18.7 `ROLLBACK-COUNTS-EQUAL`. (b) the same with a 250-row probe table: all equal, `public.rehearsal_probe|250` on 18, 19 and rollback.
- [x] T024 [US3] Open the PR (`… (120 US3) [Partial Feature]`), DO NOT MERGE until the volume is pre-seeded; app-e2e
  green.
  **Done**: PR #1278, held for the pre-seed.
- [x] T025 [US3] (after merge) Operator production move; record the evidence on #1269.
  **Done (2026-12-16)**: pre-seed 18.7 → 19 (0 connections, 0 tables, the two expected restore errors, `COUNTS-EQUAL`); PR #1278 merged as `96817bcb`; after the redeploy the store is on `mcm-postgres:19`, healthy, 19.0, only `movie-assistant-store-postgres-v19-data` mounted, `LIVE-COUNTS-EQUAL`; an assistant turn answered. Recorded on #1269.

## Phase 6: User Story 4 - The feature flag and trace stores run 19 (P4), its own PR

- [x] T026 [US4] Guard RED: update `scripts/__tests__/langfuse-postgres-shared-pin.guard.test.mjs` at the cause: both
  services share ONE image and it is `mcm-postgres:19`, and the volumes are
  `observability-{langfuse,unleash}-postgres-v19-data`. **Verify RED** → fails.
  **Done**: the line test pins 19, the volume test the `-v19` marker and refuses both the 16 and 18 volumes; `postgres-image.guard` gains `MOVED_STACKS.observability`. RED 20/24 (the 4 move tests).
- [x] T027 [US4] Move both services in `infrastructure-as-code/docker/observability/compose.yaml` and
  `compose.prod.yaml`. **Verify GREEN**: the guard → 0 failures; `pnpm nx up-observability infrastructure-as-code`:
  Unleash API serves its flags, and Langfuse migrates and records a trace (FR-009).
  **Done**: both services `build: ../postgres-19`, `image: mcm-postgres:19`, volumes `-v19-data` (external in prod). GREEN 58/58 (with object-store-service). Local stack on 19.0 (`/var/lib/postgresql/19/docker`): Langfuse 4.95.0 applied 520 Prisma migrations and stored an OTLP trace (ClickHouse `events_full`); Unleash 8.4.0 served its flags on the client API.
- [x] T028 [US4] Runbook: `docs/runbooks/prod-control-tower.md` gains the 18 → 19 section (081 US8b's corrected
  blocks, with the 19 image and the volumes), and its volume-creation lines move to `-v19-data`; refresh the wiki pages.
  **Done**: new section "observability postgres 18 -> 19 … PRESERVING both" (both dumps restored, all-table seed comparison plus the enabled-environment list, fixed key sets for the live check); volume-creation lines at the top and in the Langfuse reset moved to `-v19-data`; the 081 section is marked history. Wiki: `openwiki/runbooks/prod-control-tower.md` (new section, fingerprint recorded), `openwiki/projects/infrastructure-stacks.md`.
- [x] T029 [US4] Local rehearsal: Unleash counts (features, strategies, tokens, env_enabled, migrations) equal, and a
  rollback to 18.
  **Done (2026-12-16)**: the runbook's own 9 blocks, run against `rh120-` stand-in 18 databases holding the real Unleash/Langfuse schemas: only the two expected restore errors each, `UNLEASH-COUNTS-EQUAL`, `LANGFUSE-COUNTS-EQUAL`, the client API served `rh120.probe` (flexibleRollout, enabled) from 19, `UNLEASH-LIVE-EQUAL` and `LANGFUSE-LIVE-EQUAL` after Unleash had written, rollback to 18.7 equal for both. Key sets: api_tokens 2, env_enabled 1, feature_strategies 1, features 4, migrations 416; api_keys 1, organizations 1, prisma_migrations 520, projects 1, prompts 0, users 1.
- [x] T030 [US4] Open the PR (`… (120 US4) [Partial Feature]`), DO NOT MERGE until the Unleash volume is pre-seeded
  and the Langfuse volume created.
  **Done**: PR #1279 opened, held until the pre-seed; merged on the operator's word as `d49c7a42`.
- [x] T031 [US4] (after merge) Operator production move; record the evidence on #1269.
  **Done (2026-12-17)**: pre-seed 18.7 → 19 for both (writers stopped; the role/database pair the only restore errors each; `UNLEASH-COUNTS-EQUAL`, `LANGFUSE-COUNTS-EQUAL`); after the redeploy both on `mcm-postgres:19`, healthy, 19.0, only the `-v19-data` volumes mounted, `UNLEASH-LIVE-EQUAL`, `LANGFUSE-LIVE-EQUAL` (Unleash api_tokens 2 · env_enabled 0 · feature_strategies 1 · features 3 · migrations 416; Langfuse api_keys 1 · organizations 1 · prisma_migrations 520 · projects 1 · prompts 0 · users 1); the three `mcm.agent.*` flags served from the client API, all off as before; Langfuse working. Recorded on #1269. Found: prod Unleash publishes no port, so the runbook's "open the Unleash UI" became the in-container client-API command (fixed in the US5 PR).

## Phase 7: User Story 5 - The identity provider store runs 19 (P5), its own PR

- [x] T032 [US5] Guard RED: `keycloak-store-postgres` in `infrastructure-as-code/docker/keycloak/compose.yaml` and
  `compose.prod.yaml` is on `mcm-postgres:19` with the external volume `keycloak-store-postgres-v19-data`; app-ci
  creates and removes the new name. **Verify RED** → fails.
  **Done**: `MOVED_STACKS.keycloak` (local and prod external, `volumeRefs`: app-ci.yml, scripts/gen-dev-env.mjs, verify/verify-fresh-realm-seed.mjs). RED 20/22.
- [x] T033 [US5] Move it; rename the volume in `.forgejo/workflows/app-ci.yml`. **Verify GREEN**: the guard → 0
  failures; `pnpm nx up-auth infrastructure-as-code` imports the realm on the fresh 19 volume, and Keycloak's
  Liquibase runs clean (FR-009); app-e2e green in CI.
  **Done**: both compose files on `build: ../postgres-19`, `image: mcm-postgres:19`, volume `keycloak-store-postgres-v19-data`; app-ci's six create/remove lines renamed, as are the two dev scripts. GREEN 22/22. FR-009 proven without disturbing the shared local Keycloak (rh120- stand-ins): Keycloak 26.8.2 on a fresh 19 store took all 237 Liquibase changesets with 0 errors, imported the dev realm and signed a user in. app-e2e: CI.
- [x] T034 [US5] Docs: the Keycloak move section (counts: users, clients, roles, credentials), and the T001 US5 hits
  (README, local-dev, Server-Setup, keycloak README, the openwiki pages).
  **Done**: `infrastructure-as-code/docker/keycloak/README.md` gains "Moving the store to PostgreSQL 19" (all-table seed comparison with Keycloak stopped; key set realm/client/user_entity/credential/keycloak_role/user_role_mapping/keycloak_group/user_group_membership/component/databasechangelog for the live check; sign-in with an existing password). The T001 hits renamed: README, local-dev (with a note for existing developers), Server-Setup, devcontainer (a current statement, so renamed), keycloak README, compose.dev.yaml, auth.env.example, openwiki keycloak/local-dev. `prod-reboot-resilience.md:119` is a finished feature 029 procedure: history, unchanged. Wiki: keycloak (new section, store claim and description corrected), repository, devcontainer, local-dev, server-setup, prod-control-tower recorded.
- [x] T035 [US5] Local rehearsal with a realm that carries users, plus sign-in after the restore.
  **Done (2026-12-17)**: the README's own 7 blocks against an rh120- 18 store holding a real Keycloak 26.8.2 schema with the dev realm (realm 2, client 21, user_entity 6, credential 3, keycloak_role 92, user_role_mapping 13, component 35, databasechangelog 237): `SIGNIN-18 OK`, the two expected restore errors, `COUNTS-EQUAL`, `SIGNIN-19-RESTORED OK` (same password), `LIVE-COUNTS-EQUAL`, log errors 0, rollback to 18.7 `ROLLBACK-COUNTS-EQUAL` and `SIGNIN-18-ROLLBACK OK`, fresh 19 `SIGNIN-19-FRESH OK`.
- [x] T036 [US5] Open the PR (`… (120 US5) [Partial Feature]`), DO NOT MERGE until the volume is pre-seeded.
  **Done**: PR #1280 opened, held until the pre-seed; merged on the operator's word as `f2ec1ea2`.
- [x] T037 [US5] (after merge) Operator production move; record the evidence on #1269.
  **Done (2026-12-17)**: pre-seed 18.7 → 19 (Keycloak stopped; the role/database pair the only restore errors; `COUNTS-EQUAL`); after the redeploy the store on `mcm-postgres:19`, healthy, 19.0, only `keycloak-store-postgres-v19-data` mounted, `LIVE-COUNTS-EQUAL` (client 20 · component 35 · credential 3 · databasechangelog 237 · keycloak_group 0 · keycloak_role 92 · realm 2 · user_entity 5 · user_group_membership 0 · user_role_mapping 12), 0 error lines in the Keycloak log; the operator signed out and back in with their existing password. Recorded on #1269. All five databases run 19.

## Phase 8: User Story 6 - The 18 image is retired (P6), its own PR

- [x] T038 [US6] Guard RED: the image table holds only `mcm-postgres:19`, and `infrastructure-as-code/docker/postgres`
  does not exist. **Verify RED** → fails.
  **Done**: `postgres-image.guard` IMAGES holds only `mcm-postgres:19` and asserts the retired `infrastructure-as-code/docker/postgres` does not exist; `in-tree-image-scan.guard` scans and removes 19 alone and fails on any other `mcm-postgres:<n>` in the job; `renovate-workflow.guard` asserts the successor (no rule names the deleted Dockerfile; the 19 Dockerfile has no ceiling and its major stays approval-gated). RED 202/206 (4 failures, each for its own reason).
- [x] T039 [US6] Delete `infrastructure-as-code/docker/postgres/` (move `rehearse-volume-move.sh` into history or
  delete it with its Nx target), drop the 18 tag from `postgres-image`, the in-tree job and the Renovate hold.
  **Verify GREEN**: the guards → 0 failures.
  **Done**: deleted `infrastructure-as-code/docker/postgres/` (Dockerfile, `rehearse-volume-move.sh`) and `postgres-19/rehearse-major-move.sh` (it needs mcm-postgres:18; its result is research R8), with their Nx targets; `postgres-image` builds 19 only; the in-tree job builds, scans, gates and removes 19 only; the Renovate hold rule removed. Test fixtures and comments that described 18 as current updated (infra-image-scan.test, host-runner-shared-state, langfuse shared-pin messages, allowlist note). GREEN 206/206.
- [x] T040 [US6] Docs: `docs/MCM-Architecture.md:629`, the infra-image-scanning runbook and its wiki page, and a
  runbook note on retiring the 18 volumes after the soak (US6-AC2).
  **Done**: `docs/MCM-Architecture.md` row (every service on `mcm-postgres:19`, 18 retired); `docs/runbooks/infra-image-scanning.md` section rewritten (one tag, the next major is a new directory and tag beside 19, the rehearsals retired) plus **"Retiring the 18 volumes, after the soak"** (the five names, by hand, one at a time after checking no container uses it, no rollback afterwards) (US6-AC2). Wiki: infra-image-scanning (rewritten), system-overview, mc-service, mcp-servers, wiki-maintenance recorded.

---

## Phase 9: Polish

- [x] T041 **Close-out re-search**: re-run T001's searches for the old identifiers. Every remaining hit in a doc that
  states current procedure is fixed or justified here.
  **Done**: T001's searches re-run. Every remaining hit is justified: the pre-flight lines of the finished one-time move sections (dev-usage.md §10, prod-control-tower 637, keycloak README 230) describe the state before each move; the rollback volume names in each move section, the infra-image-scanning retirement note and local-dev's "old volume" notes are deliberate; `Phase-15-Operator-Checklist.md` is marked a historical record; `prod-reboot-resilience.md:119` is a finished feature 029 procedure; the 081 US8b section is marked history; guard comments record their history. `infrastructure-as-code/docker/postgres-19/Dockerfile`'s header still mentions the 18 directory: left untouched on purpose, because it is the build context of all five stacks and this PR otherwise changes no file any stack deploys from (so merging it redeploys nothing).
- [x] T042 Run quickstart.md validation end to end.
  **Done (2026-12-17)**: `pnpm nx postgres-image` built `mcm-postgres:19` only; `postgres (PostgreSQL) 19.0`, `/usr/local/bin/gosu: No such file`, `/usr/local/sbin/gosu`, `70`; Trivy (shim) 22 findings, 0 blocking, "Infra-image gate passed"; the three guards 206/206; the US6 search returns only the T041-justified history; image removed. US2-US5 validated per stack (T018/T023/T029/T035) and in production (T019/T025/T031/T037). quickstart.md updated for the retirement.
- [x] T043 **Record the test count**: `node scripts/backlog.mjs record-tests --spec specs/120-postgres-19-upgrade
  --point close-out`; record the count, the delta and the exit code.
  **Recorded 2026-12-17**: 6937 test declarations at `5104256` (nodeTest 2945, jest 2160, playwright 214, pytest 1212, rust 348, maestro 47, rego 9, shell 2): **+5 over the 6932 baseline** at `b633264` (+1 in this PR over its merge base `f2ec1ea`); posted on proposal #1269; exit 0.
- [x] T044 **Open the PR** for US6 with the title ending `[Full Feature]`; tick this task in the branch's last commit.
  **Done**: the US6 PR opened with the title ending `[Full Feature]`; this tick is in the branch's last commit.

---

## Dependencies & Execution Order

- US1 → (US2 → US3 → US4 → US5, strictly in order: one production stack at a time, the identity provider last) → US6.
- US2-US5 are each mergeable only after that stack's operator pre-seed; each depends on US1 being merged.
- Within a story: guard RED → move → GREEN → runbook → rehearsal → PR → operator.

### Parallel Opportunities

- US1: T008 (docs) can run alongside T005-T007. Guards share no file except T003/T014, which are sequential.
- Stories are serial by design (SC-002).

## Implementation Strategy

MVP = US1: it is mergeable at once and removes the dashboard's pending row without moving any data. Each later
story is one PR and one maintenance window.

---

description: "Task list for feature 119: Postgres without the vulnerable privilege-drop helper"
---

# Tasks: Postgres without the vulnerable privilege-drop helper

**Input**: Design documents from `specs/119-postgres-su-exec/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Test tasks carry **Verify RED**; their paired
implementation tasks carry **Verify GREEN**. Documentation and config tasks use "Done when".

All commands run from the worktree root `/home/coder/worktrees/119-postgres-su-exec`.

## Phase 1: Setup

- [x] T001 **Doc-impact sweep** (constitution "Documentation"). Terms: `postgres:18.7-alpine3.23`,
  `postgres:18-alpine`, `gosu`, `CVE-2025-68121`, `BUILT_IMAGE_NAMES`, `postgres:18.3-alpine3.23`. Command, per
  term: `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'`.
  Results:
  - `docs/MCM-Architecture.md:629` (agent store image) → T023
  - `docs/runbooks/infra-image-scanning.md:51,56` (`BUILT_IMAGE_NAMES` partition) → T024
  - `openwiki/runbooks/infra-image-scanning.md:122-148,340-350` → refreshed from its resource in T025
  - `openwiki/architecture/system-overview.md` (resource `docs/MCM-Architecture.md`) → refreshed in T025
  - `docs/runbooks/Server-Setup-Runbook.md:348` → no change: the forge host's own `forgejo-db`, not a stack in this repository
  - `docs/runbooks/prod-control-tower.md:485,543,658` → no change: the dated 081 US8b cutover procedure (history)
  - `openwiki/projects/infrastructure-stacks.md:517`, `openwiki/projects/mcp-servers.md:172` → no change: they describe
    `BUILT_IMAGE_NAMES`, which is unchanged; the new list is documented in the scanning runbook (T024)
  - `.specify/memory/constitution.md:274,494` → no change: research R8 (stale since 18.7, still PostgreSQL; an edit
    needs operator approval)

---

## Phase 2: Foundational

- [x] T002 Add the Nx target `postgres-image` to `infrastructure-as-code/project.json`: `docker build -t mcm-postgres:18
  infrastructure-as-code/docker/postgres`, uncached (it depends on the base digest and the Alpine index).
  - **Done when**: `pnpm nx show project infrastructure-as-code --json` lists `postgres-image`.
  - **Recorded 2026-12-13**: target added (uncached), with `postgres-volume-rehearsal` beside it; `pnpm nx postgres-volume-rehearsal` ran it as a dependency.

**Checkpoint**: the build entry point exists.

---

## Phase 3: User Story 1 - No database ships the vulnerable helper (Priority: P1) 🎯 MVP

**Goal**: every PostgreSQL service runs `mcm-postgres:18`, which has no gosu binary.

**Independent Test**: quickstart.md steps 1 and 2.

### Tests for User Story 1 ⚠️

- [x] T003 [P] [US1] Write `scripts/__tests__/postgres-image.guard.test.mjs` asserting contracts/postgres-image.md
  items 1 to 8: the Dockerfile's single digest-pinned 18-line `FROM`; `rm` of `/usr/local/bin/gosu` and nothing
  re-created there; `/usr/local/sbin/gosu -> /sbin/su-exec`; `--repositories-file` with dl-cdn and no write to
  `/etc/apk/repositories`; the two build-time assertions; no `USER`/`ENTRYPOINT`/`CMD`/`ENV PGDATA`/`VOLUME`; no
  `image: postgres:` under `infrastructure-as-code/`; every `mcm-postgres:18` service has `build` resolving to
  `infrastructure-as-code/docker/postgres` and `pull_policy: build`. It must also fail on a count of zero services.
  - **Scenarios covered**: US1-AC2 (every service on the variant), US1-AC3 (startup logic unchanged, by construction)
  - **Verify RED**: `node --test scripts/__tests__/postgres-image.guard.test.mjs` → expected: failing — the Dockerfile
    does not exist and 14 `image: postgres:` references remain
  - **Recorded 2026-12-13**: RED on the pre-change tree: 7 of 7 failing (no Dockerfile, 14 official refs).
- [x] T004 [P] [US1] Update `scripts/__tests__/langfuse-postgres-shared-pin.guard.test.mjs` at the cause (FR-009): the
  pairing test asserts identical `image` AND `build` for `langfuse-postgres` and `unleash-postgres`; the 18-line test
  reads the tag and digest from the `FROM` of the Dockerfile that `build` resolves to. Keep the mount and volume tests
  unchanged. Rewrite the header comment's premise.
  - **Scenarios covered**: US1-AC2; edge case "two observability databases share one image"
  - **Verify RED**: `node --test scripts/__tests__/langfuse-postgres-shared-pin.guard.test.mjs` → expected: failing —
    no `build` on either service, and no Dockerfile to read the `FROM` from
  - **Recorded 2026-12-13**: the first RED run passed vacuously (two absent `build` keys compare equal), so the pairing test now also asserts `build` on both services; the 18-line test reads the `FROM`.

### Implementation for User Story 1

- [x] T005 [US1] Create `infrastructure-as-code/docker/postgres/Dockerfile` per contracts/postgres-image.md and
  research R2/R3, `FROM postgres:18.7-alpine3.25@sha256:160c9d77c84f677c94b26bd4756374f9e5a482a2d225b727776e4d8ad864bf58`
  (data-model.md PostgreSQL image variant.Base, .Helper). Header comment: why the variant exists, and why the
  replacement is NOT at the old path.
  - **Verify GREEN** (Dockerfile half): `pnpm nx postgres-image infrastructure-as-code --output-style=static` builds;
    quickstart.md step 1 prints `/sbin/su-exec` and `70`
  - **Recorded 2026-12-13**: built; `readlink /usr/local/sbin/gosu` = `/sbin/su-exec`, `gosu postgres id -u` = 70, `/usr/local/bin/gosu` absent.
- [x] T006 [US1] Repoint all 14 services (data-model.md PostgreSQL service.build, .image, .pull_policy) in
  `infrastructure-as-code/docker/keycloak/compose.yaml`, `keycloak/compose.prod.yaml`, `agent-db/compose.yaml`,
  `agents/compose.prod.yaml`, `dev-usage/compose.yaml` (3), `dev-usage/compose.prod.yaml` (3),
  `observability/compose.yaml` (2), `observability/compose.prod.yaml` (2). Keep every other key, comment and mount.
  - **Verify GREEN**: `node --test scripts/__tests__/postgres-image.guard.test.mjs scripts/__tests__/langfuse-postgres-shared-pin.guard.test.mjs`
    → 0 failures; then `docker compose -f <each changed file> config -q` exits 0 for each (with the env stubs the
    stacks need)
  - **Recorded 2026-12-13**: 14 services repointed, plus the dev-usage integration seed container (`SEED_IMAGE` → `mcm-postgres:18`, built by the preceding `compose create`). Guards: 12/12 pass. `compose config` with stubbed env: all 8 files exit 0 and every build context resolves to `infrastructure-as-code/docker/postgres`.
- [x] T007 [US1] Scan the built image (quickstart.md step 2, dev-container Trivy recipe).
  - **Done when**: 0 fixable Critical, CVE-2025-68121 absent; the counts are recorded in this task.
  - **Recorded 2026-12-13**: Trivy 0.77.0 (ghcr DB): 0 findings of any severity (`{}`); CVE-2025-68121 absent.

**Checkpoint**: US1 complete. No service ships gosu.

---

## Phase 4: User Story 2 - Existing data starts unchanged (Priority: P1)

**Goal**: production volumes start on the variant with no migration.

**Independent Test**: quickstart.md step 3.

### Tests for User Story 2 ⚠️

- [x] T008 [US2] Write `infrastructure-as-code/docker/postgres/rehearse-volume-move.sh` and the Nx target
  `postgres-volume-rehearsal` in `infrastructure-as-code/project.json`. For each production base named in the script
  (the two digests in data-model.md), it creates a throwaway volume with the base, writes 1000 rows, records count and
  checksum, removes the container, starts the volume on `mcm-postgres:18`, compares, requires "Skipping
  initialization" in the log, and removes everything it created. Exit non-zero on any mismatch.
  - **Scenarios covered**: US2-AC1, US2-AC2
  - **Verify RED**: `docker rmi mcm-postgres:18; bash infrastructure-as-code/docker/postgres/rehearse-volume-move.sh`
    → expected: exits non-zero — `mcm-postgres:18` not present (the script refuses to build it itself; the target
    depends on `postgres-image`)
  - **Recorded 2026-12-13**: RED: with `mcm-postgres:18` removed the script exits 2 ("not present. Build it first").

### Implementation for User Story 2

- [x] T009 [US2] Wire `postgres-volume-rehearsal` to `dependsOn: ["postgres-image"]` and run it.
  - **Verify GREEN**: `pnpm nx postgres-volume-rehearsal infrastructure-as-code --output-style=static` → both bases
    `same=yes`, exit 0. Record the output in this task (FR-010).
  - **Recorded 2026-12-13**: both bases `before=1000:f138b8f3… after=1000:f138b8f3… same=yes skipped-init=yes pid1-user=postgres`; exit 0; nothing left behind.
- [x] T010 [US2] Run the existing tiers that start PostgreSQL on the variant: `MCM_REQUIRE_LIVE_STACK=1 pnpm nx
  dev-usage-integration infrastructure-as-code --output-style=static` (builds the variant through compose, including
  the two one-shot jobs).
  - **Done when**: it passes with no skips; the counts are recorded here.
  - **Recorded 2026-12-13**: `MCM_REQUIRE_LIVE_STACK=1`: 23 tests, 23 pass, 0 fail, 0 skipped; compose built `mcm-postgres:18` for the database and both one-shot jobs.

**Checkpoint**: US2 complete before merge. Its production half is T029 (after merge).

---

## Phase 5: User Story 3 - Scanned where built, kept current (Priority: P2)

**Goal**: CI builds and judges the variant with the existing pipeline; the allowlist entries go.

**Independent Test**: the PR's own `in-tree-image-scan` job and required `infra-image-scan` check.

### Tests for User Story 3 ⚠️

- [x] T011 [P] [US3] In `scripts/__tests__/infra-image-scan.test.mjs`, add: `image: mcm-postgres:18` is not enumerated;
  `IN_TREE_IMAGE_NAMES` is exactly `['mcm-postgres']` and disjoint from `BUILT_IMAGE_NAMES`; a different bare local
  name (`image: other-local:1`) is still enumerated.
  - **Scenarios covered**: US3-AC1 (the sweep does not try to pull the variant; FR-006)
  - **Verify RED**: `node --test scripts/__tests__/infra-image-scan.test.mjs` → expected: failing —
    `IN_TREE_IMAGE_NAMES` is not exported, and `mcm-postgres:18` is enumerated
  - **Recorded 2026-12-13**: RED: the suite failed to load (`IN_TREE_IMAGE_NAMES` not exported). Also added: the real tree enumerates no postgres image.
- [x] T012 [P] [US3] Write `scripts/__tests__/in-tree-image-scan.guard.test.mjs` asserting contracts/in-tree-image-scan.md:
  job `in-tree-image-scan` exists in `.forgejo/workflows/infra-image-scan.yml`, `runs-on: kvm`, `needs: [changes]`,
  builds with `pnpm nx postgres-image infrastructure-as-code`, scans with `--image mcm-postgres:18`, runs the gate,
  and removes its image; the required `infra-image-scan` job lists it in `needs`, has `if: always()`, and its first
  step fails on any in-tree result other than success (or skipped while `RUN_SCAN` is false).
  - **Scenarios covered**: US3-AC1, US3-AC2
  - **Verify RED**: `node --test scripts/__tests__/in-tree-image-scan.guard.test.mjs` → expected: failing — no such job
  - **Recorded 2026-12-13**: RED: 3 of 3 failing (no job). It also asserts that the required job fails closed when `changes` itself failed, which `if: always()` would otherwise turn into a success.
- [x] T013 [P] [US3] Add to `scripts/__tests__/postgres-image.guard.test.mjs`: no entry in
  `security/infra-images/allowlist.yaml` keys an `^postgres:` image with id `CVE-2025-68121` (FR-008).
  - **Scenarios covered**: US3-AC4
  - **Verify RED**: `node --test scripts/__tests__/postgres-image.guard.test.mjs` → expected: that test fails — two entries remain
  - **Recorded 2026-12-13**: RED: 1 failing (two entries remain).

### Implementation for User Story 3

- [x] T014 [US3] Add `IN_TREE_IMAGE_NAMES` to `scripts/infra-image-scan.mjs` and skip it in `enumerateImages`, beside
  `BUILT_IMAGE_NAMES`, with a comment naming the scanner that owns it.
  - **Verify GREEN**: `node --test scripts/__tests__/infra-image-scan.test.mjs` → 0 failures;
    `node scripts/infra-image-scan.mjs --list` no longer lists any `postgres:` or `mcm-postgres` ref
  - **Recorded 2026-12-13**: 30/30 pass; `--list` names no `postgres:` or `mcm-postgres` ref.
- [x] T015 [US3] Add the `in-tree-image-scan` job to `.forgejo/workflows/infra-image-scan.yml` and make the required
  job depend on it, per contracts/in-tree-image-scan.md, following the host-runner rules (job-private
  `DOCKER_CONFIG`, Trivy and `TRIVY_CACHE_DIR` under `runner.temp`, job-private pnpm, cleanup in `always()` steps,
  `ci-log-step.sh` wrappers, failure digest).
  - **Verify GREEN**: `node --test scripts/__tests__/in-tree-image-scan.guard.test.mjs scripts/__tests__/host-runner-shared-state.guard.test.mjs`
    → 0 failures; then the workflow-wide gates `node scripts/check-toolchain-consistency.mjs` and
    `node scripts/check-ci-digest-coverage.mjs` pass
  - **Recorded 2026-12-13**: job added (skipped at job level on a non-infra PR so it does not occupy `kvm`); `host-runner-shared-state` updated at the cause (7 → 8 host jobs with a private `DOCKER_CONFIG`). Guards 190/190 with the renovate-workflow suite; toolchain-consistency and ci-digest-coverage gates pass.
- [x] T016 [US3] Delete both CVE-2025-68121 PostgreSQL entries from `security/infra-images/allowlist.yaml`
  (data-model.md retired entries), leaving a tombstone comment that names this feature.
  - **Verify GREEN**: `node --test scripts/__tests__/postgres-image.guard.test.mjs` → 0 failures;
    `node scripts/check-infra-image-findings.mjs --selftest` passes
  - **Recorded 2026-12-13**: both entries replaced by a tombstone comment; guard 8/8; gate `--selftest` passes.
- [x] T017 [US3] Confirm dependency updates still reach the base (research R7).
  - **Done when**: `renovate.json` has no `enabledManagers` and no `dockerfile` manager override that excludes
    `infrastructure-as-code/docker/postgres/Dockerfile`, and the stateful-major rule matches `postgres` by depName.
    Recorded here.
  - **Recorded 2026-12-13**: `renovate.json` has no `enabledManagers` and no `dockerfile` override; the stateful-major rule is `matchDatasources: [docker]`, `matchPackageNames: [postgres, …]`, which covers a Dockerfile `FROM`.

**Checkpoint**: all three stories complete.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [x] T018 Run the whole scripts suite and the other gates the diff touches: `node --test scripts/__tests__/*.test.mjs`
  (compare the skip count with `main`'s), `node scripts/check-komodo-sync.mjs`, `node scripts/check-prod-restart-policy.mjs`,
  `node scripts/check-topology-scrub.mjs` if present.
  - **Done when**: 0 failures and no new skips; counts recorded here.
  - **Recorded 2026-12-13**: `node --test scripts/__tests__/*.test.mjs`: 3150 tests, 3148 pass, 2 fail, 0 skipped. One failure was the stale wiki page (fixed in T025). The other, `cc-usage-findings`, passes when run alone, here and on `main` (a load-timing flake in its fake store). `check-komodo-sync`, `check-prod-restart-policy` and `check-topology-scrub` pass.
- [x] T019 Bring up the local auth stack on the variant: `pnpm nx up-auth infrastructure-as-code`, confirm
  `keycloak-store-postgres` runs `mcm-postgres:18` and Keycloak becomes healthy, then stop it.
  - **Done when**: recorded here.
  - **Recorded 2026-12-13**: run as an ISOLATED copy (project `auth119`, container names, ports, networks and volumes reset), because the shared dev auth stack was in use by other sessions. `keycloak-store-postgres` ran `mcm-postgres:18` as `postgres`, Keycloak became healthy and imported the realm, and the copy was removed with its volumes. Bind-mount sources must be under `/workspaces/mcm` for the daemon to see them; a worktree path arrives as an empty directory.
- [x] T020 [P] Make sure CI's Keycloak jobs can build: confirm the app-ci jobs that run
  `docker compose … keycloak/compose.yaml -f keycloak/compose.ci.yaml up` pass `keycloak/compose.yaml` first (so
  `../postgres` resolves) and do not pass `--pull always` or `--no-build`.
  - **Done when**: each invocation's flags are recorded here.
  - **Recorded 2026-12-13**: app-ci.yml:621, 1151 and 2293 bring the auth stack up with `-f stacks/auth.compose.yaml -f keycloak/compose.ci.yaml up -d --wait` (the stack includes `keycloak/compose.yaml`, so `../postgres` resolves); no `--pull always` and no `--no-build` anywhere in CI. `agent-stack.mjs --no-build` applies only to its own images and is refused under CI.
- [x] T021 [P] Check the CI step ceilings and digest coverage know the new job (`scripts/ci-step-ceilings.tsv`,
  `scripts/check-ci-digest-coverage.mjs`), adding an uncalibrated entry only if a gate requires one.
  - **Done when**: both gates pass.
  - **Recorded 2026-12-13**: no gate requires a ceiling row (the file is generated from app-e2e samples); the new steps run on the job's `CI_STEP_TIMEOUT_SECONDS: 900` backstop. Both gates pass.
- [x] T022 Run quickstart.md steps 1 to 4 end to end on the final tree.
  - **Done when**: every expected result holds; recorded here.
  - **Recorded 2026-12-13**: step 1 `/sbin/su-exec`, `70`; step 2 through the real orchestrator (Trivy shim): 1 image, 0 findings, gate exit 0; step 3 = T009; step 4 = T018 and T010. Step 3 now names the Nx target.
- [x] T023 [P] Update `docs/MCM-Architecture.md` (the agent store row, and wherever the PostgreSQL image is named) to
  `mcm-postgres:18` and one line on why.
  - **Done when**: no current-procedure doc names the official image for a stack in this repository.
  - **Recorded 2026-12-13**: the agent store row names `mcm-postgres:18` and why.
- [x] T024 [P] Add an "Images built in the tree" section to `docs/runbooks/infra-image-scanning.md`: the
  `IN_TREE_IMAGE_NAMES` partition, the `in-tree-image-scan` job, why the replacement helper is not at the old path
  (research R3), and that the CVE-2025-68121 entries were retired.
  - **Done when**: the section exists and names this feature.
  - **Recorded 2026-12-13**: section "Images built in the tree — `mcm-postgres:18` (feature 119)" added.
- [x] T025 Refresh every stale wiki page: `node scripts/wiki-refresh.mjs --stale`, then `--diff`, edit, `--record` per
  page (`.claude/skills/wiki-refresh/SKILL.md`).
  - **Done when**: `--stale` prints nothing and `node scripts/check-openwiki-okf.mjs` passes.
  - **Recorded 2026-12-13**: 5 pages recorded: `runbooks/infra-image-scanning.md` edited (description, partition, and its live-inventory paragraph, which still counted the two postgres entries); `system-overview`, `mc-service`, `mcp-servers` and `wiki-maintenance` fingerprint-only. `--stale` clean; okf 78 conformant; governance passes.
- [x] T026 **Close-out re-search**: re-run T001's searches for `postgres:18.7-alpine3.23` and `postgres:18-alpine` in docs
  and in `infrastructure-as-code/`; every hit that states current procedure is fixed, or justified here.
  - **Recorded 2026-12-13**: remaining hits are T001's dispositions (Server-Setup-Runbook:348 forgejo-db; prod-control-tower history; the runbook's 18.[36] example in its history). No current-procedure hit remains.
- [x] T027 **Open the PR** from a real branch (`git push origin HEAD:119-postgres-su-exec`, then
  `node scripts/forge-pr.mjs open`). Tick this task in the branch's LAST commit and quote the branch, the PR number and
  that commit's sha. CI evidence goes in the PR's closing comment, never here.
  - **Recorded 2026-12-13**: branch `119-postgres-su-exec`, PR #1264, implementation commit `a4086afe`; this tick is the branch's last commit.
- [x] T028 (after merge) Watch the merge's app-ci and cd-deploy runs to completion with `node scripts/ci-status.mjs`.
  - **Recorded 2026-12-14**: merge `548d6997`: every required context passed, plus the advisory `in-tree-image-scan`, `dev-usage-integration` and `dast`; app-ci's `trigger-cd` dispatched cd-deploy run 9923 (`build-deploy`), which passed, including its issuer + app health probe.
- [x] T029 (after merge) Production check (FR-011, quickstart.md step 5): cd-deploy's health probe passed; the usage
  store answers (`node scripts/cc-usage.mjs doctor`); the assistant answers a turn; Langfuse and Unleash are healthy.
  Record the results in the closing comment on item #1262 and close it. On a failure, revert the merge (data-model.md
  state transitions).
  - **Recorded 2026-12-14**:
    - Before the operator's check: cd-deploy's health probe passed; the usage store returned live reads; Langfuse `/api/public/health` returned 200.
    - Operator, on the prod host: all 7 containers run `mcm-postgres:18`, healthy, with `/usr/local/sbin/gosu -> /sbin/su-exec` and no `/usr/local/bin/gosu`. All 5 database servers logged "Skipping initialization" (existing volumes). Keycloak has 2 realms, Unleash has 3 features and reports `{"health":"GOOD"}`.
    - Assistant turn: not applicable. The gateway's checkpoints are in memory (spec 102) and no code reads `AGENT_DB_URL`, so a turn does not touch Postgres. That store's volume test is its "Skipping initialization".
    - Results are on item #1262, which is closed.
- [x] T030 (after merge) Remove the worktree after the link check in the worktree-hygiene note, and the local
  `mcm-postgres:*` scratch images.
  - **Recorded 2026-12-14**: the link check printed nothing; worktree and branch removed. `mcm-postgres:18`, the scratch variants and the 3.25 base image removed. `postgres@sha256:0115267a…` was kept because another container still uses it.

---

## Dependencies & Execution Order

- T001 done. T002 before T005 and T009.
- US1: T003, T004 (RED) → T005 → T006 (GREEN) → T007.
- US2 needs T005: T008 (RED) → T009 (GREEN) → T010 (needs T006).
- US3: T011, T012, T013 (RED) → T014, T015, T016 (GREEN) → T017. T016 deletes the entries only after T007 shows the
  variant scans clean.
- Polish after all stories. T027 last before merge; T028 to T030 after.

## Parallel Example

```bash
# RED tests, independent files:
T003 postgres-image.guard.test.mjs   T004 langfuse-postgres-shared-pin.guard.test.mjs
T011 infra-image-scan.test.mjs       T012 in-tree-image-scan.guard.test.mjs
```

## Implementation Strategy

US1 and US2 together are the deliverable: the variant is useless if it cannot read existing data, and
both are P1. US3 lands in the same PR, because deleting the allowlist entries without the in-tree scan
would leave the image we build scanned by nothing. One PR: a failure in any part is attributable to its
own job (PR batching rule).

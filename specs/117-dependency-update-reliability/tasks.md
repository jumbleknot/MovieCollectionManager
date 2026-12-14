---

description: "Task list for feature 117: dependency update reliability"
---

# Tasks: Dependency update reliability

**Input**: Design documents from `specs/117-dependency-update-reliability/`. Those are [plan.md](plan.md),
[spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/)
and [quickstart.md](quickstart.md).

**Prerequisites**: the plan (R1 to R13, plus the owner decisions of 2026-12-13 recorded in R6, R8 and R11)

**Tests**: REQUIRED (constitution "Test-Driven Development", NON-NEGOTIABLE). Every test task and its
paired implementation task use the TDD checkpoint format in `docs/templates/feature-test-tasks-template.md`.
Documentation, config and operator tasks use the "Done when" form.

**Organization**: tasks are grouped by user story. Phases run in **delivery order**, not in strict
priority order. US7 (P3, the helpers) comes before US5 and US6 because both import its functions
(plan, "Delivery slices"). Each phase that ends a delivery slice ends with an **Open the PR** task.

**Running tests**: `node --test` options go **before** the path. `node --test <file> --test-name-pattern x`
runs every test (AGENTS.md instrument trap). Read the `skipped` count in every summary. A skipped
test exits 0.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 to US8, the user stories in spec.md

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: an isolated worktree, a baseline, and the doc-impact sweep

- [x] T001 Work from the existing worktree `/home/coder/worktrees/117-dep-reliability` (branch
  `117-dependency-update-reliability`). For each delivery slice, cut a slice branch from it, e.g.
  `117-us1-complete-tool-bumps`. Check [[worktree-symlink-relink-trap]] before symlinking or installing
  `node_modules`, and run `CI=true pnpm install --frozen-lockfile` before any `pnpm nx` target or any
  script that imports `yaml` or `ajv`.
  - **Done when**: `node --test scripts/__tests__/refresh-pinned-sha256.test.mjs` passes in the worktree, with `skipped 0`.
- [x] T002 **Doc-impact sweep** (constitution "Documentation"). This feature changes the meaning of:
  "auto-merge" / `automerge` (nothing auto-merged before; policy-named PRs now do), the Renovate group
  names (`docker base images`, `ci actions`, `cargo deps`, `python deps`, `js patch/minor`,
  `nx monorepo`, `openwiki generator`, `playwright pin`, `tamagui`, `pnpm pin`, `rust toolchain`,
  `uv pin`, `python toolchain` and `docker digest pins` are replaced by `ci tooling`, `docker images`,
  `patch and minor` and lock file maintenance), `check-override-consistency.mjs` ("uncapped" floors
  failed nowhere before; now they fail unless exempted), `refresh-pinned-sha256.mjs` (it now runs inside
  Renovate and covers cargo-llvm-cov), `ci-mobile-agent-flows.sh` and `mobile-flows.mjs` (agent flows now
  have tiers), the dashboard rule "ticking … the one sanctioned interaction" (a second, automated ticker),
  `renovate-health` (new sections) and `renovate-verdict` (it judges the job, not the run).
  - [x] Searches run on 2026-12-13 with `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'`,
    for these terms: `auto-merge`, `automerge`, `Nothing auto`, every old group name above,
    `uncapped`, `refresh-pinned-sha256`, `check-override-consistency`, `ci-mobile-agent-flows`,
    `mobile-flows.mjs`, `sanctioned interaction`, `rebase-branch`, `renovate-health`, `renovate-verdict`.
  - Hits and dispositions:
    - `docs/runbooks/renovate.md`. Hits: :23, :26, :95 to :145 (the slot and priority allocation
      between groups), :158, :173, :218, :403, :534, :663, :680, :719 to :818 (the `docker base images`
      and `docker digest pins` split), :926, :942, :1060, :1073, :1126, :1139 to :1162 (the
      position-sensitive `python toolchain` rule), :1247, :1267, :1297, :1319, :1420 to :1427 → T062
    - `openwiki/runbooks/renovate.md`. Hits: :30, :91, :115 to :142, :199, :200, :222, :258, :264,
      :272, :330 to :366, :410, :449, :461, :524, :535, :673, :701, :726 → T063 (wiki-refresh, okf V17)
    - `openwiki/projects/ci-cd-pipeline.md` :96, :159, :179, :212 → T064. The :179 and :212 lines are
      dated measurements: no change, except where the text states the current group set.
    - `openwiki/projects/sast.md` :339, :365, :528, :556, :568, :599 (uncapped floors pass), :747 → T064
    - `docs/runbooks/sast-scanning.md` :320, :405, :464 → T065
    - `openwiki/runbooks/sast-scanning.md` :230, :367 → T064
    - `openwiki/runbooks/infra-image-scanning.md` :530 (refresh is no longer hand-run) → T064
    - `openwiki/projects/design-system.md` :129, :257 (`js patch/minor` and the last-matching-groupName rule) → T064
    - `openwiki/projects/repository.md` :44 (Node rides `ci actions` and `docker base images`) → T064
    - `docs/runbooks/e2e-testing.md` :838 and `docs/runbooks/devcontainer.md` :955 (`playwright pin` group) → T065
    - `openwiki/runbooks/e2e-testing.md` :325 → T064
    - `docs/runbooks/wiki-maintenance.md` :584, `openwiki/process/wiki-maintenance.md` :195,
      `openwiki/runbooks/wiki-maintenance.md` :302, `openwiki/runbooks/dev-environment-setup.md` :97,
      :106 (`openwiki generator` group) → T065 for docs/, T064 for openwiki/
    - `docs/runbooks/android-emulator.md` :37, :47 and `openwiki/runbooks/android-emulator.md` :20,
      :154, :246 (agent flows gain tiers; model-decision flows never fail the step) → T065, T064
    - `openwiki/invariants/testing-tiers.md` :231, plus its tier table (the mobile model-decision tier) → T064
    - `docs/MCM-Learnings.md` :432 ("`automerge: false` everywhere … a human merges") → T065
    - `docs/MCM-Learnings.md` :355, :447 (renovate-health schedule and what it reads) → no change: still true
    - `docs/runbooks/wiki-maintenance.md` :608, `openwiki/runbooks/wiki-maintenance.md` :568 ("never auto-merged") → no change: about wiki PRs, which stay human-merged
    - `AGENTS.md` :152 → no change: about wiki maintenance PRs
    - `docs/runbooks/Server-Setup-Runbook.md` :533 → no change: a different subject ("Nothing automated uses it")
    - `docs/runbooks/e2e-testing.md` :538 to :569, `docs/runbooks/ci-evidence-pipeline.md` :246,
      `openwiki/runbooks/ci-evidence-pipeline.md` :52, `openwiki/invariants/feature-validation-checklist.md` :43,
      `openwiki/runbooks/android-emulator.md` :63, :100, :130, :153, :316, :465 → no change: the script
      names and the retry bound do not change
- [x] T003 **Record the test baseline** (feature 108, FR-027). Before the first code task, run
  `node scripts/backlog.mjs record-tests --spec specs/117-dependency-update-reliability --point baseline`
  and record here the count and the commit it prints. It comments the baseline on proposal #1248. On a
  non-zero exit (3 credential, 4 authorisation, 5 transport), record the counts and the exit code here,
  say so, and continue.
  - **Result (2026-12-13)**: `test declarations at a900a5b: 6732 (nodeTest 2743, jest 2157, playwright 214,
    pytest 1212, rust 348, maestro 47, rego 9, shell 2)`, posted on proposal #1248, exit 0.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: the one piece of shared code that US5, US6 and US7 all edit through. It sits here so no
story reimplements the dashboard edit rule. US1 to US4 do not depend on this phase and may start at once.

- [X] T004 [P] Unit tests for the safe one-character checkbox edit in `scripts/__tests__/renovate-dashboard.test.mjs`:
  find a box by key in a live body; refuse when it is absent, appears twice or is already ticked; the
  written body is the same length and differs by exactly one character; the body is re-read before each
  write; keys come from the body, never from a fixed table (renovate runbook §2). Use an injected `io`,
  as `forge-pr.test.mjs` does.
  - **Scenarios covered**: US7-AC1 precondition (nothing ticked means failure), FR-021 (a re-run does not double-tick), FR-038 (ticks are made from the body)
  - **Verify RED**: `node --test scripts/__tests__/renovate-dashboard.test.mjs` → expected: fails — `Cannot find module '../lib/renovate-dashboard.mjs'`
- [X] T005 Implement `scripts/lib/renovate-dashboard.mjs` (`parseCheckboxes`, `tickCheckbox`, and the
  section names Rate-Limited, Awaiting Schedule, Pending Approval, Pending Status Checks and Open).
  Node built-ins only (research R6) (prerequisite: T004 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-dashboard.test.mjs` → expected: 0 failures, `skipped 0`

**Checkpoint**: the dashboard edit is a tested library. US5, US6 and US7 may build on it.

---

## Phase 3: User Story 1 - Tool version updates arrive complete (Priority: P1) 🎯 MVP

**Goal**: a bot bump of a checksum-guarded tool carries its checksum, and every guarded tool is refreshed (research R1).

**Independent Test**: quickstart §1. `refresh-pinned-sha256.mjs --check` lists cargo-llvm-cov and fails
on a scratch installer that is not in `PINS`. On the first window, `renovate/ci-tooling` is green with no
human commit.

### Tests for User Story 1 (REQUIRED, TDD checkpoint format) ⚠️

- [x] T006 [P] [US1] Extend `scripts/__tests__/refresh-pinned-sha256.test.mjs`:
  (a) `PINS` holds a `cargo-llvm-cov` entry for `scripts/ci-install-cargo-llvm-cov.sh` whose
  `published()` reads the GitHub release-asset `digest`;
  (b) `--check` fails, naming the file, for a fixture tree in which a `scripts/*.sh` assigns
  `*_SHA256_FOR=` and has no `PINS` entry;
  (c) `--write` on a stale cargo-llvm-cov pin rewrites the sha and `*_SHA256_FOR` only when the download
  hash equals the publisher's, and writes nothing when they differ.
  See data-model.md, Checksum pin: `file`, `shaFor`, `published`.
  - **Scenarios covered**: US1-AC1, US1-AC2, US1-AC3, US1-AC4
  - **Verify RED**: `node --test --test-name-pattern "cargo-llvm-cov|unlisted pinned installer" scripts/__tests__/refresh-pinned-sha256.test.mjs` → expected: ≥3 failing, among them `no PINS entry named cargo-llvm-cov` and `expected exit 1 naming ci-install-zz.sh`
- [x] T007 [P] [US1] Extend `scripts/__tests__/renovate-workflow.guard.test.mjs`:
  every `packageRules` entry that covers a custom-regex installer pin (`scripts/ci-install-*.sh`, the
  sast-scan pins, the devcontainer toolchain pins) carries `postUpgradeTasks.commands` equal to
  `["node scripts/refresh-pinned-sha256.mjs --write"]`, with `fileFilters` `["scripts/ci-install-*.sh"]`
  and `executionMode: "branch"`; and `.forgejo/workflows/renovate.yml` sets `RENOVATE_ALLOWED_COMMANDS`
  to exactly one anchored regex matching that command.
  - **Scenarios covered**: US1-AC1 (FR-001)
  - **Verify RED**: `node --test --test-name-pattern "postUpgradeTasks|allowed commands" scripts/__tests__/renovate-workflow.guard.test.mjs` → expected: 2 failing — `no postUpgradeTasks on installer pin rule` and `RENOVATE_ALLOWED_COMMANDS not set`

### Implementation for User Story 1

- [x] T008 [US1] Measure first: does `.devcontainer/toolchain.Dockerfile` carry a cargo-llvm-cov sha256 of
  its own (research R1, "To measure")? Record the answer in this task. If it does, the `PINS` entry in
  T009 gets that file as a second `file`, and T006(a) gains that case before T009.
  - **Done when**: the answer, the command and the line number (or "absent") are recorded here.
  - **Answer (2026-12-13)**: absent. `grep -n -i 'llvm-cov\|sha256' .devcontainer/toolchain.Dockerfile`
    finds cargo-llvm-cov only at :264 (a comment) and :275 (`cargo-llvm-cov@0.9.4` in a `cargo install`
    list), with no sha256. The `PINS` entry has one `file`, and T006(a) needs no extra case.
- [x] T009 [US1] Add the `cargo-llvm-cov` entry to `PINS`, and add the unlisted-installer scan to
  `--check`, in `scripts/refresh-pinned-sha256.mjs`. Update the header comment's installer count
  (prerequisite: T006 verified RED, T008 done).
  - **Fields**: data-model.md, Checksum pin: `Checksum pin.file`, `Checksum pin.shaFor`, `Checksum pin.published`, and both of its Rules (`--check` coverage, `--write` writes only a publisher-matching hash)
  - **Verify GREEN**: `node --test scripts/__tests__/refresh-pinned-sha256.test.mjs` → expected: 0 failures, `skipped 0`. Then `node scripts/refresh-pinned-sha256.mjs --check` exits 0 and names 7 pins.
  - **Result (2026-12-13)**: 18 tests, 0 failures, `skipped 0`. `--check` names 7 pins, and 6 verify
    (cargo-llvm-cov 0.9.4 among them). `rustup-init: fetch failed` because this dev container cannot
    resolve `static.rust-lang.org` (`getent hosts` finds nothing); main's copy of the script fails the
    same way here. guardrails' `renovate-config` job runs `--check` with open egress.
- [x] T010 [US1] Add `postUpgradeTasks` to the installer pin rules in `renovate.json`, and
  `RENOVATE_ALLOWED_COMMANDS` to the `Run Renovate` step env in `.forgejo/workflows/renovate.yml`
  (prerequisite: T007 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-workflow.guard.test.mjs` → expected: 0 failures, `skipped 0`. Then `npx --yes --package renovate@"$(cat .forgejo/renovate-version)" -- renovate-config-validator --strict --no-global renovate.json` exits 0.
  - **Result (2026-12-13)**: the workflow and tamagui guards ran 182 tests, 0 failures, `skipped 0`. The
    renovate 45.25.0 validator printed `Config validated successfully` (exit 0). renovate's own env parser
    turns the `RENOVATE_ALLOWED_COMMANDS` value into `["^node scripts/refresh-pinned-sha256\\.mjs --write$"]`,
    which matches the command. `ruleMatches` in `scripts/lib/renovate-package-rules.mjs` now models
    `postUpgradeTasks`.
- [x] T011 [US1] Live check of the config: dispatch `renovate.yml` with `dryRun=true` on the slice branch
  (`node scripts/forge-pr.mjs dispatch renovate.yml --ref <slice-branch> --input dryRun=true`). Read the
  job log, through `ci-status.mjs failure --run <id>` or the uploaded log, for the config validator passing
  and no `allowedCommands` rejection.
  - **Done when**: the run id and the validator line are recorded here. A dry run cannot exercise `--write`; T072's after-merge check does that.
  - **Result (2026-12-13)**: dispatched on `117-us1-complete-tool-bumps` at 106aa231, forge task 33087
    (bundle `9758--renovate`), `success` in 1m53s. This forge exposes no job logs, and a green run's
    digest bundle carries no step log, so the evidence is the run's published `step-durations.tsv`:
    `renovate-validate-config 36s exit 0` (the strict validator against the branch's renovate.json),
    `renovate 61s exit 0` and `renovate-verdict exit 0`. Renovate parses its global config, including
    `RENOVATE_ALLOWED_COMMANDS`, at startup and exits non-zero on a value it rejects, so exit 0 means
    no rejection. The run judged main's renovate.json (Renovate reads repo config from the default
    branch), so the installer-pin rule itself is exercised only after merge (T072).
- [x] T012 [US1] **Open the PR** for slice 1: `git push origin HEAD:117-us1-complete-tool-bumps`, then
  `node scripts/forge-pr.mjs open` titled `feat(117): tool bumps carry their checksum [Partial Feature]`.
  Before pushing, run the CI targets this diff touches: `node --test scripts/__tests__/*.test.mjs` and
  `node scripts/check-toolchain-consistency.mjs`. Tick this task in the branch's last commit and quote
  the branch, the PR number and the commit sha. CI evidence goes in the PR's closing comment, never here.
  - **Opened (2026-12-13)**: branch `117-us1-complete-tool-bumps`, PR #1249, implementation head 4f69a42d.

**Checkpoint**: US1 is shippable alone (SC-001, SC-002).

---

## Phase 4: User Story 2 - Repo-wide breakage shows on main first (Priority: P1)

**Goal**: an advisory or an uncapped override fails a check on main or before merge, ahead of the weekly
run, and files one item (research R2, R3, R4).

**Independent Test**: quickstart §2. `check-override-consistency.mjs` fails on a scratch uncapped
override. `dependency-advisory-check.mjs --dry-run` prints a verdict. A dispatched Renovate run shows
`advisory-check` finishing before `renovate`.

### Tests for User Story 2 (REQUIRED, TDD checkpoint format) ⚠️

- [x] T013 [P] [US2] Extend `scripts/__tests__/check-override-consistency.test.mjs` and the gate's
  `--selftest` fixtures. Cases:
  - an uncapped keyed floor fails (exit 1) and is named;
  - an uncapped floor listed in `security/override-cap-exemptions.yaml` passes;
  - an exemption missing `reason`, `reviewed` or `owner` fails;
  - an exemption matching no override fails as stale;
  - an uncapped `>=X` plain pin fails, while an exact pin passes;
  - `tools/openwiki-generator/pnpm-workspace.yaml` overrides are read;
  - `agents/*/pyproject.toml` `override-dependencies` without `<` fail, while `constraint-dependencies` are ignored.

  See data-model.md, Override: `location`, `key`, `value`, "Bounded"; and Override exemption: `reason`, `reviewed`, `owner`.
  - **Scenarios covered**: US2-AC4, US2-AC5
  - **Verify RED**: `node --test scripts/__tests__/check-override-consistency.test.mjs` → expected: ≥6 failing, among them `expected exit 1 for uncapped floor form-data@<4.0.6`
  - **RED (2026-12-13)**: 11 failing of 38, among them `expected exit 1 for uncapped floor form-data@<4.0.6`.
    Updated at the cause: case (d) and the plain-pin cap case now use a capped `postcss`, and the
    "uncapped floor is NAMED" case now asserts exit 1.
- [x] T014 [P] [US2] Unit tests for `scripts/__tests__/dependency-advisory-check.test.mjs` (injected `io`
  for the scanner, the gate, the forge and backlog). Cases:
  - verdict `success`, `failure` or `error` per the table in contracts/dependency-advisory-check.md;
  - an unreachable advisory source gives `error`, never `success`;
  - the status is posted on the scanned sha with context `dependency-advisories`;
  - one item is filed per blocking advisory ID, labelled `type/bug` and `priority/p1` (every label must be one `backlog.mjs` defines), and none when an open item already carries the ID;
  - with no issue token, the status is still posted, nothing is filed, the line reads `filed=0 reason=no issue token`, and the exit code follows the verdict alone;
  - nothing is filed on `error`;
  - `--dry-run` writes nothing;
  - the final stdout line matches the contract;
  - an unknown flag exits 2 and does nothing.

  See data-model.md, Advisory item: identity, title and body; and Advisory check verdict.
  - **Scenarios covered**: US2-AC1, US2-AC2, US2-AC3, US2-AC6, US2-AC7; edge cases "advisory source unreachable", "same advisory on consecutive days"
  - **Verify RED**: `node --test scripts/__tests__/dependency-advisory-check.test.mjs` → expected: fails — `Cannot find module '../dependency-advisory-check.mjs'`
  - **RED (2026-12-13)**: `Cannot find module '…/scripts/dependency-advisory-check.mjs'`. The same task added
    `dependency-advisory-check.mjs: 'guarded'` to the audited verdicts in `argv-mutating-default.guard.test.mjs`.
- [x] T015 [P] [US2] Extend `scripts/__tests__/renovate-workflow.guard.test.mjs`. `renovate.yml` has an
  `advisory-check` job; the `renovate` job `needs: advisory-check` with `if: ${{ !cancelled() }}`; the
  advisory job runs on schedule and on dispatch. Also add a guard asserting that `dependency-advisories`
  matches no glob in the branch-protection required set. The set comes from the same source `ci-status.mjs`
  `parseRequiredGlobs` reads, or a committed fixture of it if that is how the existing guards do it.
  - **Scenarios covered**: US2-AC8, US2-AC9, US2-AC6 ("does not block unrelated work")
  - **Verify RED**: `node --test --test-name-pattern "advisory-check|dependency-advisories" scripts/__tests__/renovate-workflow.guard.test.mjs` → expected: ≥2 failing — `no advisory-check job`
  - **RED (2026-12-13)**: 2 failing (`no advisory-check job in renovate.yml`, `renovate does not need
    advisory-check`). The required-glob guard passed at RED: it guards an invariant that already holds.
- [x] T016 [P] [US2] Extend `scripts/__tests__/renovate-verdict.test.mjs` and `scripts/__tests__/renovate-health.test.mjs`.
  Fixture: a `renovate.yml` run whose `advisory-check` job failed and whose `renovate` job succeeded.
  The verdict and the "no successful Renovate run in the window" check both judge it as Renovate having
  run (research R3, "Consequence to handle").
  - **Scenarios covered**: US2-AC9 (the run still proceeds and is not misreported)
  - **Verify RED**: `node --test --test-name-pattern "advisory-check failed" scripts/__tests__/renovate-verdict.test.mjs scripts/__tests__/renovate-health.test.mjs` → expected: 2 failing — `reported no successful window run`
  - **RED (2026-12-13)**: 1 failing, not 2: `reported no successful window run: run 9 … FAILED` (health).
    The verdict case passed at RED, because `renovate-verdict.mjs` already judges only the `renovate`
    job's own log, as a step of that job, and never reads the run status. Its test now guards that, and
    T022 changed only `renovate-health.mjs`.

### Implementation for User Story 2

- [x] T017 [US2] Extend `scripts/check-override-consistency.mjs` per research R4 (prerequisite: T013 verified RED). Uncapped floors and plain pins fail; exemptions are loaded and validated; all override locations are read; the header comment's "out of scope but NAMED" paragraph is rewritten to the new rule.
  - **Fields**: data-model.md, Override: `Override.location`, `Override.key`, `Override.value` (the "Bounded" rule); Override exemption: `Override exemption.location`, `Override exemption.key`, `Override exemption.reason`, `Override exemption.reviewed`, `Override exemption.owner`, and its Rules (stale or incomplete entries fail)
  - **Verify GREEN**: `node --test scripts/__tests__/check-override-consistency.test.mjs` and `node scripts/check-override-consistency.mjs --selftest` → expected: 0 failures, `skipped 0`
  - **GREEN (2026-12-13)**: 38 of 38, `skipped 0` (after T019); `--selftest` passed with the new fixtures
    (uncapped floor and plain pin, bounded forms, Python bounds and reading, exemptions).
- [x] T018 [US2] Verify, then resolve, `frontend/mcm-app/package.json` `overrides` (research R4). Prove
  whether pnpm applies it: compare `pnpm why postcss` with the block present and removed, with the
  lockfile untouched. If it is inert, delete it. If it is live, it falls under T017's rule.
  - **Done when**: the evidence (both outputs) is recorded here, and `pnpm install --frozen-lockfile` passes.
  - **Evidence (2026-12-13)**: inert, so deleted. `pnpm why postcss --depth 0` printed identical output with
    the block present and removed (`postcss@8.5.34`, one version). That reads the lockfile only, so the
    proof is the lockfile itself: its recorded `overrides:` section holds the root's `postcss: '>=8.5.18'`,
    never the app's `>=8.5.10`, and deleting the block changed no byte of `pnpm-lock.yaml`. pnpm reads
    overrides from the workspace root only. `pnpm install --frozen-lockfile` passes.
- [x] T019 [US2] Cap or exempt every currently uncapped override:
  - the root `pnpm-workspace.yaml` floors `form-data@<4.0.6`, `brace-expansion@<5.0.9` and `shell-quote@<1.9.0`: cap each below its next major;
  - `agents/movie-assistant/pyproject.toml` `pillow>=13.0.0` and `filelock>=4.2.4`: add `<` the next major;
  - anything that cannot be capped goes in `security/override-cap-exemptions.yaml` with a reason.

  The lockfiles must not change (prerequisite: T017 green, T018 done).
  - **Fields**: data-model.md, Override: `Override.value` ("Bounded"); Override exemption: `Override exemption.reason`, `Override exemption.reviewed`, `Override exemption.owner` for any entry added
  - **Done when**: `node scripts/check-override-consistency.mjs` exits 0 with no uncapped entry; `pnpm install --frozen-lockfile` passes; `cd agents/movie-assistant && uv lock --check` passes; and `git diff --stat` shows no lockfile change.
  - **Result (2026-12-13)**: every one capped, nothing exempted (`security/override-cap-exemptions.yaml` ships
    with `exemptions: []` and its format documented). Root: `postcss '>=8.5.18 <9'` (also a `>=X` plain pin,
    which the rule covers), `form-data … <5`, `brace-expansion … <6`, `shell-quote … <2`; agent:
    `pillow>=13.0.0,<14`, `filelock>=4.2.4,<5`. The gate prints `17 keyed floor(s) agree …; 3 plain pin(s)
    and 2 Python override(s) are bounded; 3 location(s) read`. **Deviation, inside the intent**: pnpm and uv
    RECORD overrides in their lockfiles (frozen install refused the caps until they matched), so
    `pnpm-lock.yaml` (11 lines) and `agents/movie-assistant/uv.lock` (2 lines) changed. Only those recorded
    specifier lines changed; every resolved version is unchanged (form-data 4.0.7, brace-expansion 5.0.12
    and 5.1.4, shell-quote 1.12.0, postcss 8.5.34, pillow 13.0.0, filelock 4.3.3, all inside the caps).
    Frozen install and `uv lock --check` pass.
- [x] T020 [US2] Implement `scripts/dependency-advisory-check.mjs` per contracts/dependency-advisory-check.md,
  reusing `sast-scan.mjs`, `check-sast-findings.mjs` and `backlog.mjs` (create and search). Arguments go
  through `lib/argv-contract.mjs`. The default action writes (a status and items), so the script must
  satisfy `scripts/__tests__/argv-mutating-default.guard.test.mjs` (prerequisite: T014 verified RED).
  - **Fields**: data-model.md, Advisory item: identity (advisory ID, one open item per ID), title, body and labels (`type/bug`, `priority/p1`); Advisory check verdict (`success | failure | error`, the `dependency-advisories` context, never required)
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-advisory-check.test.mjs scripts/__tests__/argv-mutating-default.guard.test.mjs` → expected: 0 failures, `skipped 0`
  - **GREEN (2026-12-13)**: 34 of 34, `skipped 0`; `check-no-argv-secrets.mjs` clean. The contract's
    no-token line is literal: `verdict=failure findings=1 filed=0 reason=no issue token` (no `existing=`,
    since nothing was searched).
- [x] T021 [US2] Add the `advisory-check` job to `.forgejo/workflows/renovate.yml`. Steps: checkout,
  setup-node, install pnpm, `pnpm install --frozen-lockfile` (for `yaml` and `ajv`), install rustup and
  cargo-audit via `scripts/ci-install-rust-audit.sh`, setup-uv, then
  `node scripts/dependency-advisory-check.mjs`, then `ci-failure-digest.mjs`. Add
  `needs: advisory-check` and `if: ${{ !cancelled() }}` on `renovate`. Pass `CI_DIGEST_TOKEN` (*amended 2026-12-13:
  the run's `GITHUB_TOKEN`; the forge refused CI_DIGEST_TOKEN for the status, 403 on run 9280*), and
  `DEP_AUTOMERGE_TOKEN` as `MCM_FORGE_ISSUE_TOKEN` for filing (prerequisite: T015 verified RED, T020 green).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-workflow.guard.test.mjs` → expected: 0 failures, `skipped 0`
  - **GREEN (2026-12-13)**: the workflow guard passes (175 tests with slice 1's, `skipped 0`), and so does
    `check-toolchain-consistency.mjs`. The job pins Node with setup-node and uv with the marked setup-uv
    input (the sixth uv site). A dispatch with `dryRun=true` passes `--dry-run` through `ADVISORY_DRY_RUN`.
- [x] T022 [US2] Make `scripts/renovate-verdict.mjs` and `scripts/renovate-health.mjs` judge the
  `renovate` job's outcome, not the run's conclusion (prerequisite: T016 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-verdict.test.mjs scripts/__tests__/renovate-health.test.mjs` → expected: 0 failures, `skipped 0`
  - **GREEN (2026-12-13)**: verdict and health tests, 76 of 76, `skipped 0`. The window verdict reads the
    `/actions/tasks` row for the run's `renovate` job (`run_number` = the run's `index_in_repo`), and falls
    back to the run status when no row matches. A red advisory job is named in the text.
- [x] T023 [US2] Measure the advisory check (research R3, "To measure"). Dispatch `renovate.yml` with
  `dryRun=true` on the slice branch, and record the `advisory-check` job's wall-clock time and its
  verdict line. If it takes over 10 minutes, stop and revisit R3 with the owner before T025.
  - **Done when**: the run id, the duration and `verdict=… findings=…` are recorded here.
  - **Result (2026-12-13)**: dispatched with `dryRun=true` on `117-us2-breakage-on-main` (run #9203).
    `advisory-check` (task 33119) succeeded, job 2m17s, the check step itself 97 s (`step-durations.tsv`:
    pnpm 1 s, JS deps 8 s, cargo-audit 0 s, four `uv sync` 10 s, `advisory-check 97 0`). The verdict was
    `success` with 0 blocking findings (the step exits 0 only on `success`; this forge exposes no job log,
    so the verdict line itself is not readable). `renovate` (task 33127) started at 04:54:41, 2 s after
    advisory-check finished, and succeeded. Well under the 10-minute limit; R3 stands.
- [x] T024 [US2] Operator prerequisite: `DEP_AUTOMERGE_TOKEN` must exist before `advisory-check` can file
  items on `main` (owner approved this on 2026-12-13). Until then the job follows the contract's no-token rule
  (contracts/dependency-advisory-check.md, "No issue token"), which T014 tests.
  - **Done when**: either the secret exists (the operator confirms it), or the no-token path is covered by a passing test case.
  - **Result (2026-12-13)**: both. The no-token path is covered by a passing test (T014), and the operator
    confirmed on 2026-12-13 that `DEP_AUTOMERGE_TOKEN` exists (user `mcm-automerge`, see T045).
- [x] T025 [US2] **Open the PR** for slice 2 (`117-us2-breakage-on-main`, `[Partial Feature]`). Before
  pushing, run `node --test scripts/__tests__/*.test.mjs`, `node scripts/check-override-consistency.mjs`,
  `pnpm install --frozen-lockfile`, and the agent's lint and test targets (`pnpm nx run movie-assistant:lint`
  and `pnpm nx run movie-assistant:test`, with `--output-style=static`), because `pyproject.toml` changed.
  Tick this task in the branch's last commit and quote the branch, the PR number and the commit sha.
  - **Opened (2026-12-13)**: branch `117-us2-breakage-on-main`, PR #1250, implementation head 035c0daa. The
    pre-push checks are in the PR description.

**Checkpoint**: US2 is live. Advisories show on main twice a day and before every Friday window (SC-003, SC-004, SC-012).

---

## Phase 5: User Story 3 - Fewer update PRs through the one runner (Priority: P2)

**Goal**: at most 4 routine groups a week, with lock file maintenance last (research R5).

**Independent Test**: quickstart §3. The guard proves the group shape. The first window's #311 digest shows the routine count (T072).

### Tests for User Story 3 (REQUIRED, TDD checkpoint format) ⚠️

- [X] T026 [US3] Extend `scripts/__tests__/renovate-workflow.guard.test.mjs`. Resolve each update class
  through `renovate.json`'s `packageRules` with the last-match-wins rule; the guard already has a
  resolver for this (see `openwiki/runbooks/renovate.md` :461). Assert:
  - github-actions, the custom-regex installer pins, uv, the renovate version, rust and pnpm resolve to `ci tooling`;
  - docker non-major and digest updates resolve to `docker images`;
  - npm, cargo and pep621 patch and minor updates (nx, @nx/*, @playwright/test with its image pin, Tamagui, the openwiki generator) resolve to `patch and minor`;
  - every `dependencyDashboardApproval` or `enabled: false` rule still wins over its group;
  - no `major` resolves into a routine group;
  - the cargo 0.x minors stay approval-gated;
  - `automerge` is `false` on every rule;
  - security updates (`vulnerabilityAlerts`) are not given a routine `groupName` and keep an empty `schedule`, so they are raised as soon as Renovate runs and are never held for a group (FR-013, edge case "security fix outside the window").

  See data-model.md, Renovate routine group: Values and Rules.
  - **Scenarios covered**: US3-AC1, US3-AC2, US3-AC3, US3-AC5 (a member can be held by a later rule), US3-AC6 is held by the unchanged pipeline (FR-015); this feature changes no `paths` filter, which T068 checks
  - **Verify RED**: `node --test --test-name-pattern "routine group" scripts/__tests__/renovate-workflow.guard.test.mjs` → expected: ≥3 failing — `nx resolved to "nx monorepo", expected "patch and minor"`
  - **Result (RED)**: 5 of the 6 new `routine group` tests failed, `skipped 0`. The first failures were `actions/checkout (patch) resolved to "ci actions", expected "ci tooling"`, `postgres (patch) resolved to "docker base images"` and `zod resolved to "js patch/minor"`; nx would have failed next in the same test. The no-major test already held.

### Implementation for User Story 3

- [X] T027 [US3] Restructure `renovate.json` `packageRules` per research R5. Put the three group rules
  before every held or approval rule. Drop the superseded group names. Keep the member-level rules
  without `groupName` (Tamagui `rangeStrategy: pin`, `allowedVersions` ceilings, `minimumReleaseAge`
  overrides). Re-derive the `prPriority` values, since four groups replace the slot allocation in the
  renovate runbook §1. Rewrite the `description` goal text: routine work arrives as four groups; eligible
  ones merge under the policy (prerequisite: T026 verified RED).
  - **Fields**: data-model.md, Renovate routine group: the Values (`ci tooling`, `docker images`, `patch and minor`, lock file maintenance) and every Rule (group rules before held rules, `automerge: false`, lockstep sets in one group, no major in a routine group, `postUpgradeTasks` on installer pins)
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-workflow.guard.test.mjs scripts/__tests__/tamagui-version-lockstep.guard.test.mjs` and `node scripts/check-toolchain-consistency.mjs` → expected: 0 failures, `skipped 0`. The renovate-config-validator from T010 exits 0.
  - **Result (GREEN)**: the two guards ran 192 pass, 0 fail, `skipped 0`. `check-toolchain-consistency.mjs` and its `--selftest` passed. `renovate-config-validator --strict` (45.25.0) exited 0. The full `scripts/__tests__` suite ran 2997 tests with 1 failure, the known local pnpm 12.25.1 against the 12.28.0 pin, and `skipped 0`.
  - **Deviation, within the spec**: there are **five** routine PRs, not four. R5 folded digests into `docker images`, but `renovate-workflow.guard` already asserted, from measurement (items #308 and #350), that a digest sharing a branch with the same image's version update is dropped. So `digest pins` stays a routine group of its own. That is four groups plus lock file maintenance, within SC-005's "at most 5". R5 and data-model.md are amended.
  - **Major groups**: the lockstep sets keep a major-only group each, so no major rides a routine group and no pair splits on a major: `nx major`, `playwright major`, `tamagui major`, `openwiki generator major` (by file and by name), `python major`, `rust major`, `uv major`, `pnpm major` and `langfuse major`. Other majors are proposed one by one.
  - **prPriority**: lock file maintenance 5, `ci tooling` 3, `docker images` 2, `digest pins` 2, `patch and minor` 1, majors 0.
  - **Guards updated at the cause**: 33 older guard tests encoded the superseded group names. Each now asserts the same property in the new shape: one group per track for every lockstep pair, the custom.regex half grouped explicitly, holds placed after the groups, digests apart from version updates, and priority inheritance.
  - **Docs**: the group-name parts of T062, T064 and T065 are done in this slice. That covers renovate runbook §1 (channels, the five groups, merge order and the hold-a-member recipe), e2e-testing :838, devcontainer :955, wiki-maintenance :584 and `frontend/mcm-app/README.md`. The pages refreshed and recorded are renovate, e2e-testing, devcontainer, wiki-maintenance, expo-app and bff. Also edited: design-system, repository, process/wiki-maintenance and dev-environment-setup. Both okf targets pass.
- [X] T028 [US3] Live dry run: dispatch `renovate.yml` with `dryRun=true` on the slice branch and count
  the branches it would create in the window (`would create branch` / `branchName` lines in the log).
  - **Done when**: the run id and the list of would-be routine branches (≤4, plus lock file maintenance counted as one of them) are recorded here.
  - **Result**: measured **locally**, not by a dispatch. A dispatched `renovate.yml` reads the repository config from the default branch, so it would have counted main's groups. This forge also serves no job logs, so the `would create branch` lines are unreadable from a dispatch. Instead: renovate 45.25.0 (the pinned version), `RENOVATE_PLATFORM=local RENOVATE_DRY_RUN=lookup`, against this branch's worktree at 553ddd55, nothing written to the forge.
  - Two earlier attempts aborted with `external-host-error`: the GitHub API rate limit (no token), and DNS for static.rust-lang.org and api.adoptium.net, which this dev container cannot resolve. The third run disabled those four hosts in `RENOVATE_HOST_RULES` and completed in 79 s.
  - `Returning 10 branch(es)`. Routine: `renovate/ci-tooling`, `renovate/docker-images`, `renovate/digest-pins` and `renovate/patch-and-minor`, which is **4**. Lock file maintenance was not raised by this out-of-window lookup. It is one branch, so the routine total is **5**, within SC-005. Not routine: 5 approval-gated (`cargo-0.x-breaking-(review-individually)`, `major-held-babel-major`, `major-held-typescript-major`, `major-held-async-storage-major`, `postgres-19.x`) and 1 ordinary major group (`major-js-majors-(review-individually)`).
  - `ci-tooling` is under-counted in members, not in branches: the disabled GitHub hosts mean no Actions or github-releases lookups. The live count comes from the first window's digest (T072).
- [X] T029 [US3] **Open the PR** for slice 4 (`117-us3-routine-groups`, `[Partial Feature]`). It merges
  after the US4 slice, per the plan's order. It is independent of it, so it may open in parallel. Tick
  this task in the branch's last commit and quote the branch, the PR number and the commit sha.
  - **Result**: PR #1252 from `117-us3-routine-groups`. The implementation is at 553ddd55, T028 is recorded at 0f32ce43, and this tick is the branch's last commit. It merges after PR #1251.

**Checkpoint**: from the next Friday window, routine updates arrive as at most 4 PRs (SC-005).

---

## Phase 6: User Story 4 - Model-dependent mobile flows do not block (Priority: P2)

**Goal**: mobile agent flows carry the web suite's `gate` / `model-decision` tiers. Model-decision
flows run on main push and dispatch, inside the existing mobile path filter (an owner decision of
2026-12-13), and never fail the step (research R11).

**Independent Test**: quickstart §4. `mobile-flows.mjs ci-agent` prints a full classification. In a
dispatched app-ci run, a model-decision failure is published while `app-e2e` and `trigger-cd` stay green.

### Tests for User Story 4 (REQUIRED, TDD checkpoint format) ⚠️

- [X] T030 [P] [US4] Create `scripts/__tests__/mobile-flows-tiers.test.mjs`:
  - `node scripts/mobile-flows.mjs ci-agent` prints `flow<TAB>tier` rows in run order (gating → enable → … → disable → `admin-settings-access` last);
  - every flow the agent runner runs is in exactly one tier;
  - a flow in neither tier fails, and so does a flow in both;
  - the tier values are `gate` or `model-decision`.

  See data-model.md, Mobile assistant flow classification: Tier and Rules.
  - **Scenarios covered**: US4-AC1
  - **Verify RED**: `node --test scripts/__tests__/mobile-flows-tiers.test.mjs` → expected: fails — `unknown subcommand ci-agent` (exit 2)
  - **Result (RED)**: 4 of 5 failing; `ci-agent` exited 2 with `usage: node scripts/mobile-flows.mjs ci-full|ci-non-blocking` (the CLI's unknown-subcommand path), `skipped 0`.
- [X] T031 [P] [US4] Create `scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs`. Leave
  `mobile-agent-branch-tolerance.guard.test.mjs` untouched; T034's GREEN still runs it:
  - `ci-mobile-agent-flows.sh` reads its list from `mobile-flows.mjs ci-agent` and has no `flows=(` literal;
  - a model-decision row's final failure is recorded with `tier=model-decision` in the results file and does not change the script's exit code;
  - a gate row's failure still does;
  - model-decision rows are skipped when `GITHUB_EVENT_NAME=pull_request`.

  Drive the script with a stub `maestro-run.sh`, as the existing guard does.
  - **Scenarios covered**: US4-AC2, US4-AC3, US4-AC4, US4-AC6
  - **Verify RED**: `node --test scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs` → expected: ≥3 failing — `flows=( literal still present`
  - **Result (RED)**: 6 of 6 failing, the first with `flows=( literal still present`, `skipped 0`. The stub also drains stdin, as Maestro does, and creates Maestro's output directory; a runner loop that read its rows from stdin was confirmed to fail the clean-run case.

### Implementation for User Story 4

- [X] T032 [US4] Classify each agent flow by the web rule (an assertion on content that a live model or
  the movie database decides → `model-decision`, otherwise `gate`). Read each flow's YAML under
  `frontend/mcm-app/tests/e2e/mobile/`, and record one line per flow here with its tier and the
  assertion that decided it. Include the flow that turned main red in the catch-up: find it through
  `node scripts/ci-status.mjs failure --branch main` history, or the 2026-12-11 to 2026-12-13 main runs.
  - **Done when**: every flow in the current `flows=(` list has a tier and a reason recorded here.
  - **Result**: the flow that turned main red is `agent-disambiguation`: main push run 9004 (5dc4ebe9, 2026-12-12), `Assert that id: render-movie-card is visible... FAILED` after a disambiguation pick. Each tier agrees with the mirrored web spec's tag:
    - `assistant-config-gating`: gate. Config UI only; toggle off, save, assert the dock is gone; no turn is sent.
    - `assistant-config-enable-anthropic`: gate. Config UI; its one turn waits for any `assistant-msg-assistant`, never its content (web `assistant-config` @gate).
    - `assistant-keyboard`: gate. Waits only on the user's own `assistant-msg-user`.
    - `agent-search`: model-decision. Which copy and group come back for the seeded duplicates is the model's route and the movie data (web @model-decision).
    - `agent-card-navigate`: gate. Both branches end on the same `movie-detail-title` + Epsilon; the branch wait is optional (web @gate).
    - `agent-disambiguation`: model-decision. `render-movie-card` after a pick is a model + TMDB answer; run 9004 (web @model-decision).
    - `agent-navigate-movie`: model-decision. Reaching the Epsilon detail screen needs the model to resolve the movie (web @model-decision).
    - `agent-navigate-collection`: gate. PROVABLE ROUTE: the navigator cannot resolve "my E2E collection", so code offers the buttons (web @gate).
    - `agent-add-ownership`: model-decision. The ownership question and approval card follow the classifier's route and a TMDB lookup (web @model-decision).
    - `assistant-config-disable`: gate. Config UI teardown; no turn.
    - `admin-settings-access`: gate. Non-agent navigation as the seeded mc-admin.
- [X] T033 [US4] Add the ordered `{ flow, tier }` table and the `ci-agent` subcommand to
  `scripts/mobile-flows.mjs`, using T032's tiers (prerequisite: T030 verified RED).
  - **Fields**: data-model.md, Mobile assistant flow classification: the Tier (`gate | model-decision`) and the Rules (exactly one tier per flow, order preserved)
  - **Verify GREEN**: `node --test scripts/__tests__/mobile-flows-tiers.test.mjs` → expected: 0 failures, `skipped 0`
  - **Result (GREEN)**: 5 pass, 0 fail, `skipped 0`. Each row carries its reason (`why`).
- [X] T034 [US4] Make `scripts/ci-mobile-agent-flows.sh` read `ci-agent` instead of its own array.
  Model-decision rows are skipped on `pull_request`, and a final model-decision failure is written with
  `tier=model-decision` and never sets the exit code. Gate behaviour and the 3-attempt retry are
  unchanged (prerequisite: T031 verified RED, T033 green).
  - **Fields**: data-model.md, Mobile assistant flow classification: the Run rule (model-decision skips `pull_request`, never fails the step, rows written with `tier=model-decision`)
  - **Verify GREEN**: `node --test scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs scripts/__tests__/mobile-agent-branch-tolerance.guard.test.mjs scripts/__tests__/app-ci-mobile-full.guard.test.mjs` → expected: 0 failures, `skipped 0`
  - **Result (GREEN)**: 23 pass, 0 fail, `skipped 0` (T035's publish case was the only one still red). The rows are read on fd 3, because Maestro reads stdin. `admin-settings-access` is the table's last row, and its Chrome SSO reset runs before each attempt. `app-ci-mobile-full.guard`'s `agentScriptFlows()` was updated at the cause: it now asserts that the runner reads `ci-agent` and has no list of its own, then reads `AGENT_FLOW_TIERS`.
- [X] T035 [US4] Publish the mobile model-decision counts in `.forgejo/workflows/app-ci.yml` the way the
  web model tier's are (read and asserted, not merely printed; the step after `maestro-agent-flows`),
  and pass `GITHUB_EVENT_NAME` to the script. Do not touch any `if:` that decides whether the emulator
  half runs (FR-015).
  - **Done when**: `node --test scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs` passes with a case asserting the publish step exists, and the guard still shows no path-filter change.
  - **Result**: done. 29 pass, 0 fail, `skipped 0` across the four guards. The new step `Mobile agent flow results` runs `scripts/mobile-agent-results.mjs` and is wrapped as `maestro-agent-results`. It has the emulator step's gate plus `always()`, and `continue-on-error`. It exits 1 when there are no counts. The step is added to `COUNTS_SOURCES` and recorded on the backstop in `ci-step-ceilings.tsv`. The emulator step passes `GITHUB_EVENT_NAME`. No `if:` and no path filter changed.
  - Rows carry a fourth `tier=` column. `maestro-tsv.mjs` reads it, and a target that names a tier reads only that tier's rows. `feature-outcomes.config.json` now lists `maestro-agent-flows` twice, once as gate and once as model-decision, so a model-decision failure is never counted as a gate failure. Tests: `test-results.test.mjs` +2 and `mobile-agent-results.test.mjs` 4 new.
  - The full `scripts/__tests__` suite: 2978 tests, 2 failing before the ceilings fix, `skipped 0`. One was `ci-log-step` #338n, a new step not on the backstop; it is fixed. The other is `check-pnpm-version` on the real tree, failing only because this dev container's global pnpm is 12.25.1 against the 12.28.0 pin.
- [X] T036 [US4] Live check: dispatch `app-ci.yml` on the slice branch (`--input mobile_suite=agents
  --input provider=anthropic`). Confirm in the published counts that model-decision flows ran, and that
  `app-e2e` reflects only gate flows. A dispatch posts no commit status, so read `/actions/tasks` (see
  [[app-ci-dispatch-no-statuses]]).
  - **Done when**: the run id, the gate counts and the model-decision counts are recorded here.
  - **Result**: `forge-pr.mjs dispatch app-ci.yml --ref 117-us4-mobile-tiers --input provider=anthropic` (`mobile_suite` defaults to `agents`; the script takes one `--input`) ran as run #9210, run id 9776, on 9a8e6547. In `/actions/tasks`, `app-e2e` succeeded, and `trigger-cd` was skipped, as it is on any dispatch. Bundle `9776--app-e2e`, `step:maestro-agent-results`: `gate: passed=7 failed=0 flaky=0` and `model-decision (non-blocking): passed=4 failed=0 flaky=0`, with 11 per-flow rows carrying `tier=`. The dispatch event ran the model-decision flows, and the counts reach a green run's bundle. The web tiers on the same run: gate 199 passed, model 33 passed, 0 skipped.
- [X] T037 [US4] **Open the PR** for slice 3 (`117-us4-mobile-tiers`, `[Partial Feature]`). The diff
  touches the mobile paths, so the PR runs the emulator half: that is the PR's own E2E evidence. Tick
  this task in the branch's last commit and quote the branch, the PR number and the commit sha.
  - **Result**: PR #1251 from `117-us4-mobile-tiers`. The implementation and T036 record are at head 498e97ec, and this tick is the branch's last commit.

**Checkpoint**: a varying model answer can no longer turn main red through a mobile flow (SC-006).

---

## Phase 7: User Story 7 - Permanent, honest batch helpers (Priority: P3, delivered before US5 and US6)

**Goal**: `dependency-batch.mjs` with `select-waiting`, `merge-when-green` and `wait-for-deploy`, under
one five-way exit contract (research R12, contracts/dependency-batch-cli.md).

**Independent Test**: quickstart §7. Nothing merged, a failed deploy and a bad flag each give the contract's exit code and `outcome=` line.

### Tests for User Story 7 (REQUIRED, TDD checkpoint format) ⚠️

- [X] T038 [P] [US7] Create `scripts/__tests__/dependency-batch.test.mjs` (injected `io` standing in for
  the forge, `ci-status` verdicts and the `forge-pr` merge checks). Cases:
  - `merge-when-green`: merged gives 0; nothing merged gives 1 with `reason=nothing merged: …`; the head moved gives 1 with `reason=head moved`; a PR already merged at the same head gives 0 without a second merge; the wait running out gives 4.
  - `wait-for-deploy`: deploy success gives 0; deploy failed (ci-status exit 4) gives 1; still waiting at the timeout gives 4; harmless formatting changes in the run output do not flip the verdict, because only the structured verdict is read; `--pr` resolves the merge sha; a newer main head is named.
  - `select-waiting`: ≥1 box ticked gives 0; none gives 1; a section is read from the body.
  - All subcommands: a bad flag gives 2 with nothing done; a missing token gives 3; the last line is always `outcome=… reason=…`.

  See data-model.md, Batch helper outcome.
  - **Scenarios covered**: US7-AC1, US7-AC2, US7-AC3, US7-AC4, US7-AC5; edge cases "helper interrupted mid-batch", "merge lands while main's previous run is in progress"
  - **Verify RED**: `node --test scripts/__tests__/dependency-batch.test.mjs` → expected: fails — `Cannot find module '../dependency-batch.mjs'`

### Implementation for User Story 7

- [X] T039 [US7] Measure first (research R6, "To measure"): list the import graph of `scripts/ci-status.mjs`
  and `scripts/forge-pr.mjs`, and record here whether either imports a non-built-in package. If one does,
  the pieces the helpers need are moved into `scripts/lib/` (behaviour-preserving, with their existing
  tests still green) before T040.
  - **Done when**: the import list and the decision are recorded here, plus the move commit if one was needed.
  - **Recorded (2026-12-13)**: `ci-status.mjs` imports `node:fs`, `node:path`, `node:url`, `node:child_process`,
    `node:os`, `node:zlib`, `./ci-digest-redact.mjs` (→ `./secret-scan.mjs`, built-ins only), `./ci-failure-digest.mjs`
    and `./ci-evidence-files.mjs` (→ built-ins and `./lib/argv-contract.mjs`). `forge-pr.mjs` imports `node:fs`,
    `node:child_process`, `node:path`, `node:url`, `./lib/argv-contract.mjs`, `./lib/forge-credential.mjs`
    (→ `node:child_process`), `./lib/feature-locator.mjs` (→ `./proposal-marker.mjs`, `./spec-for-branch.mjs`, no
    imports), `./lib/spec-for-branch.mjs` and `./lib/is-main.mjs`. **No non-built-in package, transitively: nothing
    moved.** Two behaviour-preserving edits instead: `ci-status.mjs` exports `loadVerdict` (the structured verdict, read
    in-process), and `forge-pr.mjs` `cmdMerge` awaits its `ciStatus` hook (the default stays synchronous).
- [X] T040 [US7] Implement `scripts/dependency-batch.mjs`, with exported functions `selectWaiting`,
  `mergeWhenGreen` and `waitForDeploy` and a CLI through `lib/argv-contract.mjs` and `lib/is-main.mjs`,
  built on `lib/renovate-dashboard.mjs` (T005), the `forge-pr.mjs` merge checks and the `ci-status.mjs`
  verdicts. Pass `argv-mutating-default.guard.test.mjs`. Read credentials from env only, which
  `check-no-argv-secrets.mjs` enforces (prerequisite: T038 verified RED, T039 done).
  - **Fields**: data-model.md, Batch helper outcome: the five values `achieved (0) | failed (1) | usage (2) | auth (3) | timed-out (4)` and the final `outcome=… reason=…` line
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-batch.test.mjs scripts/__tests__/argv-mutating-default.guard.test.mjs` and `node scripts/check-no-argv-secrets.mjs` → expected: 0 failures, `skipped 0`
- [X] T041 [US7] Live, read-only check against the forge:
  `node scripts/dependency-batch.mjs merge-when-green 999999 --dry-run; echo $?` gives 1 with `outcome=failed`;
  `node scripts/dependency-batch.mjs wait-for-deploy --sha <a recent main sha with a finished deploy> --timeout 30; echo $?` gives 0 or 1, matching that deploy;
  `node scripts/dependency-batch.mjs select-waiting --dry-run` lists the live dashboard's boxes.
  - **Done when**: the three outputs and their exit codes are recorded here.
  - **Recorded (2026-12-13)**:
    - `merge-when-green 999999 --dry-run` → `outcome=failed reason=nothing merged: PR #999999 not found`, exit 1.
    - `wait-for-deploy --sha 18734446c165… --timeout 30` → `outcome=achieved reason=deploy succeeded: cd-deploy run 9745
      for 18734446c165 (main has moved on to 9d513853f380; …)`, exit 0. `--sha 3678f41b42d6…` → `outcome=achieved
      reason=no deploy needed: the cd-dispatch gate found nothing deployable changed at 3678f41b42d6 (…)`, exit 0.
      `--sha 9d513853f380…` (main's push run still queued) → `outcome=timed-out`, exit 4.
    - `select-waiting --dry-run` → 11 `would tick unschedule-branch=renovate/…  [Awaiting Schedule]` lines, then
      `outcome=failed reason=nothing ticked: dry run (11 box(es) would be ticked)`, exit 1.
    - **Found by the first live run, fixed with a test**: a docs-only merge gets no cd-deploy run at all, so the first
      cut timed out on it. The cd-dispatch gate publishes its decision as the `cd-dispatch / trigger-cd` status; it is now
      read back through `cd-dispatch-gate.mjs` `outcomeOfDescription` (tested against every reason `decide()` writes):
      nothing deployable → achieved `no deploy needed`, superseded → follow main's tip, refused → failed.

**Checkpoint**: the helpers are permanent and tested. US5 and US6 import them (SC-007).

---

## Phase 8: User Story 5 - Eligible updates merge themselves (Priority: P2)

**Goal**: the scheduled controller merges at most one policy-eligible, fully green PR per pass, in
order, waits for its deploy, stops on a failed deploy, and pauses on a label (research R6, R8, R10;
contracts/dependency-automerge-controller.md, contracts/automerge-ledger.md,
contracts/dependency-automerge-policy.schema.json).

**Independent Test**: quickstart §5. A dry-run pass lists eligibility with reasons. Paused gives no action. A recorded failed deploy sets stopped.

### Tests for User Story 5 (REQUIRED, TDD checkpoint format) ⚠️

- [X] T042 [P] [US5] Create `scripts/__tests__/dependency-automerge-policy.guard.test.mjs`:
  - `.forgejo/dependency-automerge-policy.json` validates against `specs/117-dependency-update-reliability/contracts/dependency-automerge-policy.schema.json`, copied to `scripts/schemas/dependency-automerge-policy.schema.json` (the runtime copy);
  - the `order` ids all exist in `eligible`, with the lock-file-maintenance id last;
  - `neverAutomerge` covers the policy file, `renovate.json`, `.forgejo/workflows/dependency-automerge.yml`, `scripts/dependency-automerge.mjs` and every `scripts/lib/` module it imports;
  - `majors` is `never`;
  - `ledgerItem` is a positive integer.

  See data-model.md, Auto-merge policy: Fields and Rules.
  - **Scenarios covered**: US5-AC3, US5-AC5 (FR-029, FR-032)
  - **Verify RED**: `node --test scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: fails — `ENOENT .forgejo/dependency-automerge-policy.json`
- [X] T043 [P] [US5] Create `scripts/__tests__/dependency-automerge.test.mjs` (injected `io`), merge-path
  cases, one per contract rule:
  - an invalid policy gives exit 1 and no act;
  - a closed ledger gives exit 0 and nothing;
  - paused gives one `skipped` record per state change and no merge;
  - stopped gives no merge;
  - a deploy in flight on main gives no merge;
  - an unrecorded finished deploy gives a `deploy` record; on failure it also sets `automerge/stopped` and exits 1;
  - a later successful deploy clears stopped;
  - eligibility rejects, each with its reason: a non-bot author, a branch not in the policy, a major row, a cargo 0.x minor, a path outside `allowedPaths`, and a `neverAutomerge` path (the policy file itself);
  - a failed, missing or pending required check gives no merge;
  - order is followed, and lock file maintenance waits while another eligible PR is green or pending;
  - at most one merge per pass, with `--expect-head` equal to the head read;
  - a new commit pushed by a person is merged only once its own checks are green;
  - a re-run after an interruption does not merge twice (ledger key);
  - a `merged` record carries the trailer from contracts/automerge-ledger.md.

  See data-model.md, Eligibility verdict and Ledger (labels as state, records, idempotency key).
  - **Scenarios covered**: US5-AC1 to US5-AC8; edge cases "eligible PR goes green during another deploy", "person pushes a commit to an eligible PR"
  - **Verify RED**: `node --test scripts/__tests__/dependency-automerge.test.mjs` → expected: fails — `Cannot find module '../dependency-automerge.mjs'`
- [X] T044 [P] [US5] Create `scripts/__tests__/dependency-automerge-workflow.guard.test.mjs`. Assert that
  `.forgejo/workflows/dependency-automerge.yml` has:
  - only `schedule` (`*/30 * * * *`) and `workflow_dispatch` triggers, with no `push` and no `pull_request`;
  - `concurrency` with `cancel-in-progress: false`;
  - no `pnpm install` step;
  - `DEP_AUTOMERGE_TOKEN` passed through env only;
  - `ci-failure-digest.mjs` as the last step.

  Also assert that no `pull_request`-triggered workflow references `DEP_AUTOMERGE_TOKEN`.
  - **Scenarios covered**: FR-030, FR-031 (at any time), the plan constraint "no PR-triggered workflow holds a merge credential"
  - **Verify RED**: `node --test scripts/__tests__/dependency-automerge-workflow.guard.test.mjs` → expected: fails — `ENOENT .forgejo/workflows/dependency-automerge.yml`

### Implementation for User Story 5

- [X] T045 [US5] Operator: create the dedicated automerge forge user and the Actions secret
  `DEP_AUTOMERGE_TOKEN`, scoped `write:repository` and `write:issue` (owner approved on 2026-12-13). If
  branch protection restricts mergers, add the user to that list and leave the required contexts unchanged
  (FR-026, FR-030). Give the operator paste-safe steps ([[operator-paste-steps]]).
  - **Done when**: the operator confirms the secret exists, and `node scripts/ci-status.mjs status --branch main` shows the same required set as before.
  - **Recorded (2026-12-13)**: the owner created the bot user `mcm-automerge` (a non-admin Write collaborator) and the
    Actions secret `DEP_AUTOMERGE_TOKEN` (repository and issue read/write). Branch protection: required checks untouched;
    "whitelist restricted push" is on and the bot is NOT on it (it never pushes to main); the merge whitelist and
    restricted approvals are off; 0 required approvals. `node scripts/ci-status.mjs status --branch main` lists the same
    13 required contexts as before (app-ci: changes, affected, mc-service-checks, app-e2e,
    mc-service-checks-integration, app-image-scan, coverage; guardrails: secret-scan, okf, naming, agent-gates,
    renovate-config, sast), verdict mergeable.
- [X] T046 [US5] Create the ledger item and its labels with `MCM_FORGE_ISSUE_TOKEN`:
  - create the labels `automerge/paused` and `automerge/stopped` (label definitions live in `scripts/backlog.mjs`: add both to the set `setup-labels` creates, then run `node scripts/backlog.mjs setup-labels --dry-run` before the live run);
  - then `node scripts/backlog.mjs create --title "Dependency automerge ledger" --label status/bot-managed --body-file <file>`. The body explains pause, resume, stopped and the kill switch, per contracts/automerge-ledger.md.

  Record the item number here (owner decision, research R8: an implementation task, not an operator step).
  - **Done when**: the item number is recorded here, and `node scripts/backlog.mjs show <n>` shows it open with `status/bot-managed`.
  - **Recorded (2026-12-13)**: `setup-labels --dry-run` → `would create: automerge/paused, automerge/stopped`; the live run
    created both. **Ledger item #1253**, "Dependency automerge ledger"; `backlog.mjs show 1253` → `item #1253  open
    status/bot-managed`.
- [X] T047 [US5] Write `.forgejo/dependency-automerge-policy.json`, with `ledgerItem` set to T046's number
  and `author` set to the Renovate bot login (read it from an existing Renovate PR, not from memory). Add
  `scripts/schemas/dependency-automerge-policy.schema.json`, the runtime copy of the contract schema
  (prerequisite: T042 verified RED, T046 done).
  - **Recorded (2026-12-13)**: `author` is `jumbleknot`. Measured, not assumed: Renovate runs on a PAT under the owner's
    account, so every Renovate PR (#1206 to #1242), its commits and the Dependency Dashboard #29 are authored by
    `jumbleknot`. The login alone therefore cannot tell Renovate from a person on that account; eligibility also requires
    Renovate's own body marker ("This PR has been generated by [Mend Renovate"), and the branch, path and update-table
    checks still apply. `ledgerItem` is 1253.
  - **Fields**: data-model.md, Auto-merge policy: `Auto-merge policy.version`, `.author`, `.ledgerItem`, `.eligible`, `.order`, `.allowedPaths`, `.neverAutomerge`, `.majors`, and its Rules (invalid means no merge; changed only by a person)
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: 0 failures, `skipped 0`
- [X] T048 [US5] Implement the merge path of `scripts/dependency-automerge.mjs` `pass` (steps 1 to 4 and 6
  of contracts/dependency-automerge-controller.md), plus the ledger read and write
  (`scripts/lib/automerge-ledger.mjs`: trailer parse and format, the idempotency key, labels), reusing
  `dependency-batch.mjs`'s functions. Node built-ins only. Pass `argv-mutating-default.guard.test.mjs`
  (prerequisite: T043 verified RED, T047 green).
  - **Fields**: data-model.md, Eligibility verdict: its reasons (`author`, `branch`, `major`, `path`, `never-automerge`, `policy-invalid`, `draft`); Ledger: the Labels as state, the Records, and the Idempotency key (`merged` keyed on `(pr, head)`)
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge.test.mjs scripts/__tests__/argv-mutating-default.guard.test.mjs` → expected: 0 failures, `skipped 0`
- [X] T049 [US5] Add `.forgejo/workflows/dependency-automerge.yml` per the contract (prerequisite: T044 verified RED, T048 green).
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge-workflow.guard.test.mjs` → expected: 0 failures, `skipped 0`
- [X] T050 [US5] Live dry run with the real token: `node scripts/dependency-automerge.mjs pass --dry-run`
  against the live forge. Record each open Renovate PR's verdict. Then add `automerge/paused` to the
  ledger, re-run, confirm it prints `paused` and acts on nothing, and remove the label.
  - **Done when**: both outputs are recorded here, and the ledger shows no record from a dry run.
  - **Recorded (2026-12-13)**: no Renovate PR was open (the catch-up cleared them; the next window is 2026-12-18), and main
    `9d513853f380`'s own CI was still queued. `pass --dry-run` → `main 9d513853f380 is still running CI or its deploy — no
    merge while a deploy is in flight`, `[dry-run] listing only: a live pass would stop here`, no PR listed, exit 0.
    With `automerge/paused` on #1253: `[dry-run] would record skipped: …`, `paused — nothing done`, exit 0; the label was
    then removed. #1253 has 0 comments. To exercise the verdicts on real bodies, `eligibility` was run (read only) over
    the 25 most recent closed Renovate PRs, each old branch mapped to the group that now owns it: 18 eligible, majors
    refused (`renovate 44.264.1 → 45.25.0`, `actions/download-artifact v3 → v8`), the security pattern matched
    (#1206 serde_json), the three lock-file-maintenance PRs eligible. **Found and fixed with a test**: the first cut
    treated every 0.x minor as breaking, which would have held back the whole ci-tooling group on any trivy minor; the
    rule is now R10's "cargo 0.x minor" (a 0.x minor in a PR that changes a Cargo manifest or lockfile).
    **Contract amendment**: a deploy record may carry `outcome=not-needed` (a merge with nothing deployable gets no
    cd-deploy run) and `run=-` (contracts/automerge-ledger.md).

**Checkpoint**: the controller is ready but not yet enabled. Enabling it is T071 (after merge), once US1 to US4 are live.

---

## Phase 9: User Story 6 - A failed batch recovers by itself (Priority: P2)

**Goal**: retry once a failure not caused by the change; rebase on conflict; re-request waiting updates
when a shared cause is fixed; never loop (research R7).

**Independent Test**: quickstart §6. The classification table's unit tests, the recovery cases in the controller tests, and the ledger records in a live week (SC-011).

### Tests for User Story 6 (REQUIRED, TDD checkpoint format) ⚠️

- [X] T051 [P] [US6] Create `scripts/__tests__/failure-cause.test.mjs`. Each committed signature
  matches its fixture digest: an interrupted download in an install step, a registry 5xx, `sast-scan`'s
  transient advisory-source class, and a lost runner. A real test failure, an unknown step, and an empty
  or unreadable digest each give `caused-by-change`. The table is ordered and every entry has an `id`.
  See data-model.md, Failure cause: table fields and verdict.
  - **Scenarios covered**: US6-AC1 (classification half), US6-AC3; edge case "a failure that cannot be told apart"
  - **Verify RED**: `node --test scripts/__tests__/failure-cause.test.mjs` → expected: fails — `Cannot find module '../lib/failure-cause.mjs'`
- [X] T052 [P] [US6] Extend `scripts/__tests__/dependency-automerge.test.mjs` with the recovery cases (step 5 of the controller contract):
  - a not-caused-by-change failure gives a `rebase-branch=` tick, a `retried` record and one Renovate dispatch with `dryRun=false`;
  - a second failure after the retry, on a NEW head with the SAME update set, stays red, is reported, and gets no tick (the key is the update set, not the head);
  - a changed update set (new versions) earns one fresh retry;
  - a conflict still present after 3 rebases of one update set is reported and not rebased again;
  - a caused-by-change failure gets no tick;
  - a conflict (not mergeable) gives a tick and a `rebased` record;
  - ≥2 PRs and more than half of them failing one context give one `shared-failure` record, while exactly half gives none;
  - that context green on main, or `dependency-advisories` going from failure to success, gives ticks on the affected PRs and on the waiting dashboard entries, plus `re-requested`;
  - no fix yet gives no tick and no loop across 3 consecutive passes;
  - several ticks in one pass give exactly one dispatch;
  - the controller never edits `renovate.json`, an allowlist or the policy, and never closes a PR (the injected `io` records the calls).
  - **Scenarios covered**: US6-AC1 to US6-AC6 (FR-036 to FR-039)
  - **Verify RED**: `node --test --test-name-pattern "recovery" scripts/__tests__/dependency-automerge.test.mjs` → expected: ≥8 failing — `expected a retried record`
  - **Recorded (2026-12-13)**: RED as measured: 7 failing with real assertions (`expected a retried record` among them),
    and 4 passing vacuously before recovery existed (they assert that nothing happens: a second failure, a
    caused-by-change failure, no edits, a dry run). One short of the ≥8 estimate; the cases are all present.

### Implementation for User Story 6

- [X] T053 [US6] Collect the signatures before writing the table: read the failure digests of the
  catch-up's failed Renovate PR runs (2026-12-11 to 2026-12-13) with
  `node scripts/ci-status.mjs failure --pr <n>`, and record here each one that was not caused by the
  change, with its step and log tail. Only measured signatures go in the table. An unmeasured guess is
  not added.
  - **Done when**: the list (PR, step, log line) is recorded here.
  - **Recorded (2026-12-13)**: every failure digest posted on the window's Renovate PRs (#1211 to #1242, all heads, from
    the PR comments, not only the final heads) was read. **None was not caused by the change**:
    - caused by the change: the checksum mismatch class US1 fixes (#1225 to #1229: `renovate-config-pinned-sha256`, and
      the `install-maestro`, `install-trivy`, `install-llvm-cov`, `install-pwsh` steps and the script tests that follow
      from it); `affected-nx` and `agent-gates-lint` mypy `Unexpected keyword argument "custom_headers"` (#1242);
      `affected-nx` TS2322 (#1211); `affected-nx` `Unable to resolve module hono/vercel` (#1217, the lockfile refresh),
      and its `dast-bring-up-auth-mcm` knock-on; #1239's coverage job, which failed in an un-instrumented `uses:` step
      ("Failing step: _not reported_") on a PR bumping action majors; `app-image-scan-verify-tags` and `coverage-gate`,
      knock-ons of a skipped app-e2e;
    - a SHARED cause, not a retry class: `sast-gate` "4 un-allowlisted blocking finding(s)" on every PR opened on
      2026-12-11 (#1211, #1216 to #1221), fixed on main; that is the shared-failure path (FR-038), not a retry.
    - **So the table holds one signature, measured before this window**: `advisory-source-unreachable`, the exhaustion
      message `scripts/lib/scanner-retry.mjs` prints ("TRANSPORT/SERVICE ERROR — the advisory service could not be
      reached") after the measured osv.dev and trivy-DB outages (item #449, run 3328; item #495), on the steps whose
      scanner uses it (`sast-static-scan`, `infra-image-scan`, `advisory-check`). R7's other examples (an interrupted
      download, a registry 5xx in an install step, a lost runner) have no measured sample, so they are not in the table
      and classify as caused-by-change until one is (T051 pins that). #1239 shows why a guess would be wrong: "failing
      step not reported" looked like a lost runner and was a failure the change caused.
- [X] T054 [US6] Implement `scripts/lib/failure-cause.mjs` with T053's signatures (prerequisite: T051 verified RED, T053 done).
  - **Fields**: data-model.md, Failure cause: the table fields `id`, `step`, `logTail` and the verdict (no match or an unreadable digest gives `caused-by-change`)
  - **Verify GREEN**: `node --test scripts/__tests__/failure-cause.test.mjs` → expected: 0 failures, `skipped 0`
- [X] T055 [US6] Implement step 5 (recovery) of `scripts/dependency-automerge.mjs`, using
  `lib/failure-cause.mjs`, `lib/renovate-dashboard.mjs` and `lib/automerge-ledger.mjs`. Add both new
  `lib/` modules to the policy's `neverAutomerge` (prerequisite: T052 verified RED, T054 green).
  - **Fields**: data-model.md, Ledger: the Idempotency key (`retried` keyed on `(pr, branch, updates, cause)`, never on the head; `rebased` keyed on `(pr, head)`, capped at 3 per update set); Failure cause: the verdict
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge.test.mjs scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: 0 failures, `skipped 0`
- [X] T056 [US6] Update the header comment of `scripts/renovate-health.mjs`: the controller is the one
  automated ticker of #29, and this script still never ticks.
  - **Done when**: `node --test scripts/__tests__/renovate-health.test.mjs` still passes, and the header names `dependency-automerge.mjs`.
- [X] T057 [US5] [US6] [US7] **Open the PR** for slice 5 (`117-us5-automerge`, `[Partial Feature]`):
  helpers, controller, policy, ledger and recovery. Before pushing, run `node --test scripts/__tests__/*.test.mjs`
  and `node scripts/check-no-argv-secrets.mjs`. The workflow ships, but it acts only once
  `DEP_AUTOMERGE_TOKEN` exists and the ledger is open, and its first live passes are watched in T071.
  Tick this task in the branch's last commit and quote the branch, the PR number and the commit sha.
  - **Opened**: `117-us5-automerge`, PR #1254, at `1024d0fd9d9e` (before this tick). Before the push: `node --test
    scripts/__tests__/*.test.mjs` ran 3096 tests, 1 fail (the local PATH pnpm 12.25.1 against the 12.28.0 pin),
    `skipped 0`; `check-no-argv-secrets.mjs` ✅.

**Checkpoint**: a failed batch gets going again without a person (SC-010, SC-011).

---

## Phase 10: User Story 8 - A shared failure is noticed in the week it starts (Priority: P3)

**Goal**: the #311 digest reports the shared failure, the waiting trend, the pre-window result,
automatic merges, the routine count and mobile freshness; the triage is written down (research R9, R11).

**Independent Test**: quickstart §8. `renovate-health.mjs --dry-run` prints every new section.

### Tests for User Story 8 (REQUIRED, TDD checkpoint format) ⚠️

- [X] T058 [P] [US8] Extend `scripts/__tests__/renovate-health.test.mjs` with pure-function cases:
  - shared failure (≥2 PRs and more than half on one required context) is named first, and is absent otherwise;
  - the waiting count over the four dashboard sections, with its delta from the previous digest's `<!-- renovate-health: waiting=<n> routine=<n> -->` trailer, including the first digest (no previous trailer);
  - the pre-window advisory result from the Friday run's `advisory-check` job: success, failure or error; "not available" when the job is missing or unfinished, never shown as a pass;
  - the week's ledger `merged` and `deploy` records, plus a paused or stopped line, which keeps saying so for as long as it lasts;
  - the routine PR count against 5, with the reason when exceeded;
  - mobile model-decision freshness flagged after 14 days.

  See data-model.md, Weekly digest additions.
  - **Scenarios covered**: US8-AC1, US8-AC2, US8-AC4; edge cases "pre-window check not available", "more than 5 routine updates", "automatic merging paused for a long time", "non-blocking mobile flows stay red", US4-AC5 (stale)
  - **Verify RED**: `node --test --test-name-pattern "shared failure|waiting delta|pre-window|automerge section|routine count|mobile freshness" scripts/__tests__/renovate-health.test.mjs` → expected: ≥6 failing
  - **Result (RED, 2026-12-13)**: 6 failing (`rh.sharedFailureSection is not a function` and the like), before any of
    T059's code existed; 40 earlier tests still passing, `skipped 0`.

### Implementation for User Story 8

- [X] T059 [US8] Implement the six sections and the trailer in `scripts/renovate-health.mjs`, reading the
  ledger through `lib/automerge-ledger.mjs` and the shared-failure rule through the function the
  controller uses, which is exported once, not copied (prerequisite: T058 verified RED).
  - **Fields**: data-model.md, Weekly digest additions: the New sections and the New trailer `<!-- renovate-health: waiting=<n> routine=<n> -->`
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-health.test.mjs` → expected: 0 failures, `skipped 0`
- [X] T060 [US8] Write the weekly triage in `docs/runbooks/renovate.md`: a new section, about 15 minutes,
  that follows the #311 digest. It covers reading the digest; a shared failure (trace it, then fix on
  main, accept in `security/sast/allowlist.yaml`, or hold the member with the hold recipe); stopped (read
  the `deploy` record, fix forward, the controller clears stopped on the next good deploy); paused; and a
  growing waiting count.
  - **Done when**: the section exists, covers US8-AC3, and is linked from the runbook's contents.
- [X] T061 [US8] Live: `node scripts/renovate-health.mjs --dry-run` against the forge.
  - **Done when**: the output, with every new section present, is recorded here.
  - **Result (2026-12-13, run before slices 3 to 5 were on main)**: exit 0, posted nothing. The log line:
    `shared=no waiting=21 advisory=not available routine=0 mobile=unknown`, openPrs=0, windowRun=success
    (run 9439). Every new section rendered: Waiting `21 … (first count: no previous digest carries one)`;
    Pre-window advisory check `not available — the window run has no advisory-check job` (run 9439
    predates the job); Routine PRs `0 of the cap of 5`; Mobile model-decision flows `⚠️ no main run in
    reach published mobile model-decision results — treat it as stale` (no main run carries
    `step:maestro-agent-results` before slice 3 merges); `Automatic merges this week: 0`; and the trailer
    `<!-- renovate-health: waiting=21 routine=0 -->`. No shared failure: there were no open Renovate PRs.

**Checkpoint**: every story is functional and the week is observable.

---

## Phase 11: Polish & Cross-Cutting Concerns

**Purpose**: the documentation from the sweep, wiki refresh, validation and close-out. T062 to T065 ship
inside the slice PRs whose change they describe (okf V17 requires the wiki refresh in the same PR). They
are listed here once for tracking.

- [X] T062 [P] Doc: `docs/runbooks/renovate.md`. Rewrite §1 ("Nothing auto-merges", the channel table,
  the prPriority slot allocation at :95 to :145) to the four groups and the policy. Rewrite §2 (the
  dashboard: a second, automated ticker; the controller's keys). Add an Automatic merging section (the
  policy file, eligibility, order, the ledger, pause and resume, stopped, the kill switch,
  `DEP_AUTOMERGE_TOKEN`). Add the advisory check (`advisory-check` job, `dependency-advisories` status, one
  item per advisory). Add the hold-a-member recipe (research R5). Update the group references at :663,
  :680, :719 to :818, :942, :1073, :1126 to :1162, :1247 and :1267, and the scripts list at :1420 to :1427
  (`dependency-advisory-check.mjs`, `dependency-automerge.mjs`, `dependency-batch.mjs`). Dated
  measurements stay as history. Ship the parts each slice changes in that slice's PR.
  - **Done when**: `git grep -n -E "Nothing auto-merges|js patch/minor|nx monorepo|uv pin|docker digest pins" docs/runbooks/renovate.md` returns only dated history lines.
  - **Result (2026-12-13, slice 6 branch)**: §1 and the channel table by slice 4 (PR #1252); §1's merge line, §2's
    automated ticker, §11 Automatic merging and the scripts list by slice 5; the advisory check (§8) by slice 2;
    the hold-a-member recipe (§1) by slice 4; §12 Weekly triage by slice 6. Slice 6 also moved the present-tense
    leftovers to history: the #486 reset warning now names `docker images` and the major groups, the uv table
    row and single-source paragraph name `ci tooling` / `uv major`, the `python toolchain` position block is
    marked history, and the digest-track lines name `digest pins`. The grep's remaining 22 hits are all history:
    the 2026-10/11 slot-allocation history (:136 to :171, introduced as history by slice 4), the 2026-09-04
    pending-release investigation (:778 to :864), the 2026-09-07 python measurement (:1237 to :1243), and the
    item #308 record (:1344); three say so explicitly (:136 "Before feature 117", :1195 "the `uv pin` group
    before feature 117", :1323 "the `uv pin` group until feature 117").
- [X] T063 [P] Wiki: refresh `openwiki/runbooks/renovate.md` in each slice PR that changes its resource:
  `node scripts/wiki-refresh.mjs --stale`, then for each page `--diff`, edit only what the diff
  invalidates, and `--record` (the wiki-refresh skill).
  - **Done when**: `pnpm nx okf-lint infrastructure-as-code --output-style=static` and `pnpm nx okf-governance infrastructure-as-code --output-style=static` pass on each slice branch.
  - **Result**: refreshed and `--record`ed in slices 1 to 4 (on their branches) and again on slice 5
    (`2fef0c227e4d`) and slice 6 (`4e98ccee39f4`); both okf targets pass on each (`78 concepts conformant`,
    `1317 documentation path(s) classified … protected passages intact`).
- [X] T064 [P] Wiki: refresh the other pages named in T002, each in the slice PR that changes its resource:
  - `openwiki/projects/ci-cd-pipeline.md` (canonical: edit the concept directly), `openwiki/projects/sast.md`;
  - `openwiki/runbooks/sast-scanning.md`, `openwiki/runbooks/infra-image-scanning.md`, `openwiki/runbooks/e2e-testing.md`, `openwiki/runbooks/android-emulator.md`, `openwiki/runbooks/dev-environment-setup.md`, `openwiki/runbooks/wiki-maintenance.md`;
  - `openwiki/projects/design-system.md`, `openwiki/projects/repository.md`;
  - `openwiki/process/wiki-maintenance.md`;
  - `openwiki/invariants/testing-tiers.md` (canonical: add the mobile `gate` and `model-decision` tiers and their run points).
  - **Done when**: `node scripts/wiki-refresh.mjs --stale` reports nothing stale on each slice branch, and both okf targets pass.
  - **Result**: every listed page was refreshed in the slice that changed its resource (slices 1 to 4), except
    `openwiki/projects/ci-cd-pipeline.md`, which slice 6 edits directly (canonical): the override guard's cap
    and the automerge controller, with its protected "Gotchas" fingerprint updated in `openwiki/protected.yaml`
    in the same change. Its :179 and :212 lines are dated measurements (2026-08 slot use, PR #216) and stay.
    `--stale` reports nothing; both okf targets pass.
- [X] T065 [P] Doc: `docs/runbooks/sast-scanning.md`. At :320 and :405, uncapped overrides now fail unless
  exempted in `security/override-cap-exemptions.yaml`. At :464, `--write` runs inside Renovate, and the
  hand run is only a fallback. `docs/runbooks/e2e-testing.md` :838 and `docs/runbooks/devcontainer.md` :955:
  `playwright pin` becomes `patch and minor`, which still lands both halves in one PR.
  `docs/runbooks/wiki-maintenance.md` :584: `openwiki generator` becomes `patch and minor`.
  `docs/runbooks/android-emulator.md` :37, :47: agent flows have tiers, and model-decision flows skip PRs
  and never fail the step. `docs/MCM-Learnings.md` :432: Renovate's own `automerge` is still false;
  policy-named PRs merge through the controller.
  - **Done when**: each line above is updated, or justified here as history.
  - **Result**: all updated in their slices: `sast-scanning.md` (uncapped floors and the exemptions file,
    `--write` inside Renovate with the hand run as fallback) in slices 1 and 2; `e2e-testing.md`,
    `devcontainer.md`, `wiki-maintenance.md` (`patch and minor`, majors in their own group) in slice 4;
    `android-emulator.md` (tiers) in slice 3; `MCM-Learnings.md` :432 in slice 5.
- [X] T066 Run quickstart.md §0 to §8 on the final branch and record each section's result here.
  §1, §3 and §6's "live" lines happen after merge (T071 to T073).
  - **Done when**: every §0 test file passes with `skipped 0`, and each non-live section's expected output is recorded.
  - **Result (2026-12-13, slice 6 branch, slices 1 to 3 on main)**:
    - §0: the 13 files, 414 tests, 414 pass, `skipped 0`.
    - §1: `refresh-pinned-sha256.mjs --check` passes every pin it can reach (cargo-llvm-cov 0.9.4 listed) and exits 1
      on one: `✗ rustup-init: fetch failed`. That is this dev container, not the pin: `static.rust-lang.org` is
      outside its egress allowlist (curl: `000`; github.com: `200`), as the renovate wiki page records. CI's run
      covers rustup. The scratch `ci-install-zz.sh` with `ZZ_SHA256_FOR=1` was refused by name (`✗
      scripts/ci-install-zz.sh assigns ZZ_SHA256_FOR= but has no PINS entry`) and deleted.
    - §2: `check-override-consistency.mjs` exit 0 (`17 keyed floor(s) agree and none caps past its major`);
      `dependency-advisory-check.mjs --dry-run` exit 0, `verdict=success findings=0 filed=0 existing=0`. A scratch
      `postcss: '>=8.5.18'` (cap removed) failed with exit 1, `✗ uncapped override: pnpm-workspace.yaml: postcss`,
      and was restored. The live half is T023's run.
    - §3: the guard is in §0.
    - §4: `mobile-flows.mjs ci-agent` exit 0: 7 `gate` and 4 `model-decision` rows. The live half is T036.
    - §5: `dependency-automerge.mjs pass --dry-run` with no issue or write token: exit 0, `main 26aebd886028 is still
      running CI or its deploy` (no open Renovate PR to list). The verdicts were exercised over the 25 most recent
      closed Renovate PRs: majors (#1241, #1239), held groups (#1240, #1242, #1211) and the Langfuse minor #1238
      (`never-package`) ineligible, the routine and security ones eligible. Pause was exercised in T050 (`paused —
      nothing done`, label removed).
    - §6: `failure-cause.test.mjs` is in §0. The live half is T073.
    - §7: `merge-when-green 999999 --dry-run` → exit 1, `outcome=failed reason=nothing merged: PR #999999 not found`;
      `wait-for-deploy --sha a3e51a42… --timeout 5` → exit 1, `deploy failed: cd-deploy run 9218 for a3e51a42c9fb`;
      `merge-when-green --bogus` → exit 2, `outcome=usage reason=unrecognised argument(s): --bogus`.
    - §8: `renovate-health.mjs --dry-run` exit 0, every new section present (see T061); mobile reads `unknown` until
      the first `main` run after slice 3 publishes `step:maestro-agent-results`.
- [X] T067 **Close-out re-search**: re-run T002's searches for the OLD identifiers (`Nothing auto`, the
  superseded group names, "uncapped floors … named", `sanctioned interaction`, `flows=(`). Every remaining
  hit in a document that states current procedure is fixed, or justified here.
  - **Done when**: the command and the residual hits with their dispositions are recorded here.
  - **Result (2026-12-13, slice 6 branch)**: for each term, `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/'
    ':!docs/proposals/' ':!docs/decisions/'`, over `Nothing auto`, `sanctioned interaction`, `flows=(`, `uncapped
    floors` and every superseded group name. Fixed in this pass (present tense → the new groups): the
    "sanctioned interaction" rule in both renovate pages (a person and the controller tick alike); Node's two groups;
    the rust, python and uv rows of the toolchain table and the rust packageRule line, in both pages; the CI-action
    holds (after `ci tooling`); the Tamagui pin (one group per track, after `patch and minor`); the Playwright and
    OpenWiki-generator grouping lines; the Friday rate-limit advice; ADR-0002's Related line. Residual hits, all kept:
    - `Nothing auto`: `docs/runbooks/Server-Setup-Runbook.md:533` ("Nothing automated uses it") is another subject.
    - `docker base images`, `docker digest pins`, `uv pin`, `python toolchain` in the two renovate pages: the
      slot-allocation history (runbook :136 to :171, wiki :114 to :155), which both pages introduce as predating
      feature 117; the dated 2026-09 investigations (runbook :527, :550, :764, :778 to :864, :1228 to :1243; wiki
      :400 to :404, :581); the item #308 record (:1344); and the lines that name the old group as the former one
      ("before feature 117", "until feature 117", "then").
    - `js patch/minor`, `cargo deps`: `openwiki/projects/ci-cd-pipeline.md:190` and `:223` are dated measurements
      (2026-08, PR #216).
    - `docker base images` in `openwiki/decisions/adr-0002-stateful-major-upgrades.md:30` and `:149`: a summary of
      the ratified ADR as written; Langfuse still keeps its own group, outside `docker images` (slice 5).
    - `pnpm pin` (runbook :32, wiki :31) is the pin itself, now a `ci tooling` member, not the old group.
    - `` `tamagui` `` (`openwiki/projects/repository.md:129`, wiki :492) names the package, not a group.
    - `flows=(`, `uncapped floors`, `nx monorepo`, `python deps`: no hits.
- [X] T068 Final validation (`openwiki/invariants/feature-validation-checklist.md`), for the tiers this
  feature's diff touches:
  - `node --test scripts/__tests__/*.test.mjs` (`skipped 0`);
  - `node scripts/check-override-consistency.mjs`, `node scripts/refresh-pinned-sha256.mjs --check`, `node scripts/check-toolchain-consistency.mjs`, `node scripts/check-no-argv-secrets.mjs`;
  - `pnpm nx run movie-assistant:test --output-style=static` (pyproject changed);
  - the okf targets;
  - `git diff origin/main -- .forgejo/workflows/app-ci.yml` across the feature shows no change to any `paths` filter (FR-015, US3-AC6).

  The web E2E regression is run by each slice PR's CI, which still runs the full pipeline. Its results go in the PR comments, not here.
  - **Done when**: each command's result line is recorded here.
  - **Result (2026-12-13, slice 6 branch)**:
    - `node --test scripts/__tests__/*.test.mjs`: 3102 tests, 3101 pass, 1 fail, `skipped 0`. The failure is
      `check-pnpm-version`'s real-tree test: this container's PATH pnpm is 12.25.1 against the 12.28.0 pin (the
      worktree's own `pnpm --version` reads 12.28.0). It is the local install, untouched by this feature; CI installs the pin.
    - `check-override-consistency.mjs`: exit 0, `17 keyed floor(s) agree and none caps past its major; 3 plain
      pin(s) and 2 Python override(s) are bounded`.
    - `refresh-pinned-sha256.mjs --check`: every reachable pin agrees; `rustup-init: fetch failed`, exit 1, because
      `static.rust-lang.org` is outside this container's egress allowlist (T066 §1). Left to CI.
    - `check-toolchain-consistency.mjs`: exit 0. `check-no-argv-secrets.mjs`: `✅ no argv-secret arguments`.
    - `pnpm nx run movie-assistant:test --output-style=static --skip-nx-cache`: exit 0, `1343 passed, 1 skipped`.
      The skip is the property test's own guard (`test_resolvers_properties.py:428: Identical years — not the
      ambiguous case`), not an environment skip.
    - okf: `[openwiki-okf] ✅ 78 concepts conformant`; `[openwiki-governance] ✅ 1317 documentation path(s)
      classified … protected passages intact`.
    - `git diff dbe798d1^1 HEAD -- .forgejo/workflows/app-ci.yml`: 16 changed lines (slice 3's mobile tier
      steps), none of them a `paths` filter entry (FR-015, US3-AC6).
- [X] T069 **Record the test count** (feature 108, FR-027), after the last code commit and immediately
  before opening the final PR: run `node scripts/backlog.mjs record-tests --spec specs/117-dependency-update-reliability --point close-out`
  and record here the count, the delta since the merge base and the exit code. On a non-zero exit, record
  the counts and the exit code, say so, and continue.
  - **Result (2026-12-13)**: at `491fa8c`, 6878 test declarations (nodeTest 2889, jest 2157, playwright 214,
    pytest 1212, rust 348, maestro 47, rego 9, shell 2); at the merge base `867b037` (main with slices 1 to 5
    merged), 6872, so +6 for this slice; exit 0, posted on proposal #1248.
- [X] T070 **Open the PR** for slice 6, the one that completes the feature (`117-us8-weekly-report`):
  `git push origin HEAD:117-us8-weekly-report`, then `node scripts/forge-pr.mjs open` titled
  `feat(117): weekly dependency report and triage [Full Feature]`. `forge-pr.mjs open` refuses that title
  while any task above is unchecked; this task and the `(after merge)` tasks are exempt. Tick this task
  in the branch's last commit and quote the branch, the PR number and the commit sha. CI evidence goes in
  the PR's closing comment and in proposal #1248's closing comment, posted with `MCM_FORGE_ISSUE_TOKEN`.
  - **Opened**: `117-us8-weekly-report`, PR #1255, at `75cfc46c25e6` (before this tick).
- [ ] T071 (after merge) Enable automatic merging. Confirm US1 to US4 are on main, `DEP_AUTOMERGE_TOKEN`
  exists (T045), and the ledger is open (T046). Dispatch `dependency-automerge.yml` once and read its log.
  Then watch the first 3 scheduled passes and the first `merged` and `deploy` ledger records. Measure
  the controller's runner cost with `node scripts/ci-status.mjs queue --from <ISO> --to <ISO>` over the
  first 24 hours: its queue wait, its run time per pass, and how long it delayed other jobs (research R6).
  - **Done when**: the run ids and the first ledger records (or "no eligible PR yet") are recorded here.
  - **First passes (2026-12-13)**: US1 to US4 merged (#1249 to #1252), `DEP_AUTOMERGE_TOKEN` present (T045), ledger
    #1253 open with no `automerge/*` label. The controller merged with #1254 at 11:45Z and was not dispatched by
    hand: the schedule ran it. The first three scheduled passes all succeeded:
    - run 9830, task 33330: 12:09:07Z to 12:09:24Z;
    - task 33360: 12:30:27Z to 12:30:40Z;
    - task 33361: 13:00:27Z to 13:00:39Z.

    Each got the runner the second it was created and ran 12 to 17 s. Ledger #1253 holds **no record: no eligible PR
    yet**, with zero open Renovate PRs at 13:01Z (a pass with nothing to do writes nothing, by design). The forge
    exposes no job log, and a green run's bundle carries none, so the exit status, the ledger and the task timing
    are the evidence. Still open: the 24-hour runner-cost measurement (`ci-status.mjs queue`), and the first
    `merged` and `deploy` records, which need a Renovate PR (next window: Friday 2026-12-18).
- [ ] T072 (after merge) First Friday window after delivery (SC-001, SC-005, SC-012). Record:
  - the `renovate/ci-tooling` PR carries its checksums with no human commit;
  - the routine PR count is ≤4;
  - `advisory-check` finished before `renovate`, with its verdict;
  - the #311 digest shows every new section.
  - **Done when**: the PR numbers, the run id and the digest link are recorded here.
- [ ] T073 (after merge) **Done when** (SC-008 to SC-011, SC-013) for the first complete weekly round
  after delivery:
  - the batch is merged and deployed the same day it was created;
  - zero Engineer actions, zero hand-started Renovate runs and zero hand ticks, with the ledger and the #311 digest as evidence;
  - no major and no PR with a failed or missing check was merged automatically.

  Record the evidence here and in a closing comment on proposal #1248. If the round misses a limit, name
  which one and file a backlog item. Do not tick this task.


### Follow-up: a hung flow must not reach the step ceiling (item #1270, US4 regression)

Measured on main `b0c37ffb` (app-ci run 9950, 2026-12-14): Maestro hung for 29 minutes in
`agent-navigate-movie` (model-decision). Nothing bounded a single attempt, so the 2580 s step ceiling killed the
step with 124. The retry loop never saw a failed attempt, and a model-decision flow failed `app-e2e`, against
US4-AC2. `trigger-cd` was skipped and the deploy was dispatched by hand.

- [X] T074 [US4] Extend `scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs`. Its stub gains a hang
  (`exec sleep 60`) and `MCM_FLOW_TIMEOUT_SECONDS`. Add: a hung model-decision flow is recorded
  `FAIL 3 tier=model-decision`, the step exits 0 and every later flow runs; a hung gate flow fails the step; the
  default per-flow limit is at least 2x the slowest measured flow (180 s), and three timed-out attempts stay
  under half the `maestro-agent-flows` ceiling in `scripts/ci-step-ceilings.tsv`.
  - **Scenarios covered**: US4-AC2, US4-AC4
  - **Verify RED**: `node --test --test-name-pattern="hung|three timed-out" scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs`.
    Expected: 3 fail (the hang outlives each attempt; no `MCM_FLOW_TIMEOUT_SECONDS` default in the runner).
    *(Done 2026-12-14: RED, 3 fail as expected.)*
- [X] T075 [US4] In `run_flow` (`scripts/ci-mobile-agent-flows.sh`), run `maestro-run.sh` under
  `timeout --kill-after=30 "${MCM_FLOW_TIMEOUT_SECONDS:-420}"`, name a timed-out attempt with a `::warning::`,
  and return its exit code, so the retry loop and the tier rule decide as for any failed attempt.
  - **Verify GREEN**: `node --test scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs`. Expected: 9 pass, 0 fail.
    *(Done 2026-12-14: GREEN, 9 pass / 0 fail / 0 skipped.)*

---

## Dependencies & Execution Order

### Phase dependencies

- **Setup (Phase 1)**: none.
- **Foundational (Phase 2)**: needed only by US5, US6 and US7.
- **US1 (Phase 3), US2 (Phase 4), US3 (Phase 5), US4 (Phase 6)**: depend only on Setup, and are independent of one another.
- **US7 (Phase 7)**: depends on Phase 2.
- **US5 (Phase 8)**: depends on US7. Its live enablement (T071) depends on US1 to US4 being on main (the spec ranks automatic merging below Stories 1 and 2 for exactly this).
- **US6 (Phase 9)**: depends on US5's controller and ledger.
- **US8 (Phase 10)**: depends on US2 (the advisory job), US5 (the ledger) and US4 (the mobile counts).
- **Polish (Phase 11)**: doc and wiki tasks ride inside each slice; validation and close-out come last.

### PR slices (plan, "Delivery slices")

| slice | tasks | branch | merges |
|---|---|---|---|
| 1 | T006 to T012 | `117-us1-complete-tool-bumps` | first |
| 2 | T013 to T025 | `117-us2-breakage-on-main` | second |
| 3 | T030 to T037 | `117-us4-mobile-tiers` | third |
| 4 | T026 to T029 | `117-us3-routine-groups` | fourth |
| 5 | T004, T005, T038 to T057 | `117-us5-automerge` | fifth, enabled by T071 |
| 6 | T058 to T061, T066 to T070 | `117-us8-weekly-report` | last, `[Full Feature]` |

Each slice also carries its share of T062 to T065.

### Within each story

The test task is verified RED, then the paired implementation task is verified GREEN, then the
story's live check runs, then the PR opens. Measurement tasks (T008, T023, T039, T053) come before the
implementation that depends on their answer.

### Parallel opportunities

- US1, US2, US3 and US4 can be built in parallel, on separate branches.
- Within US2: T013, T014, T015 and T016 (four test files).
- Within US5: T042, T043 and T044. Within US6: T051 and T052.
- T062 to T065 (different files).
- Keep the sandbox memory limit in mind ([[sandbox-disk-hygiene]]): at most one background agent.

---

## Parallel Example: User Story 2

```bash
# The four US2 test tasks touch four different files:
Task: "Extend scripts/__tests__/check-override-consistency.test.mjs (T013)"
Task: "Create scripts/__tests__/dependency-advisory-check.test.mjs (T014)"
Task: "Extend scripts/__tests__/renovate-workflow.guard.test.mjs for advisory-check (T015)"
Task: "Extend renovate-verdict and renovate-health tests for job outcome (T016)"
```

## Parallel Example: User Story 5

```bash
Task: "Create scripts/__tests__/dependency-automerge-policy.guard.test.mjs (T042)"
Task: "Create scripts/__tests__/dependency-automerge.test.mjs (T043)"
Task: "Create scripts/__tests__/dependency-automerge-workflow.guard.test.mjs (T044)"
```

---

## Implementation Strategy

### MVP first (User Story 1)

1. Phase 1 (T001 to T003).
2. Phase 3 (US1). Merge slice 1. The next window's tool bumps arrive complete. This is the
   highest-payoff, lowest-risk change (item #1127's unfinished half).

### Incremental delivery

1. US1, then US2 (breakage visible on main; overrides capped).
2. US4 (main stops turning red on model answers), then US3 (fewer PRs).
3. US7, US5 and US6 together as slice 5, enabled only after 1 to 4 are live (T071).
4. US8 last. It reports on everything above and completes the feature.

### Why this order

Automatic merging is safe only when a red PR means the update itself is the problem. US1 removes the
PRs that are red by design. US2 removes the shared red. US4 removes the model red on main. Merging
automatically before those land would merge on noise, or stall on it.

---

## Notes

- [P] tasks touch different files and have no dependency on an incomplete task.
- A test that passes before its implementation is fixed before implementing. When the behaviour exists
  already, use a mutation RED: apply a named source edit, observe the failure, revert.
- A guard that fails because this feature changed what it protects is updated at the cause, never
  deleted (AGENTS.md). This applies to `renovate-workflow.guard.test.mjs` (groups, automerge) and the
  `check-override-consistency.mjs` selftest.
- Commit from the worktree only. Push each slice before the session ends, because the worktree does not
  survive a rebuild.

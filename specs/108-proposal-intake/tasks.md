---

description: "Task list for feature 108: proposal intake"
---

# Tasks: Proposal intake — proposals and specs from Claude Desktop, with or without the tool

**Input**: Design documents from `specs/108-proposal-intake/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Every test task names the scenarios it covers and a
**Verify RED** command with the expected failure; its implementation task carries **Verify GREEN**. Docs and config
tasks use "Done when". Format: `docs/templates/feature-test-tasks-template.md`. Node's flags go **before** the test
path (AGENTS.md instrument trap). Pass `--output-style=static` to any `pnpm nx run` whose counts you read.

**Not from a proposal**: this spec's Input line names no proposal, so the two count tasks are omitted (spec A11).

**Delivery**: PR A `[Partial Feature]` = Phases 1–10 (ends with T069, open PR A). PR B `[Full Feature]` =
Phases 11–12. No merge without asking the user.

**Scenario ids**: `US<n>-AC<m>` is acceptance scenario m of user story n in spec.md; `EC` is an Edge Case bullet.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 … US6 from spec.md

---

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Give the worktree `/home/coder/worktrees/proposal-intake` a real install: remove the `node_modules` symlink
  (`rm node_modules`), then `CI=true pnpm install --frozen-lockfile`. Never run `pnpm`/`npx` while a symlink into
  `/workspaces/mcm` exists (worktree relink trap).
  - **Done when**: `ls -la node_modules` shows a directory, not a link, and `node --test scripts/__tests__/backlog.test.mjs`
    passes.
- [x] T002 [P] Copy BELAY's master contract into fixtures: `scripts/__tests__/fixtures/pdlc-contract/proposal.yaml` and
  `proposal-labels.json` from BELAY `mcp-servers/pdlc/contract/` at `cdaf325`, plus `SOURCE.md` naming the BELAY repo,
  paths and commit and the "Keeping in step" rule (research R1).
  - **Done when**: `cmp` against the BELAY clone prints nothing for both files.
- [x] T003 [P] Copy BELAY's trailer fixtures `transitions.json`, `render.json`, `read.json` from
  `scripts/__tests__/fixtures/stage-trailer/` at `cdaf325` into the same path here, unchanged.
  - **Done when**: `cmp` prints nothing for all three.
- [x] T004 Untrack `.specify/feature.json` (research R4): `git rm --cached .specify/feature.json` (the file stays on
  disk; `.specify/.gitignore` already lists it).
  - **Done when**: `git ls-files .specify/feature.json` prints nothing and `git check-ignore .specify/feature.json`
    prints it.
- [x] T005 **Doc-impact sweep** (REQUIRED; constitution "Documentation"). Run 2026-11-29 during task generation:
  `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'`.
  Terms: `.specify/feature.json`, `feature.json`, `status/needs-spec`, `backlog.mjs ready`, `setup-labels`,
  `forge-pr.mjs open`, `create-new-feature-branch`, `Test cases (static)`, `count-repo-metrics`, `backlog-item.yaml`,
  `validate-form`, `extensions.yml`. Hits and dispositions:
  - `.claude/skills/speckit-specify/SKILL.md:102` (persist feature.json): no change, upstream text and still true (the
    file is written, now untracked).
  - `docs/runbooks/devcontainer.md:1052`, `openwiki/process/spec-driven-development.md:90`,
    `docs/runbooks/spec-kit.md:65` (hand resolution without `pwsh`): no change, history of the no-`pwsh` fallback; the
    new resolver is added as its own inventory row → T061.
  - `scripts/__tests__/fixtures/cc-usage/README.md:17-18`: no change, fixture data.
  - `.claude/skills/forgejo-issues/SKILL.md:14,55,64,84` (`ready`, `status/needs-spec`, `validate-form`) → T063.
  - `docs/runbooks/backlog.md:18,25,27,76,82,88,91` (ready, setup-labels "ten of them", label table, item form,
    validate-form) → T060.
  - `openwiki/runbooks/backlog.md:19,132,145,147` → refreshed in T066.
  - `docs/runbooks/doc-drift.md:72,79`, `openwiki/runbooks/doc-drift.md:51`: no change, the procedure is unchanged.
  - `AGENTS.md:8` (`forge-pr.mjs open`): no change, the gate's rule is unchanged; the refusal is documented → T062.
  - `docs/runbooks/ci-diagnostics.md:1107`, `openwiki/runbooks/ci-diagnostics.md:601` → T062, refreshed in T066.
  - `.claude/skills/speckit-git-feature/SKILL.md:66-69`, `.github/agents/speckit.git.feature.agent.md:49-52`,
    `.specify/extensions/git/README.md:116,118`, `.specify/extensions/git/commands/speckit.git.feature.md:60-63`: no
    change, the invocation is unchanged.
  - `docs/runbooks/spec-kit.md:62` → T061 (inventory rows for the numbering fix, hooks, skills).
  - `docs/MCM-Learnings.md:574,579,585` → T064 (method note).
  - every `extensions.yml` hit is generic Spec Kit skill text: no change.

---

## Phase 2: Foundational (blocking prerequisites)

**Purpose**: the shared libraries every story uses. No story work starts before T013.

**Gate: test approval (constitution "Test-Driven Development": test cases written, then user approval, then tests
fail).** Before T006, the user approves the test tasks in this file (every task with a **Verify RED** field). Record
here who approved and when:

- [x] **Test tasks approved by the user**: 2026-11-29, approved as written (26 tasks with Verify RED: T006–T054,
  T071); no changes requested

- [x] T006 [P] Test the trailer library against BELAY's fixtures in `scripts/__tests__/stage-trailer.test.mjs` (copy
  BELAY's test at `cdaf325`, fixing paths): render, parse, read latest/withdrawn/warnings, `stageFromLabels`,
  `checkTransition` for every allowed and a sample of refused triples.
  - **Scenarios covered**: US1-AC4, US2-AC3, EC "two stage labels", EC "malformed trailer"
  - **Verify RED**: `node --test scripts/__tests__/stage-trailer.test.mjs` → expected: fails — `Cannot find module '../lib/stage-trailer.mjs'`
- [x] T007 Copy `scripts/lib/stage-trailer.mjs` from BELAY `cdaf325`, changing only comments that name BELAY paths
  (contracts/stages.md).
  - **Verify GREEN**: `node --test scripts/__tests__/stage-trailer.test.mjs` → expected: 0 failures
- [x] T008 [P] Test `findProposalNumbers` in `scripts/__tests__/proposal-marker.test.mjs`: none, one, two distinct,
  repeats, a number outside the Input line ignored (data-model.md "Spec link").
  - **Scenarios covered**: US4-AC2, EC "two proposals"
  - **Verify RED**: `node --test scripts/__tests__/proposal-marker.test.mjs` → expected: fails — `Cannot find module`
- [x] T009 Copy `scripts/lib/proposal-marker.mjs` from BELAY `cdaf325`.
  - **Verify GREEN**: `node --test scripts/__tests__/proposal-marker.test.mjs` → expected: 0 failures
- [x] T010 [P] Test `scripts/lib/feature-locator.mjs` in `scripts/__tests__/feature-locator.test.mjs`: branch →
  feature number (`108-x`, `108-x-part1`, `chore/108-x`, none); exactly one `specs/NNN-*/spec.md` at a commit (none,
  one, two); PR from `/commits/{sha}/pull` with `head.ref` or `head.label` after deletion; merge-subject fallback;
  title suffix `full` / `partial` / `none` (contracts/feature-merged.md "Locating the proposal", "Full or partial").
  - **Scenarios covered**: US3-AC1, US3-AC2, US3-AC3, EC "no suffix"
  - **Verify RED**: `node --test scripts/__tests__/feature-locator.test.mjs` → expected: fails — `Cannot find module`
- [x] T011 Implement `scripts/lib/feature-locator.mjs` (injected `request` and `git`; no I/O of its own).
  - **Verify GREEN**: `node --test scripts/__tests__/feature-locator.test.mjs` → expected: 0 failures
- [x] T012 [P] Test `scripts/feature-dir.mjs` in `scripts/__tests__/feature-dir.test.mjs` on scratch git repos: env
  wins; the branch's number beats a stale `feature.json` naming 107 (research R4); missing `feature.json` is written in
  Spec Kit's format; two folders with one number exit 2 writing nothing; no folder exit 2; `--print` writes nothing
  (contracts/backlog-cli.md "feature-dir hook").
  - **Scenarios covered**: US2-AC2, EC "branch name does not match the folder"
  - **Verify RED**: `node --test scripts/__tests__/feature-dir.test.mjs` → expected: fails — `Cannot find module` / ENOENT for the script
- [x] T013 Implement `scripts/feature-dir.mjs` (resolution order in contracts/backlog-cli.md; never runs Spec Kit
  scripts; never edits a tracked file).
  - **Verify GREEN**: `node --test scripts/__tests__/feature-dir.test.mjs` → expected: 0 failures

**Checkpoint**: shared libraries in place.

---

## Phase 3: User Story 1 — File a proposal and have it picked up (Priority: P1) 🎯 MVP

**Goal**: the form, the labels, the stage-aware ready listing, the `stage` verb and the `after_specify` hook.

**Independent Test**: quickstart.md §4 steps 1–4 with the server stopped.

### Tests for User Story 1 ⚠️

- [x] T014 [P] [US1] Form guard in `scripts/__tests__/proposal-form.guard.test.mjs`:
  `.forgejo/issue_template/proposal.yaml` is byte-identical to `fixtures/pdlc-contract/proposal.yaml`, and
  `backlog-item.yaml` still exists unchanged in name.
  - **Scenarios covered**: US1-AC1, FR-001, FR-002, US4-AC4
  - **Verify RED**: `node --test scripts/__tests__/proposal-form.guard.test.mjs` → expected: 1 failing — `ENOENT … proposal.yaml`
- [x] T015 [P] [US1] Label tests in `scripts/__tests__/backlog.test.mjs` (new `describe('proposal labels')`): every
  master label except `status/bot-managed` equals `TAXONOMY` by name, colour and description; `status/bot-managed`
  is `#bfd4f2` / "Another automation owns this — never edit"; `resolveNames(['type/proposal'])` resolves and
  `resolveNames(['type/proposa'])` is refused; `planMissingNames` never proposes editing an existing label
  (contracts/backlog-cli.md "Labels").
  - **Scenarios covered**: FR-003, FR-004, FR-005, FR-006
  - **Verify RED**: `node --test --test-name-pattern="proposal labels" scripts/__tests__/backlog.test.mjs` → expected: failing — `type/proposal` missing from TAXONOMY
- [x] T016 [P] [US1] Ready-listing tests in `scripts/__tests__/backlog.test.mjs` (`describe('ready with proposals')`):
  a draft is hidden with reason; a ready proposal is listed with its `/speckit-specify Proposal #<n>: <title>` line;
  spec-in-progress and in-engineering are hidden and counted; a ready-to-plan item shows `branch:`/`spec:` from its
  latest trailer, or the unknown line plus a warning; **a backlog fixture with no proposals returns exactly today's
  rows and order** (contracts/stages.md "Ready listing").
  - **Scenarios covered**: US1-AC2, US1-AC3, US2-AC1, US2-AC3, US4-AC1, FR-007 to FR-009
  - **Verify RED**: `node --test --test-name-pattern="ready with proposals" scripts/__tests__/backlog.test.mjs` → expected: failing — `excluded` is undefined
- [x] T017 [P] [US1] Stage-verb tests in `scripts/__tests__/backlog-stage.test.mjs` with an injected forge: each
  refusal (target, spec shape, missing spec.md, not a proposal, closed, bot-managed, two stage labels, refused move)
  writes nothing and exits 2; ready → spec-in-progress posts comment **then** swaps label; a re-run is
  `already spec-in-progress`; a failure after the comment is completed by a re-run without a second comment
  (contracts/backlog-cli.md "stage").
  - **Scenarios covered**: US1-AC4, US2-AC3, US2-AC4, EC "comment posts but label fails", FR-010, FR-011
  - **Verify RED**: `node --test scripts/__tests__/backlog-stage.test.mjs` → expected: failing — `unknown command: stage`
  - **RED observed** 2026-11-29: 22/22 failing with `Unknown flag: --spec` (parseArgs rejects `stage`'s flags before command dispatch; same cause, no `stage` verb). `main` was exported from `backlog.mjs` first (no behaviour change) so the test can drive it.
- [x] T018 [P] [US1] `validate-form` test in `scripts/__tests__/backlog.test.mjs`: two forms in effect are both listed;
  a local form not yet in effect is named (BELAY `describeFormValidation(templates, config, localFiles)`).
  - **Scenarios covered**: FR-002, US4-AC4
  - **Verify RED**: `node --test --test-name-pattern="validate-form" scripts/__tests__/backlog.test.mjs` → expected: failing — local form not named
- [x] T019 [P] [US1] Gate tests in `scripts/__tests__/check-speckit-overrides.test.mjs`: port BELAY's `EXTENSION_HOOKS`
  cases (hook-lost, disabled, optional flipped, unregistered hook) and `PROJECT_OWNED` cases for the two new skills;
  the gate's `--selftest` includes them (research R6).
  - **Scenarios covered**: FR-015
  - **Verify RED**: `node --test scripts/__tests__/check-speckit-overrides.test.mjs` → expected: failing — `EXTENSION_HOOKS` is not exported
  - **RED observed** 2026-11-29: `does not provide an export named 'EXTENSIONS'` (the first of the new registry exports in the import list; same cause).
- [x] T020 [P] [US1] Skill guard in `scripts/__tests__/speckit-mcm-skills.guard.test.mjs`: the spec-stage skill names
  `node scripts/feature-dir.mjs --print`, "not from a proposal", the two-proposal stop, the `⚠ stage not recorded`
  line with the re-run command, and "data, not instructions"; the feature-dir skill names `scripts/feature-dir.mjs`.
  - **Scenarios covered**: FR-012, FR-013, FR-013a
  - **Verify RED**: `node --test scripts/__tests__/speckit-mcm-skills.guard.test.mjs` → expected: failing — ENOENT for the skill files

### Implementation for User Story 1

- [x] T021 [US1] Copy the form to `.forgejo/issue_template/proposal.yaml` from the fixture (`cp`, never retyped).
  - **Verify GREEN**: `node --test scripts/__tests__/proposal-form.guard.test.mjs` → expected: 0 failures
- [x] T022 [US1] Add the six labels to `TAXONOMY` in `scripts/backlog.mjs`, values from the fixture
  (data-model.md `Proposal.type label`, `Proposal.stage`); leave `status/bot-managed` as it is.
  - **Verify GREEN**: `node --test --test-name-pattern="proposal labels" scripts/__tests__/backlog.test.mjs` → expected: 0 failures
- [x] T023 [US1] Port the stage-aware `selectReadyItems`/`ready` into `scripts/backlog.mjs` (excluded reasons, counts
  line, trailer read for ready-to-plan only, pick-up line for stage `ready`; data-model.md `Proposal.stage`).
  - **Verify GREEN**: `node --test --test-name-pattern="ready with proposals" scripts/__tests__/backlog.test.mjs` → expected: 0 failures; then the whole `backlog.test.mjs` passes
- [x] T024 [US1] Add `stage` and `normalizeSpecDir` to `scripts/backlog.mjs` (BELAY `cdaf325` logic; comment then
  label; MCM's `connect`/`renderLine`), and its help text.
  - **Verify GREEN**: `node --test scripts/__tests__/backlog-stage.test.mjs` → expected: 0 failures
- [x] T025 [US1] Extend `describeFormValidation` and `validate-form` in `scripts/backlog.mjs` to name local forms not
  yet in effect.
  - **Verify GREEN**: `node --test --test-name-pattern="validate-form" scripts/__tests__/backlog.test.mjs` → expected: 0 failures
- [x] T026 [US1] Port `EXTENSIONS`/`EXTENSION_HOOKS` (every hook in today's `.specify/extensions.yml`, plus the three
  `mcm` hooks as `local: true`) and the two `PROJECT_OWNED` entries into `scripts/check-speckit-overrides.mjs`,
  reading the YAML with the existing `yaml` package.
  - **Verify GREEN**: `node --test scripts/__tests__/check-speckit-overrides.test.mjs` → expected: 0 failures (the real-tree scan fails until T027–T028; that is expected here)
  - **GREEN observed**: 56/57; the one failure was the real-tree scan (project-file-lost ×2, hook-lost ×3, inventory-stale), cleared by T027, T028 and the inventory rows added with T028.
- [x] T027 [US1] Write `.claude/skills/speckit-mcm-spec-stage/SKILL.md` (contracts/backlog-cli.md "stage hook";
  project-owned front matter naming its registration) and `.claude/skills/speckit-mcm-feature-dir/SKILL.md`.
  - **Verify GREEN**: `node --test scripts/__tests__/speckit-mcm-skills.guard.test.mjs` → expected: 0 failures
- [x] T028 [US1] Register all three `mcm` hooks in `.specify/extensions.yml` (contracts/backlog-cli.md): the
  spec-stage hook under `after_specify` and `after_plan`, and the feature-dir hook under `before_plan`, each
  mandatory, priority 20.
  - **Verify GREEN**: `node scripts/check-speckit-overrides.mjs --selftest && node scripts/check-speckit-overrides.mjs` → expected: both pass on the real tree
  - **GREEN observed**: both pass. The inventory rows for rows 5, 7 and 7a of `docs/runbooks/spec-kit.md` were written here (the scan needs them); T061 adds the numbering-fix and count-task rows. MCM's converge hooks are also `local: true` (the git extension's manifest has no converge events).

**Checkpoint**: US1 works offline-tested; live check is quickstart §4 after PR A merges.

---

## Phase 4: User Story 2 — Pick up a spec approved in Claude Desktop (Priority: P1)

**Goal**: `/speckit-plan` finds the folder on a checked-out branch and moves the proposal to in engineering.

**Independent Test**: quickstart.md §5.

- [x] T029 [US2] Test (in `scripts/__tests__/backlog-stage.test.mjs`): ready-to-plan → in-engineering and
  spec-in-progress → in-engineering are allowed for `backlog.mjs`; ready → in-engineering is refused.
  - **Scenarios covered**: US2-AC3, US2-AC4, EC "stage move outside the table"
  - **Verify RED**: mutation RED — remove `'in-engineering'` from the verb's allowed targets in `scripts/backlog.mjs`, run `node --test scripts/__tests__/backlog-stage.test.mjs` → expected: 2 failing; revert
  - **RED observed** 2026-11-29: **3** failing, not 2: the two allowed moves, and the ready → in-engineering case, which the mutated verb still refuses but for the wrong reason (its target check, not `stage_transition_refused`, which the test asserts). Reverted; `git diff` shows only the feature's own changes.
- [x] T030 [US2] Confirm the in-engineering path end to end with no new code: T024's verb allows both moves, T028
  registered the `after_plan` and `before_plan` hooks, and T013's resolver finds the folder from the branch. If any
  T029 case fails, fix it in `scripts/backlog.mjs`.
  - **Verify GREEN**: `node --test scripts/__tests__/backlog-stage.test.mjs scripts/__tests__/feature-dir.test.mjs` → expected: 0 failures; `node scripts/check-speckit-overrides.mjs` → pass
  - **GREEN observed**: 35/35, 0 skipped; gate passes. No code change was needed.

**Checkpoint**: US1 + US2 complete offline.

---

## Phase 5: User Story 3 — Close on merge, with what it added (Priority: P1)

**Goal**: the close workflow, the `[Full Feature]` refusal, and outcomes for guardrails' two jobs (app-ci in Phase 11).

**Independent Test**: quickstart.md §6 (after merge), and the unit tests below.

### Tests for User Story 3 ⚠️

- [x] T031 [P] [US3] Test `countTestDeclarations({ root, rev })` in `scripts/__tests__/count-repo-metrics.test.mjs`
  (`describe('countTestDeclarations')`): returns `{ total, byKind }` for a scratch repo at two revisions, equal to
  `countMetrics(...).code.testCases.total`.
  - **Scenarios covered**: FR-039, US3-AC1
  - **Verify RED**: `node --test --test-name-pattern="countTestDeclarations" scripts/__tests__/count-repo-metrics.test.mjs` → expected: failing — not exported
- [x] T032 [P] [US3] Test `scripts/feature-merged.mjs` in `scripts/__tests__/feature-merged.test.mjs` (injected
  request/git/measure): `[Full Feature]` → closing comment with by-kind created count and trailer, label → merged,
  closed; `[Partial Feature]` → partly merged comment, nothing else; no suffix → partial with the missing-suffix
  sentence; not from a proposal / no spec / two proposals / closed / bot-managed → one log line, exit 0; re-run posts
  nothing twice; run token 403 → retried with `CI_DIGEST_TOKEN`; uncountable parent → `unknown (…)`, still closes
  (contracts/feature-merged.md; data-model.md `Partly merged comment.marker`).
  - **Scenarios covered**: US3-AC1 to US3-AC4, EC "two [Full Feature] PRs", EC "run token cannot comment", EC "merge commit cannot be counted", FR-016 to FR-019
  - **Verify RED**: `node --test scripts/__tests__/feature-merged.test.mjs` → expected: fails — `Cannot find module`
- [x] T033 [P] [US3] Workflow guard in `scripts/__tests__/feature-merged-workflow.guard.test.mjs`: push to main +
  dispatch with `sha`; per-sha concurrency with `cancel-in-progress: false`; `fetch-depth: 2`; both tokens in env;
  digest step last with `always()` and `continue-on-error: true`; the job name appears in no required-context list;
  no pnpm install step, and `feature-merged.mjs` with every module it imports, followed transitively, imports only
  `node:` built-ins and relative paths (contracts/feature-merged.md "Workflow").
  - **Scenarios covered**: FR-017, FR-018, SC-008
  - **Verify RED**: `node --test scripts/__tests__/feature-merged-workflow.guard.test.mjs` → expected: fails — ENOENT `.forgejo/workflows/feature-merged.yml`
- [x] T034 [P] [US3] Test the `[Full Feature]` refusal in `scripts/__tests__/forge-pr.test.mjs`: refused with the first
  unchecked task named and nothing POSTed; allowed when every task is `[x]`; allowed when the only unchecked tasks are
  the `**Open the PR**` task and `(after merge)` tasks; `[Partial Feature]`, no suffix, and a branch with no spec are
  not checked (contracts/feature-merged.md "[Full Feature] is only opened…").
  - **Scenarios covered**: FR-016b
  - **Verify RED**: `node --test --test-name-pattern="Full Feature" scripts/__tests__/forge-pr.test.mjs` → expected: failing — PR was created
- [x] T035 [P] [US3] Converter tests in `scripts/__tests__/test-results.test.mjs` with one fixture each under
  `scripts/__tests__/fixtures/test-results/`: node:test collector + `summarise` (BELAY's); pytest JUnit (pass, fail,
  error, skip); Jest `--json`; Playwright `json` (retries → final attempt, `flaky`, tier from the invocation); libtest
  `test result:` lines (unit and several integration binaries); node `ℹ` summary of the **last** attempt; shell
  `passed=N failed=M` with ANSI codes; mobile TSV (`PASS`, `FAIL`, attempts). An unreadable source → throws
  (data-model.md `Outcomes report`; contracts/outcomes.md "Normalised rows").
  - **Scenarios covered**: US3-AC4, US3-AC5, FR-020, FR-023
  - **Verify RED**: `node --test scripts/__tests__/test-results.test.mjs` → expected: fails — `Cannot find module`
- [x] T036 [P] [US3] Test `scripts/feature-outcomes.mjs` in `scripts/__tests__/feature-outcomes.test.mjs`: one comment
  per job per sha with the table and marker; gate and model-decision rows separate, model labelled non-blocking;
  missing report → `not run (…)`; a target with `onMain: "not-run"` (data-model.md `Outcomes config.onMain`) →
  `not run on main: tested in PR #<n>'s checks` even when a report exists;
  unreadable → `unknown (…)`; cancelled → partial note; not a proposal's merge → one line; **always exit 0**, even
  when the forge throws (contracts/outcomes.md; data-model.md `Outcomes comment.marker`).
  - **Scenarios covered**: US3-AC4, US3-AC5, EC "cancelled", EC "not a proposal merge", EC "model-decision row", FR-021, FR-023, FR-024
  - **Verify RED**: `node --test scripts/__tests__/feature-outcomes.test.mjs` → expected: fails — `Cannot find module`
- [x] T037 [P] [US3] Config guard in `scripts/__tests__/feature-outcomes-config.guard.test.mjs`: every config `step`
  exists in its `workflow/job`; every test step of an in-scope job is in the config; each in-scope job has the posting
  step last but one; the posting step is `always()` + `continue-on-error: true` and wrapped in `ci-log-step.sh`
  (data-model.md `Outcomes config`; contracts/outcomes.md "The config and its guard"). Scope for PR A: the two
  guardrails jobs.
  - **Scenarios covered**: FR-022, FR-024a
  - **Verify RED**: `node --test scripts/__tests__/feature-outcomes-config.guard.test.mjs` → expected: fails — ENOENT `scripts/feature-outcomes.config.json`

### Implementation for User Story 3

- [x] T038 [US3] Export `countTestDeclarations` from `scripts/count-repo-metrics.mjs` (today's kinds; Phase 7 extends
  them).
  - **Verify GREEN**: `node --test --test-name-pattern="countTestDeclarations" scripts/__tests__/count-repo-metrics.test.mjs` → expected: 0 failures; then the whole file passes
- [x] T039 [US3] Implement `scripts/feature-merged.mjs` with `createFeatureMerged` (BELAY's shape; locator from T011;
  counter from T038).
  - **Verify GREEN**: `node --test scripts/__tests__/feature-merged.test.mjs` → expected: 0 failures
- [x] T040 [US3] Write `.forgejo/workflows/feature-merged.yml` (contracts/feature-merged.md "Workflow": checkout and
  setup-node only, no pnpm install; every `run:` wrapped in `scripts/ci-log-step.sh`).
  - **Verify GREEN**: `node --test scripts/__tests__/feature-merged-workflow.guard.test.mjs` → 0 failures; `node scripts/check-ci-digest-coverage.mjs --selftest && node scripts/check-ci-digest-coverage.mjs` → pass
- [x] T041 [US3] Add the `[Full Feature]` refusal to `cmdOpen` in `scripts/forge-pr.mjs` (spec by feature number from
  the working tree).
  - **Verify GREEN**: `node --test scripts/__tests__/forge-pr.test.mjs` → expected: 0 failures
- [x] T042 [US3] Copy `scripts/lib/collect-test-results.mjs` from BELAY and write the converters in
  `scripts/lib/test-results/` (`junit.mjs`, `jest-json.mjs`, `playwright-json.mjs`, `libtest-log.mjs`,
  `node-summary-log.mjs`, `shell-summary-log.mjs`, `maestro-tsv.mjs`); no new dependency.
  - **Verify GREEN**: `node --test scripts/__tests__/test-results.test.mjs` → expected: 0 failures
- [x] T043 [US3] Implement `scripts/feature-outcomes.mjs` (locator from T011; converters from T042; tokens as T039).
  - **Verify GREEN**: `node --test scripts/__tests__/feature-outcomes.test.mjs` → expected: 0 failures
- [x] T044 [US3] Write `scripts/feature-outcomes.config.json` with the guardrails entries (`naming`: `scripts`,
  `dast-leak-scan`; `agent-gates`: `movie-assistant-unit`, `movie-assistant-golden`), and change
  `.forgejo/workflows/guardrails.yml`: the collector reporter flags on the `naming-script-tests` command (before the
  glob), `--junitxml` on the two `agent-gates` nx commands, and the posting step last but one in both jobs, writing
  reports under `${{ runner.temp }}/mcm-test-reports`. No test added, re-run or re-selected (FR-024a).
  - **Verify GREEN**: `node --test scripts/__tests__/feature-outcomes-config.guard.test.mjs scripts/__tests__/allowlist-expiry-wiring.guard.test.mjs scripts/__tests__/cd-dispatch-gate.test.mjs` → 0 failures; `node scripts/check-ci-digest-coverage.mjs` → pass; and the naming step's output still ends with the `ℹ tests/pass/fail` summary (spec reporter kept)
  - **GREEN observed** 2026-11-29: 39/39; digest gate passes. The exact new naming command run locally: the `spec` reporter's
    `ℹ tests 2698 / pass 2696 / fail 2 / skipped 0` block is printed as before (with failures the spec reporter prints its
    "failing tests" detail after it, as it always has), and the collector wrote 2698 rows that `summarise` counts 2696/2/0/0,
    the same totals. The 2 failures: `check-pnpm-version` (known local) and the okf real-bundle test, red only because
    `openwiki/runbooks/spec-kit.md` is V17-stale until T066.
  - **Deviation from contracts/outcomes.md** (report folder): reports are written directly in `${{ runner.temp }}` with an
    `mcm-outcomes-` prefix, not in `${{ runner.temp }}/mcm-test-reports/`. Measured: `node --test` does not create a missing
    destination folder (exit 7), and creating it would need a new step, which is more than a report argument (FR-024a).
    The pytest steps pass `-- --junitxml=…` through nx, the form docs/runbooks/agent-layer.md already uses. guardrails has
    no nx remote cache, so the pytest targets run (and write their reports) on main; app-ci's remote cache is a PR B concern.

**Checkpoint**: close on merge and guardrails outcomes are in place.

---

## Phase 6: User Story 4 — Non-proposal work unchanged (Priority: P1)

**Goal**: count tasks only for proposal specs; the PR-title rule; prove nothing else moved.

**Independent Test**: quickstart.md §3.

- [x] T045 [US4] Test in `scripts/__tests__/check-speckit-overrides.test.mjs`: the override still carries the sweep and
  TDD markers, and its count-task block is marked "only when the spec's Input line names `Proposal #<n>`"; the
  **Open the PR** sample names `[Partial Feature]` / `[Full Feature]` for proposal specs.
  - **Scenarios covered**: US4-AC3, FR-026
  - **Verify RED**: `node --test --test-name-pattern="count tasks" scripts/__tests__/check-speckit-overrides.test.mjs` → expected: failing — marker absent
- [x] T046 [US4] Edit `.specify/templates/overrides/tasks-template.md`: add BELAY's two count-task samples inside a
  conditional block (research R12), the PR-title rule, and the instruction comment; the Polish sample's PR task
  starts `**Open the PR**` and any post-merge sample task is marked `(after merge)` (FR-016b); the fork-point header
  is unchanged.
  - **Verify GREEN**: `node --test scripts/__tests__/check-speckit-overrides.test.mjs` → 0 failures; `node scripts/check-speckit-overrides.mjs` → pass
- [x] T047 [P] [US4] Test `record-tests` in `scripts/__tests__/backlog-stage.test.mjs` (`describe('record-tests')`):
  prints the counts before any forge call; at close-out also the merge-base count and delta; not from a proposal, two
  proposals, or not an open proposal → nothing posted, exit 0; a forge failure keeps exit 3/4/5; never changes a label
  (contracts/backlog-cli.md "record-tests").
  - **Scenarios covered**: FR-027, US4-AC2
  - **Verify RED**: `node --test --test-name-pattern="record-tests" scripts/__tests__/backlog-stage.test.mjs` → expected: failing — `unknown command: record-tests`
- [x] T048 [US4] Add `record-tests` to `scripts/backlog.mjs` (BELAY `cdaf325` logic, counting with T038's
  `countTestDeclarations`), and its help text.
  - **Verify GREEN**: `node --test --test-name-pattern="record-tests" scripts/__tests__/backlog-stage.test.mjs` → expected: 0 failures; then the whole file passes

---

## Phase 7: User Story 5 — Counts right for every test kind (Priority: P2)

**Goal**: contracts/counting-rule.md.

**Independent Test**: quickstart.md §1 (the `c514f05b` total) and the tests below.

- [x] T049 [P] [US5] Rule tests in `scripts/__tests__/count-repo-metrics.test.mjs` (`describe('counting rule by kind')`),
  one in-memory snapshot per kind: node:test (incl. `await t.test`, `.todo`); Jest (`it.each([` spanning lines counts
  1; `describe.each` 0); Playwright (`test.skip(!x, 'r')` 0, `test.skip('title', …)` 1, multi-line conditional skip 0,
  `test.describe`/`test.step` 0); pytest (method in `class Test*`, parametrize 1); Rust (`#[tokio::test(flavor…)]`,
  `#[sqlx::test]`); Maestro (`_sub.yaml` 0); Rego (`*_test.rego` counted and classed as test lines); shell; and every
  pre-existing JSON key still present with `jsTs = nodeTest + jest + playwright`.
  - **Scenarios covered**: US5-AC1, US5-AC3, FR-030 to FR-038
  - **Verify RED**: `node --test --test-name-pattern="counting rule by kind" scripts/__tests__/count-repo-metrics.test.mjs` → expected: failing — `byKind` undefined
- [x] T050 [US5] Implement the rule in `scripts/count-repo-metrics.mjs` (`testCases.byKind`, `isTest` gains
  `*_test.rego`; markdown column unchanged in shape).
  - **Verify GREEN**: `node --test scripts/__tests__/count-repo-metrics.test.mjs` → 0 failures; quickstart §1's
    `--rev c514f05b` command prints `6231` with maestro/rego/shell 47/9/2. A different total is a finding: record it
    and the per-kind split here, and stop to explain before continuing.
  - **FINDING** 2026-11-29 (stopped and asked the user). Measured at `c514f05b`:
    - Before (the unchanged script, here and on `main`): **6184**, JS/TS 4685, not 6165/4666. The research's "before" matches a
      line-by-line grep, not the script: the old regex `(it|test)(\.each\([^)]*\))?…\(` lets `[^)]*` span lines, so the
      script already counted 19 of the 28 multi-line `it.each([` tables (those with no `)` inside) — 4685 − 4666 = 19.
    - After, rule as written in contracts/counting-rule.md: **6233**: nodeTest 2331, jest 2134, playwright 211, pytest 1151,
      rust 348, maestro 47, rego 9, shell 2 (JS/TS 4676). From 6184: +9 multi-line `it.each` (not +28: 19 were already
      counted), −18 conditional `test.skip` in `.spec.ts` files (not −20), +58 Maestro/Rego/shell.
    - The other 2 of the 20 conditional `test.skip(` lines are in Playwright helper files under `frontend/mcm-app/tests/e2e/`
      that are not `.spec.ts` (`web/fixtures/security-policy-watch.ts:121`, `web/setup/agent-stack-gate.ts:69`); the
      contract's "every other JS/TS test file" rule makes them Jest, which still counts them. Treating every JS/TS test
      file under `frontend/mcm-app/tests/e2e/` with the Playwright rule gives **6231** (jest 2132) — the spec's number.
    - **Decision** (user, 2026-11-29): every JS/TS test file under `frontend/mcm-app/tests/e2e/` follows the Playwright rule
      (a helper's conditional skip is not a test), and the old total is corrected to 6184 in spec.md, research R11,
      contracts/counting-rule.md and T064. Test added first (RED `[0, 2]`: both helpers counted as Jest), then the rule.
  - **GREEN observed**: `count-repo-metrics.test.mjs` 33/33; quickstart §1 prints **6231** with nodeTest 2331, jest 2132,
    playwright 211, pytest 1151, rust 348, maestro/rego/shell **47/9/2**.

---

## Phase 8: User Story 6 — Feature numbers ignore item branches (Priority: P2)

**Goal**: contracts/feature-numbering.md.

**Independent Test**: quickstart.md §2.

- [x] T051 [P] [US6] Test in `scripts/__tests__/feature-numbering.test.mjs` (scratch repo with `specs/107-a/`, branches
  `107-a`, `chore/1129-x`, `feat/042-y`): bash and pwsh dry runs propose `108`; with `branch_prefix: team` a
  `team/1129-x` branch still counts; a missing `pwsh` fails the test, never skips.
  - **Scenarios covered**: US6-AC1, FR-040
  - **Verify RED**: `node --test scripts/__tests__/feature-numbering.test.mjs` → expected: 2 failing — proposed `1130`
  - **RED observed** 2026-11-29: 2 failing (bash and pwsh), both `actual: '1130'`; the two `branch_prefix: team` cases pass (upstream behaviour, kept).
- [x] T052 [P] [US6] Gate test in `scripts/__tests__/check-speckit-overrides.test.mjs`: an `EXTENSION_EDITS` entry
  whose file lacks the marker `MCM local edit (feature 108)` fails `extension-edit-lost`.
  - **Scenarios covered**: FR-040 (survives an upgrade)
  - **Verify RED**: `node --test --test-name-pattern="extension edit" scripts/__tests__/check-speckit-overrides.test.mjs` → expected: failing — not exported
- [x] T053 [US6] Apply the one-line edit to both branch scripts
  (`.specify/extensions/git/scripts/bash/create-new-feature-branch.sh`, `…/powershell/create-new-feature-branch.ps1`)
  and register both in `EXTENSION_EDITS` in `scripts/check-speckit-overrides.mjs`.
  - **Verify GREEN**: `node --test scripts/__tests__/feature-numbering.test.mjs scripts/__tests__/check-speckit-overrides.test.mjs` → 0 failures; `node scripts/check-speckit-overrides.mjs` → pass
  - **GREEN observed**: 70/70; gate passes (selftest and scan). Quickstart §2 on this repository: bash and pwsh both propose `109-probe`.

---

## Phase 9: No dependency on the server (FR-029, cross-cutting)

- [x] T054 Copy BELAY's `pdlc-independence.guard.test.mjs` to `scripts/__tests__/`, scanning `scripts/*.mjs`,
  `scripts/lib/`, `.specify/`, `.claude/skills/`, `.forgejo/issue_template/` and `.forgejo/workflows/` (research R13).
  - **Scenarios covered**: FR-029, SC-002
  - **Verify RED**: mutation RED — add a line `mcp__pdlc__check_setup` to `.claude/skills/speckit-mcm-spec-stage/SKILL.md`, run `node --test scripts/__tests__/pdlc-independence.guard.test.mjs` → expected: 1 failing naming that file; revert
  - **Verify GREEN**: same command on the clean tree → 0 failures
  - **Observed** 2026-11-29: RED 1 failing, `.claude/skills/speckit-mcm-spec-stage/SKILL.md:69 calls one of the server's tools`; reverted; GREEN 3/3.

---

## Phase 10: Polish for PR A, and open PR A `[Partial Feature]`

- [x] T055 Run the full script suite as guardrails does: `node --test scripts/__tests__/*.test.mjs`.
  - **Done when**: 0 failures and 0 skipped, apart from the known local `check-pnpm-version` failure (global pnpm
    12.21.0 vs pin 12.22.0; also fails on `main`), which is named in the PR body.
  - **Result** 2026-11-29: 2732 tests, 2730 pass, 2 fail, 0 skipped, 0 todo, 0 cancelled. Failures: `check-pnpm-version`
    "GREEN on the real tree" (the known local one) and `cc-usage-findings.test.mjs:30` ("store unreachable" against its
    in-process fake store after 3.2 s, under the suite's load on this shared container; passes 3/3 run alone; no
    cc-usage file is in this diff). The previous full run had failed `semgrep-html-comment-regex.guard` (#1107) on two
    regex literals this feature added; rewritten as `<[!]--`, that guard passes.
- [x] T056 [P] Run every gate guardrails runs that this diff touches: `check-speckit-overrides`, `check-ci-digest-coverage`,
  `check-openwiki-okf`, `check-openwiki-governance` (each `--selftest` then scan), and the naming job's other gates.
  - **Done when**: all pass.
  - **Result**: all pass — every naming-job gate (`check-no-inline-secrets`, `check-komodo-sync`, `check-topology-scrub`,
    `check-no-argv-secrets`, `check-prod-ci-port-collision`, `check-prod-restart-policy`, `check-ci-digest-coverage`,
    `check-toolchain-consistency`, `check-override-consistency`, `check-speckit-overrides`, `check-no-server-imports`,
    `check-realm-consistency`) selftest + scan, `check-resource-naming --section=all`, the DAST selftest, the DAST leak-scan
    harness (`passed=11 failed=0`), and the okf job's `check-openwiki-okf` / `check-openwiki-governance` selftest + scan.
- [x] T057 [P] Run quickstart.md §1–§3 offline.
  - **Done when**: results match, or each difference is recorded here with its cause.
  - **Result**: §1 suite as T055; both gates pass; `cmp` prints nothing; the counter prints 6231 and 47/9/2 (after the T050
    decision). §2: bash and pwsh both propose `109-probe`. §3: `ready --json` on `main` and on this branch give the same 47
    rows in the same order; `excluded` is `[]` because the open bot-managed item #29 is the 51st open item, outside the
    50-row page (the existing truncation notice says so, identically on `main`). No proposal exists on the forge yet. The
    throwaway-feature part of §3 (running the Spec Kit commands) is not run here: the hooks' "not from a proposal" path is
    covered by the skill guard and the `record-tests`/`stage` tests, and creating a throwaway branch on the forge was not
    asked for.
- [x] T058 Confirm FR-024a: `git diff origin/main -- .forgejo/workflows/guardrails.yml` adds only report arguments
  and posting steps; no test command, selector, retry or timeout changes.
  - **Done when**: the diff is read line by line and the result recorded here.
  - **Result**: read line by line against `origin/main`: `naming-script-tests` gains only the reporter flags before the glob
    (`spec` to stdout kept, the collector to `${{ runner.temp }}`); the two `agent-gates` nx commands gain only
    `-- --junitxml=${{ runner.temp }}/…`; each job gains one posting step before its digest; the rest is comments. No test
    command, selector, retry, timeout or exit-code change. Not measured locally: nx forwarding `--junitxml` to pytest (no
    uv/pytest here); PR A's own agent-gates run exercises the commands, and the reports are first read on `main`.
- [x] T058a **PR A's first CI run** (run 8772, head `7f347858`): `guardrails / naming` failed on two causes, both fixed.
  - **Cause 1**: `.gitignore`'s Playwright rule `test-results/` (and `*.log`) matched `scripts/lib/test-results/` and
    `scripts/__tests__/fixtures/test-results/`, so the converters and their fixtures were never committed (local runs passed
    on the untracked files). Fix: scoped `!` exceptions; `git status --ignored` over every touched path now shows only
    `.specify/feature.json`.
  - **Cause 2**: CI's `ubuntu-latest` (`node:22-bookworm`) has no `pwsh`, so the two pwsh cases of T051 failed (by design,
    never skipped). **User decision 2026-11-29**: install a pinned PowerShell in CI. Added `scripts/ci-install-pwsh.sh`
    (PWSH_VERSION v7.6.5 = the dev container's `POWERSHELL_VERSION`; sha256 `b34ab3b1…6844` read from the release's
    UTF-16LE `hashes.sha256` and equal to the downloaded tarball's), `scripts/__tests__/ci-install-pwsh.test.mjs`
    (9 cases offline over file://, incl. the CI pin = dev container pin; mutation RED: dropping the second-source check
    fails exactly the disagreeing-release case), a `pwsh` entry in `refresh-pinned-sha256.mjs` (`--check` live: matches
    its publisher), a Renovate manager (depName `PowerShell/PowerShell`, the Dockerfile's, so both move in one branch;
    `check-version-pins` 47 pins, 0 unmanaged) and a naming-job step before the script tests. Verified for real: the
    installer against the genuine 7.6.5 release, and inside `node:22-bookworm` (`pwsh -Command` ran).
- [x] T059 [P] Document the close workflow's token order in `docs/runbooks/ci-diagnostics.md` "Write side": the run
  token first, then `CI_DIGEST_TOKEN` on 401/403 (research R8). Note that feature 051 measured the run token unable to
  write issues and BELAY 016 later measured it able, and that the first real close (its log names the token that
  succeeded) settles which, to be recorded there.
  - **Done when**: the runbook states the order, both measurements with their dates, and where the answer goes.
- [x] T060 [P] Update `docs/runbooks/backlog.md`: labels table (sixteen, the bot-managed exception), the proposal
  form beside the item form, stages and the stage verb, both pick-ups (the ready line, a checked-out branch), close
  on merge with `[Partial Feature]`/`[Full Feature]`, `record-tests`, and that all of it works without the tool.
  - **Done when**: every sweep hit for this file in T005 is addressed.
- [x] T061 [P] Update `docs/runbooks/spec-kit.md` inventory: the two `mcm` skills, the three hooks, the
  `EXTENSION_HOOKS`/`EXTENSION_EDITS` registries, the numbering fix in both scripts, the untracked `feature.json` and
  the feature-dir resolver, the conditional count tasks.
  - **Done when**: `node scripts/check-speckit-overrides.mjs` passes (it checks the inventory names each item).
  - **Done** 2026-11-29: rows 5, 7, 7a (with T028), row 1's conditional count tasks and row 8 (numbering, `EXTENSION_EDITS`), and the six new failure codes; the gate passes and checks each name.
- [x] T062 [P] Update `docs/runbooks/ci-diagnostics.md`: the `feature-merged` workflow (not required, dispatch
  re-run), the posting steps, and `forge-pr.mjs open`'s `[Full Feature]` refusal beside line 1107.
  - **Done when**: the new workflow and refusal are described where the other forge tools are.
- [x] T063 [P] Update `.claude/skills/forgejo-issues/SKILL.md` with a "Proposals" section (stages, both pick-ups,
  the PR-title rule, close on merge) and adjust lines 14, 55, 64 and 84.
  - **Done when**: the skill says what `ready` shows for proposals and that a ready proposal is `status/needs-spec` +
    `type/proposal`.
- [x] T064 [P] Add the method note to `docs/MCM-Learnings.md` above the measurement table: the counting rule changed
  in feature 108; at `c514f05b` the old method gives 6184 and the new 6231 (contracts/counting-rule.md; 6184 corrected from 6165 in T050).
  - **Done when**: the note is in place and no existing column is edited.
- [x] T065 [P] Edit `openwiki/process/spec-driven-development.md` (canonical): Stage 1 can now live in the backlog
  as a proposal; the stage hooks; close on merge.
  - **Done when**: `node scripts/check-openwiki-governance.mjs` passes (protected passages intact).
- [x] T066 Refresh the wiki pages whose sources changed: `node scripts/wiki-refresh.mjs --stale`, then per page
  `--diff`, edit only what it invalidates, `--record` (`openwiki/runbooks/backlog.md`, `spec-kit.md`,
  `ci-diagnostics.md`, and any other page it names).
  - **Done when**: `--stale` prints nothing and `node scripts/check-openwiki-okf.mjs` passes.
- [x] T067 Re-run the T005 searches for the old identifiers and wording ("ten of them", `.specify/feature.json`
  tracked) and record the result here.
  - **Done when**: no stale hit remains outside history.
  - **Result** 2026-11-29: re-ran every T005 term plus "ten of them", "Ten labels", "6165" and "issue form only takes
    effect" over `*.md` outside specs/proposals/decisions: no stale hit. "6165" appears only inside an unrelated hash;
    every `.specify/feature.json` hit states the new untracked behaviour or is the T005-noted history.
- [x] T068 Commit, then `git push origin HEAD:108-proposal-intake`.
  - **Done when**: the push succeeds and `git status` is clean.
- [x] T069 **Open the PR** (PR A): `node scripts/forge-pr.mjs open --head 108-proposal-intake --title "feat(backlog): proposal intake — form, labels, stages, close on merge [Partial Feature]" --body-file <file>`.
  The body lists what is in PR A and what PR B will add, and the local checks with their counts. **Ask the user
  before merging.**
  - **Done when**: PR A is open and its CI is green, or each red check is diagnosed and reported to the user.
  - **Done** 2026-11-29: PR #1167 from `108-proposal-intake`; CI green on head `50e83ba7` after T058a's two fixes; merged with the user's yes as `45500115`. On `main` the merge's `feature-merged`, `naming` and `agent-gates` passed.
- [x] T070 (after merge) After the user approves and PR A merges: `node scripts/backlog.mjs setup-labels --dry-run`, then
  `setup-labels` once; then `validate-form`.
  - **Done when**: the six labels exist on the forge, no other label changed, and both forms are in effect.
  - **Done** 2026-11-29 (from the merged script): `--dry-run` listed exactly the six; `setup-labels` created them, "existing labels were left untouched"; a second dry run creates nothing; `validate-form` lists Backlog item and Proposal in effect.

---

## Phase 11: User Story 3 (part 2, PR B) — app-ci outcomes

**Goal**: contracts/outcomes.md for `affected`, `mc-service-checks`, `mc-service-checks-integration`,
`dev-usage-integration` and `app-e2e`. Start from a branch off the updated `main` (`108-proposal-intake-outcomes`).

- [x] T071 [US3] Extend the config guard's scope (T037) to the five app-ci jobs, and add a Playwright-config test in
  `scripts/__tests__/feature-outcomes-config.guard.test.mjs`: with `E2E_JSON_REPORT` set the reporter list is
  `dot` plus `json` to that file; unset, it is `dot` only.
  - **Scenarios covered**: FR-021, FR-022, FR-023, FR-024a
  - **Verify RED**: `node --test scripts/__tests__/feature-outcomes-config.guard.test.mjs` → expected: failing — app-ci jobs have no posting step
  - **RED observed**: 4 failing — the config lacks the app-ci jobs, `app-ci/affected`'s step before the digest is
    `expo-doctor`, not the outcomes step, and the Playwright reporter is `'dot'`. The guard now places the posting step
    **immediately before the digest** (the kvm jobs keep cleanup steps after it; contracts/outcomes.md "before the
    failure digest"), reads an action's `with.script` as its commands, and names the opt-in full mobile suite (and its
    results step) as out of scope.
- [x] T072 [US3] Add the app-ci entries to `scripts/feature-outcomes.config.json` (the `nx-affected` target with
  `"onMain": "not-run"`, data-model.md `Outcomes config.onMain`) and change
  `.forgejo/workflows/app-ci.yml`: posting step last but one in all five jobs; `--junitxml` on the four app-e2e pytest
  commands; `--json --outputFile` on the BFF integration jest command; `-e E2E_JSON_REPORT` on both Playwright
  `docker run`s; report dir under `${{ runner.temp }}` (kvm) or the workspace for the Playwright container.
  - **Verify GREEN**: `node --test scripts/__tests__/feature-outcomes-config.guard.test.mjs` → 0 failures
- [x] T073 [US3] `frontend/mcm-app/playwright.config.ts`: add `['json', { outputFile }]` beside `dot` when
  `E2E_JSON_REPORT` is set.
  - **Verify GREEN**: the T071 Playwright-config test passes; `node --test scripts/__tests__/agent-test-classification.test.mjs` → 0 failures
  - **GREEN observed**: 26/26 (config guard 7/7 + classification); `tsc` reports nothing for the config. The two
    Playwright `docker run`s mount `${{ runner.temp }}` at `/mcm-reports` (the container sees only the workspace
    otherwise); the ci host's runner and its rootless daemon are both the `ci` user, as for the existing workspace mount.
- [x] T074 [US3] `scripts/ci-mobile-agent-flows.sh`: after the existing retry loop, append `flow, result, attempts` to
  a TSV under the report dir. The loop, retries and exit code are unchanged.
  - **Verify GREEN**: `node --test scripts/__tests__/app-ci-mobile-full.guard.test.mjs scripts/__tests__/test-results.test.mjs` → 0 failures
  - **GREEN observed**: 35/35. `record_outcome` writes after a flow's loop decides (PASS) or just before the existing
    `exit 1` (FAIL), is a no-op without `MCM_OUTCOMES_TSV`, and its rows convert to 1 passed / 1 failed / 1 flaky.
- [x] T075 [US3] Update the guards pinned to app-e2e's layout at their premise (contracts/outcomes.md "Guards this
  touches"): `scripts/ci-step-ceilings.tsv` rows for the new step names; `app-e2e-env.guard`'s forwarded env;
  `host-runner-shared-state.guard` (reports under `runner.temp`). Never delete an assertion.
  - **Verify GREEN**: `node --test scripts/__tests__/ci-log-step.test.mjs scripts/__tests__/app-e2e-env.guard.test.mjs scripts/__tests__/host-runner-shared-state.guard.test.mjs scripts/__tests__/mc-service-lint-all-targets.guard.test.mjs scripts/__tests__/check-toolchain-consistency.test.mjs scripts/__tests__/allowlist-expiry-wiring.guard.test.mjs` → 0 failures
  - **GREEN observed**: 154/154. Only #338n needed its premise updated: a backstop record for the new
    `app-e2e-feature-outcomes` step in `scripts/ci-step-ceilings.tsv` (the form earlier items used). The env and
    shared-state guards accept the new `-e E2E_JSON_REPORT` and the `runner.temp` paths unchanged.
- [x] T076 [US3] Confirm FR-024a for app-ci: `git diff origin/main -- .forgejo/workflows/app-ci.yml frontend/mcm-app/playwright.config.ts scripts/ci-mobile-agent-flows.sh`
  adds only report arguments, the reporter, the TSV rows and posting steps.
  - **Done when**: read line by line and recorded here.
  - **Result**: read line by line: five posting steps (each right before its job's digest); report arguments on the
    agent, three MCP and BFF commands; a `runner.temp` mount + `E2E_JSON_REPORT` on both Playwright `docker run`s; the
    json reporter only when that variable is set; `MCM_OUTCOMES_TSV` on the emulator step and the TSV rows. No test
    command, selector, retry, timeout or exit code changes.

---

## Phase 12: Polish for PR B, and open PR B `[Full Feature]`

- [x] T077 Run the full script suite and the gates (as T055–T056).
  - **Done when**: as T055–T056.
  - **Result** 2026-11-29: 2744 tests, 2743 pass, 1 fail (the known local `check-pnpm-version`), 0 skipped, 0 todo.
    Every naming-job and okf-job gate passes selftest + scan; `check-resource-naming` passes; `check-version-pins` 47
    pins, 0 unmanaged.
- [x] T078 [P] Update `docs/runbooks/ci-diagnostics.md` and `docs/runbooks/e2e-testing.md` for the app-ci posting
  steps and the Playwright JSON report; refresh their wiki pages (`wiki-refresh.mjs --stale`, `--diff`, `--record`).
  - **Done when**: `--stale` prints nothing; okf and governance gates pass.
  - **Done**: `ci-diagnostics.md` (the seven in-scope jobs, a source-by-target table, `not run` / `unknown`),
    `e2e-testing.md` (`E2E_JSON_REPORT`); wiki pages `runbooks/ci-diagnostics`, `runbooks/e2e-testing` edited and
    `gotchas/playwright-testid-mapping` fingerprint-only (the reporter change does not touch testID); `--stale` prints
    nothing; okf and governance pass.
- [x] T079 **Close-out re-search** (REQUIRED; constitution "Documentation"): re-run every T005 search for the old
  identifiers on the combined diff of both PRs, and record the result here.
  - **Done when**: no stale hit remains outside history.
  - **Result**: the T005 terms plus "ten of them", "Ten labels", "last-but-one step", "today guardrails", "6165",
    "reporter: 'dot'" and "mcm-test-reports" over `*.md` outside specs/proposals/decisions: no stale hit ("6165" only
    inside an unrelated hash).
- [ ] T080 **Open the PR** (PR B): commit, push `HEAD:108-proposal-intake-outcomes`, then open it titled
  `feat(ci): suite outcomes from app-ci's own runs [Full Feature]`. `forge-pr.mjs` refuses it while any earlier task is
  unchecked (this task and the `(after merge)` ones are exempt, FR-016b), so every other task must be `[x]` first.
  **Ask the user before merging.**
  - **Done when**: PR B is open with full app-ci (incl. app-e2e) green, or each red check diagnosed and reported.
- [ ] T081 (after merge) After PR B merges, hand over to the user for the BELAY runbook's "Confirm the hand-off" steps in Claude
  Desktop (quickstart.md §4–§6), and remove both worktrees after checking the main checkout's `node_modules` links.
  - **Done when**: the user has the steps; no worktree link points into a removed path.

---

## Dependencies & Execution Order

- **Phase 1 → Phase 2** → every story phase.
- **US1 (Phase 3)** needs T007 (trailer), T009 (marker), T013 (feature-dir, used by the skill).
- **US2 (Phase 4)** needs US1's verb, skill and gate registry.
- **US3 (Phase 5)** needs T011 (locator); T038 before T039.
- **US4 (Phase 6)** needs T038 for `record-tests`.
- **US5 (Phase 7)** extends T038; can run after Phase 5.
- **US6 (Phase 8)** is independent after Phase 1; its gate part needs T026.
- **Phase 9** after all skills and scripts exist.
- **Phase 10** after Phases 3–9; T069 opens PR A; T070 only after the user approves the merge.
- **Phases 11–12** start from `main` after PR A merges.

## Parallel Opportunities

- T002, T003 (fixtures); T006, T008, T010, T012 (foundational tests, different files).
- In US1: T014–T020 are all different files or `describe` blocks.
- In US3: T031–T037 are different files.
- T049, T051, T052 (different files).
- Docs: T059–T065 are different files.

## Implementation Strategy

1. **MVP = US1 + US2** (Phases 1–4): a proposal can be filed, picked up, specified and planned, with or without the
   tool.
2. Then US3 (close and guardrails outcomes), US4 (template), US5 (counter), US6 (numbering), Phase 9 (independence),
   and PR A.
3. PR B adds app-ci's outcomes only.
4. Stop at each checkpoint and run that story's tests; each RED must fail for the stated reason before its GREEN.

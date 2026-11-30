---

description: "Task list for feature 109: a proposal's spec names the proposal, not a copy of it"
---

# Tasks: A proposal's spec names the proposal, not a copy of it

**Input**: Design documents from `specs/109-proposal-input-line/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/input-line.md, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Test tasks carry **Verify RED**; their implementation tasks carry **Verify GREEN** (`docs/templates/feature-test-tasks-template.md`). Documentation tasks use "Done when". The model behaviour (FR-001 to FR-003) is a recorded manual model-decision check, not a gating test (FR-011).

**Organization**: by user story. Run node:test flags BEFORE the file path (`node --test --test-name-pattern "…" <file>`), or the pattern is ignored.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 **Doc-impact sweep** (constitution "Documentation"). Changed meaning: what a proposal pick-up puts on the spec's
  **Input** line (first line only, not the body). No path, script, flag or label is renamed. Searched 2026-11-30 at
  `70b2bdf9` with
  `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'` for the terms
  `proposal's body`, `Input line`, `Input**`, `pick-up line`, `speckit-specify Proposal`. Hits:
  - `.claude/skills/forgejo-issues/SKILL.md:78`: the ready line text. No change: the input is unchanged (FR-009).
  - `.claude/skills/forgejo-issues/SKILL.md:80`: "run that line with the proposal's body, so the spec's **Input** line
    names `Proposal #<n>`" → T011.
  - `docs/runbooks/backlog.md:130`: the ready line text. No change (FR-009).
  - `docs/runbooks/backlog.md:135-136`: "From the ready line … with the proposal's body. The spec's **Input** line then
    names the proposal" → T010.
  - `docs/runbooks/backlog.md:142,167`, `.claude/skills/speckit-mcm-spec-stage/SKILL.md:24,38`: the readers' rules
    (two proposals; Input line only). No change: still true (research R4).
  - `.specify/templates/overrides/tasks-template.md:55,86,209`: the count tasks are keyed on `Proposal #<n>` on the
    Input line. No change: still true.
  - `.specify/templates/*.md` `**Input**:` template lines. No change: the templates are untouched.
  - `docs/runbooks/spec-kit.md:39,47` (rows 1 and 7). No change to those rows; row 2d is added by T008.
  - `openwiki/process/spec-driven-development.md:33` (canonical): "picked up by starting `/speckit-specify` with
    `Proposal #<n>: <title>` and its body, so the spec's **Input** line names it" → T012.
  - `openwiki/process/spec-driven-development.md:49`, `openwiki/runbooks/spec-kit.md:37`: rules keyed on `Proposal #<n>`.
    No change.
  - `openwiki/runbooks/backlog.md:65`: the ready line. It is refreshed with its source by T013, and re-checked there.

No Phase 2: nothing blocks the stories beyond Phase 1.

---

## Phase 3: User Story 1 - A spec picked up from a proposal names it without copying it (Priority: P1) 🎯 MVP

**Goal**: both specify entry points carry the rule in [contracts/input-line.md](contracts/input-line.md).

**Independent Test**: the rule is present in both files (T002); one manual pick-up gives the contract's Input line with no body text (T005).

### Tests for User Story 1

- [x] T002 [US1] Add test `proposal pick-up: both specify entry points carry the rule under its heading` to
  `scripts/__tests__/check-speckit-overrides.test.mjs`. It reads the real `.claude/skills/speckit-specify/SKILL.md` and
  `.github/agents/speckit.specify.agent.md`, and asserts that each contains
  `**Proposal pick-up: the Input line names the proposal only`. The heading must sit inside `## Outline`, before
  `Given that feature description, do this:`. The paragraph text must say `first line alone`, `never goes into the spec
  file`, and `Any other description fills the Input line as written`. These three phrases are copied from
  [contracts/input-line.md](contracts/input-line.md): a wording change updates the contract, both files and this test
  together. Put a `// FR-001–FR-004` comment on the test.
  - **Scenarios covered**: US1-AC1, US1-AC2, US1-AC3 (the rule's presence and wording; the behaviour is T005)
  - **Verify RED**: `node --test --test-name-pattern "proposal pick-up" scripts/__tests__/check-speckit-overrides.test.mjs` → expected: 1 failing — heading not found in `.claude/skills/speckit-specify/SKILL.md`

### Implementation for User Story 1

- [x] T003 [P] [US1] Insert the paragraph from [contracts/input-line.md](contracts/input-line.md) into
  `.claude/skills/speckit-specify/SKILL.md`. It goes after the Outline's first paragraph and before "Given that feature
  description, do this:".
- [x] T004 [P] [US1] Insert the same paragraph at the same place in `.github/agents/speckit.specify.agent.md`.
  - **Verify GREEN** (T002, after T003 and T004): `node --test --test-name-pattern "proposal pick-up" scripts/__tests__/check-speckit-overrides.test.mjs` → expected: 0 failures. Expected and correct at this point: `node scripts/check-speckit-overrides.mjs` fails `unregistered-edit` for both files. That failure is US2's RED (T006).
- [x] T005 [US1] **Manual model-decision check** ([quickstart.md](quickstart.md) §3). In a scratch branch, run
  `/speckit-specify` in Claude Code with `Proposal #<closed or unused n>: Quickstart probe title`, a blank line, and a
  body containing `zebra-lantern`.
  - Record here: the exact Input line, `grep -c zebra-lantern` = 0, and the stage hook's line (no forge write).
  - Copilot: record "not run here", with the reason.
  - Delete the scratch branch and folder.
  - **Done when**: the Input line equals the contract's, character for character, and the body sentence is absent. If
    either fails, record it and stop: it is a wording problem, not a test to loosen.
  - **Result (2026-11-30, at `73443ef2`)**: PASS. **Deviation, method**: a `/speckit-specify` invoked from this session
    loads the skill from `/workspaces/mcm`, which does not yet have the paragraph. So a fresh agent with no context was
    told to read the worktree's `.claude/skills/speckit-specify/SKILL.md` and follow its Outline. It skipped hooks and
    branches, wrote only to the session scratchpad, and was given `Proposal #99999: Quickstart probe title`, a blank
    line, and a body containing `zebra-lantern`. Results:
    - Input line: `**Input**: User description: "Proposal #99999: Quickstart probe title"` (exact).
    - `grep -c zebra-lantern` = 0, and a second body sentence ("comfortable at night") = 0.
    - Stage hook, at the reader level (no forge call): `findProposalNumbers` → `[99999]`.
    - Nothing was written in the worktree. The scratch folder is deleted at close-out.
    - Copilot: not run here, because Copilot can't be driven from the dev container. Its paragraph is guarded by the
      gate (spec Assumptions).

**Checkpoint**: the rule is in place and observed once.

---

## Phase 4: User Story 2 - A Spec Kit upgrade cannot silently drop the rule (Priority: P2)

**Goal**: the existing gate guards both paragraphs.

**Independent Test**: removing the paragraph or its registration fails the gate, naming the file (SC-003).

### Tests for User Story 2

- [x] T006 [US2] Add test `proposal pick-up: LOCAL_EDITS registers both specify entry points by the heading` to
  `scripts/__tests__/check-speckit-overrides.test.mjs`. It asserts that `LOCAL_EDITS` maps both files (data-model.md
  *Registered local edit*.`file`) to the marker `**Proposal pick-up: the Input line names the proposal only` (data-model.md
  *Registered local edit*.`marker`). It also asserts that a fixture with the Claude skill's marker removed fails
  `local-edit-reverted` naming that file. Put a `// FR-005, FR-006, SC-003` comment on the test.
  - **Scenarios covered**: US2-AC1, US2-AC2, US2-AC3
  - **Verify RED**: `node --test --test-name-pattern "proposal pick-up|real tree: every managed-file edit" scripts/__tests__/check-speckit-overrides.test.mjs` → expected: 2 failing. The new test fails because there is no registry entry. The real-tree test fails with `unregistered-edit` for both files.

### Implementation for User Story 2

- [x] T007 [US2] Add two entries to `LOCAL_EDITS` in `scripts/check-speckit-overrides.mjs`, with `file` and `marker` as
  data-model.md *Registered local edit* and a one-sentence `why`.
- [x] T008 [US2] Add inventory row **2d** to `docs/runbooks/spec-kit.md`, after row 2c. Use the row 2a/2b form: what it
  does, both files (Outline), "Registered local edit to a Spec Kit-owned file", the Copilot-not-installed note as in 2b,
  and the codes `local-edit-reverted`, `unregistered-edit` and `registry-stale`.
  - **Verify GREEN** (T006, after T007 and T008): `node --test --test-name-pattern "proposal pick-up|real tree: every managed-file edit" scripts/__tests__/check-speckit-overrides.test.mjs` → expected: 0 failures. Then `node scripts/check-speckit-overrides.mjs` prints `✓ speckit-overrides gate passed` with `5 registered local edit(s)`, and `--selftest` exits 0.
- [x] T009 [US2] Mutation check (SC-003, run once, record here). Delete the paragraph from
  `.github/agents/speckit.specify.agent.md`, run `node scripts/check-speckit-overrides.mjs`, and confirm it fails
  `local-edit-reverted` naming that file. Restore it with `git checkout -- <file>`, re-run, and confirm it passes.
  - **Done when**: both outcomes are recorded.
  - **Result (2026-11-30)**:
    - Paragraph removed: `✗ local-edit-reverted: .github/agents/speckit.specify.agent.md`, exit 1.
    - Restored from a copy taken before the edit (byte-identical, `git diff` empty): exit 0.
    - T006 RED was 3 tests, 1 pass, 2 fail, as expected. GREEN was 3 of 3 pass, the gate reported
      `5 registered local edit(s) in place`, and `--selftest` exited 0.

**Checkpoint**: an upgrade that drops either paragraph is a red check.

---

## Phase 5: User Story 3 - The pick-up instructions describe what now happens (Priority: P3)

**Goal**: every current-procedure document says the body is passed but only the first line becomes the Input line.

**Independent Test**: T001's hits are resolved, and `wiki-refresh.mjs --stale` prints nothing.

- [x] T010 [P] [US3] `docs/runbooks/backlog.md` lines 135-136 ("From the ready line"): say that the body is passed to
  `/speckit-specify` and used to write the spec, but the spec's **Input** line keeps only `Proposal #<n>: <title>`, and the body
  stays on the proposal.
  - **Done when**: the paragraph states both halves, and line 130's ready-line text is unchanged.
- [x] T011 [P] [US3] `.claude/skills/forgejo-issues/SKILL.md` line 80 ("Pick-up 1"): the same statement, in one sentence.
  - **Done when**: line 78 is unchanged, and line 80 says the Input line keeps only the first line.
- [x] T012 [P] [US3] `openwiki/process/spec-driven-development.md` line 33 (canonical, outside the fingerprinted
  "Gotchas" passage): "…so the spec's **Input** line names it" → "…and only that first line becomes the spec's
  **Input** line; the body stays on the proposal".
  - **Done when**: `node scripts/check-openwiki-governance.mjs` passes (no fingerprint change).
- [x] T013 [US3] Refresh the derived pages (after T008 and T010). Run `node scripts/wiki-refresh.mjs --stale`. Then, per
  listed page (`openwiki/runbooks/spec-kit.md`, `openwiki/runbooks/backlog.md`): run `--diff`, edit only what the diff
  invalidates (row 2d; the pick-up sentence), and run `--record`.
  - **Done when**: `--stale` prints nothing, and `node scripts/check-openwiki-okf.mjs` passes.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [x] T014 **Close-out re-search**: re-run T001's five searches and confirm that every hit routed to T010–T013 now
  reads correctly, and every "no change" hit is still true. Record the result here.
  - **Result (2026-11-30)**: re-ran the searches. The remaining hits are of three kinds:
    - the new rule itself (the specify skill:63, the Copilot agent:59, spec-kit.md row 2d);
    - the corrected pick-up text (backlog.md:135, forgejo-issues:80, the wiki backlog page:66, the SDD page:33);
    - unchanged statements that are still true (the ready line at backlog.md:130 and forgejo-issues:78, the
      readers' "two proposals" and "Input line only" rules, the tasks-template `proposal-only` comments).
    There is nothing left to fix.
- [x] T015 Regression and touched tiers (record the counts here):
  - `node --test scripts/__tests__/proposal-marker.test.mjs scripts/__tests__/backlog.test.mjs scripts/__tests__/feature-merged.test.mjs` (no test edited, 0 failures; SC-005; SC-004 at reader level, via `proposal-marker.test.mjs` "one Proposal # on the Input line")
  - `node --test scripts/__tests__/*.test.mjs` (note the known local `check-pnpm-version` failure, as on `main`)
  - the naming-job and okf-job gates: `node scripts/check-speckit-overrides.mjs --selftest`, `node scripts/check-openwiki-okf.mjs`, `node scripts/check-openwiki-governance.mjs`
  - **Result (2026-11-30)**:
    - Readers: **128 tests, 128 pass, 0 skipped**, and none of the three files is changed against `main`.
    - Full suite: **2746 tests, 2744 pass, 2 fail, 0 skipped**. Both failures are known and outside this diff:
      - `check-pnpm-version` "GREEN on the real tree": container pnpm 12.21.0 vs the 12.22.0 pin, as on `main`;
      - `cc-usage-findings.test.mjs:30`: "store unreachable" under full-suite load. It passes 6/6 run alone.
    - Every `node scripts/check-*.mjs` command guardrails runs (22, with their `--selftest`s): 0 failures.
    - `wiki-refresh.mjs --stale` prints nothing.
- [x] T016 **Open the PR** from a real branch: run `git push origin HEAD:109-proposal-input-line`, then
  `node scripts/forge-pr.mjs open`. This spec is not from a proposal, so the title takes no `[Partial Feature]` /
  `[Full Feature]` suffix. Tick this task in the branch's LAST commit, and quote the branch, the PR number and that
  commit's sha. CI evidence goes in the PR's closing comment, never here.
  - **Done** 2026-11-30: ticked in the branch's last commit on `109-proposal-input-line`. That commit's sha, and the PR
    number `forge-pr.mjs open` prints, are quoted in the PR description and its closing comment: a file cannot hold
    the sha of the commit that contains it.
- [ ] T017 (after merge) Tell BELAY that MCM now matches pdlc 0.2.8 on the VS Code route, naming the merge sha, in the
  place the user chooses. Posting outside this repository needs the user's go-ahead.

---

## Dependencies & Execution Order

- T001 is done.
- US1: T002 (RED) → T003 ∥ T004 → GREEN → T005.
- US2 needs US1's paragraphs: T006 (RED) → T007 → T008 → GREEN → T009.
- US3 needs only T001. T010 ∥ T011 ∥ T012 can start any time. T013 waits for T008 and T010.
- Polish waits for all stories. T016 comes last.

## Parallel Example

```text
T003  .claude/skills/speckit-specify/SKILL.md
T004  .github/agents/speckit.specify.agent.md
T010  docs/runbooks/backlog.md
T011  .claude/skills/forgejo-issues/SKILL.md
T012  openwiki/process/spec-driven-development.md
```

## Implementation Strategy

One PR. The feature is small, and a failure in any part would be unambiguous (PR-batching rule). MVP = US1 + US2 together: the paragraph without its registration fails the gate, so US1 alone cannot merge.

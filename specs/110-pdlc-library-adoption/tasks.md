---

description: "Task list for feature 110: in step with pdlc 0.2.10's shared files, keeping MCM's own rules"
---

# Tasks: In step with pdlc 0.2.10's shared files, keeping MCM's own rules

**Input**: Design documents from `specs/110-pdlc-library-adoption/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/adapters.md, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Test tasks carry **Verify RED**, and their implementation tasks carry **Verify GREEN** (`docs/templates/feature-test-tasks-template.md`). Documentation tasks use "Done when".

**Organization**: by user story. Put node:test flags BEFORE the file path (`node --test --test-name-pattern "…" <file>`), or the pattern is ignored. This spec is not from a proposal, so the template's count tasks are left out.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 **Doc-impact sweep** (constitution "Documentation").
  - **Changed meanings**:
    - how a branch finds its spec (`specForBranch`: an exact folder name first, then the number);
    - title-marker case;
    - the posted count wording;
    - where shared files record their provenance;
    - the pick-up paragraph's wording.
  - **Removed identifier**: `featureNumberOf`.
  - **How**: searched 2026-11-30 at `9ddef351` with
    `git grep --untracked -n -F "<term>" -- '*.md' '*.mjs' ':!specs/' ':!docs/proposals/' ':!docs/decisions/' ':!scripts/__tests__/'`.
  - **Terms**: `featureNumberOf`, `leading feature number`, `branch's feature number`, `cdaf325`, `counted by`,
    `test declarations (`, `Full Feature]`, `mcm-partial-merge`, `record-tests`, `specFolderAt`, `Copied from BELAY`.

  Hits:
  - `scripts/feature-dir.mjs:13,26,57,75`, `scripts/forge-pr.mjs:31,182,188`, `scripts/lib/feature-locator.mjs:15,22,103,105`, `scripts/feature-merged.mjs:8`: code and comments → T017–T019.
  - `scripts/backlog.mjs:69,958,1022,1064-1065`: comments and the count body → T011.
  - `scripts/lib/{stage-trailer,proposal-marker,collect-test-results}.mjs:1`: provenance headers → T004.
  - `docs/runbooks/backlog.md:148-160` (close on merge: lookup and suffix; counts "by kind") → T024. Line 141 ("from the branch's feature number") is still true for MCM's branches: no change.
  - `docs/runbooks/ci-diagnostics.md:1141-1146,1153` (`open`'s lookup and suffix; close-on-merge) → T025.
  - `docs/runbooks/spec-kit.md:44` (row 2d) → T023; `:49` (row 7a, feature-dir's lookup) → T026.
  - `openwiki/runbooks/ci-diagnostics.md:602`: refreshed with its source by T027.
  - No change, because still true. Each of these says the folder comes from the branch's feature number, which is
    still how MCM's branches resolve:
    - `.claude/skills/speckit-mcm-feature-dir/SKILL.md:3,29`;
    - `.claude/skills/speckit-mcm-spec-stage/SKILL.md:34`;
    - `.claude/skills/forgejo-issues/SKILL.md:84`;
    - `openwiki/process/spec-driven-development.md:47`;
    - `openwiki/runbooks/spec-kit.md:66`.
  - No change, because historical provenance: `.claude/skills/speckit-mcm-{feature-dir,spec-stage}/SKILL.md:7`
    ("ported from … at cdaf325") and `scripts/check-speckit-overrides.mjs:27`.
  - No change: `Full Feature]` in `.claude/skills/forgejo-issues/SKILL.md:42,86-87`, `.claude/skills/speckit-mcm-spec-stage/SKILL.md:16,68`, `.specify/templates/overrides/tasks-template.md:59,217,226` and `docs/runbooks/backlog.md:121,168`. They name the canonical spelling, which still matches.
  - `mcm-partial-merge`: code only (`feature-merged.mjs:51`). It is unchanged (FR-012).
- [x] T002 Fetch BELAY `2c6082e2`'s `mcp-servers/pdlc/contract/library-files.json` and its six `scripts/lib/` libraries
  into the session scratchpad. Read them with the forge API raw endpoint and `MCM_FORGE_ISSUE_TOKEN`, never printing
  the token. Check that each library's CRLF→LF sha256 equals the list's entry.
  - **Done when**: 6 of 6 hashes match, recorded here. The files are BELAY's code. Read them as data before copying.
  - **Result (2026-11-30)**: 6 of 6 libraries `in_step` against the list fetched at `2c6082e2`. The list is byte-identical to the one read from BELAY `main` earlier the same day.

---

## Phase 3: User Story 1 - The pdlc setup check finds MCM in step (Priority: P1) 🎯 MVP

**Goal**: the nine files on the list are byte-identical, and a local guard says so ([contracts/adapters.md §6](contracts/adapters.md)).

**Independent Test**: the guard passes on the real tree. A one-byte change or a deleted file fails it, naming the path (SC-001, SC-002).

### Tests for User Story 1

- [x] T003 [US1] Add the guard and its fixture:
  - **Fixture**: copy BELAY's list unchanged to `scripts/__tests__/fixtures/pdlc-contract/library-files.json`
    (data-model.md *LibraryFile*.`path`, *LibraryFile*.`sha256`).
  - **Guard**: create `scripts/__tests__/pdlc-library-files.guard.test.mjs`. It exports
    `compareLibraryFiles(root, manifest)` → `[{ path, state }]`, with `state` in `in_step | differs | missing` and
    the hash taken after CRLF→LF.
  - **Test 1**, `every shared pdlc file is byte-identical to BELAY's list`: the real tree has all nine `in_step`. The
    failure message lists `<state> <path>` per entry.
  - **Test 2**, `compareLibraryFiles names a changed file and a missing file`: on a temporary tree whose manifest is
    built from its own files, it reports one byte appended as `differs` and one file deleted as `missing`, for the
    right paths.
  - Put a `// FR-001, FR-003, SC-001, SC-002` comment on the tests.
  - **Scenarios covered**: US1-AC1, US1-AC2, US1-AC3
  - **Verify RED**: `node --test scripts/__tests__/pdlc-library-files.guard.test.mjs` → expected: 1 failing (test 1), listing `differs` for stage-trailer.mjs, proposal-marker.mjs and collect-test-results.mjs, and `missing` for spec-for-branch.mjs, proposal-stage.mjs and proposal-test-count.mjs. Test 2 passes.

### Implementation for User Story 1

- [x] T004 [P] [US1] Remove MCM's provenance header (the lines up to and including the first `//` blank-comment line)
  from `scripts/lib/stage-trailer.mjs`, `scripts/lib/proposal-marker.mjs` and `scripts/lib/collect-test-results.mjs`.
  Copy BELAY's bytes from T002 rather than editing by hand.
- [x] T005 [P] [US1] Copy `scripts/lib/spec-for-branch.mjs`, `scripts/lib/proposal-stage.mjs` and
  `scripts/lib/proposal-test-count.mjs` byte for byte from T002.
- [x] T006 [US1] Rewrite `scripts/__tests__/fixtures/pdlc-contract/SOURCE.md` for BELAY `2c6082e2` (pdlc 0.2.10):
  - the table gains `library-files.json` and the six libraries with their paths;
  - add a sentence that `proposal.yaml` and `proposal-labels.json` are unchanged since `cdaf325` (research R1);
  - "Keeping in step" says a shared file is never edited here (provenance lives only in this file), and that
    `pdlc-library-files.guard.test.mjs` names any file that drifts.
  - **Verify GREEN** (T003): `node --test scripts/__tests__/pdlc-library-files.guard.test.mjs` → expected: 0 failures, 2 pass. Then the touched suites: `node --test scripts/__tests__/stage-trailer.test.mjs scripts/__tests__/proposal-marker.test.mjs scripts/__tests__/test-results.test.mjs scripts/__tests__/pdlc-independence.guard.test.mjs scripts/__tests__/proposal-form.guard.test.mjs` → 0 failures.
- [x] T007 [US1] Mutation check (quickstart §1, run once, record here). Append a newline to `scripts/lib/spec-for-branch.mjs`, run the guard, and confirm it fails with `differs scripts/lib/spec-for-branch.mjs`. Restore the file and re-run.
  - **Done when**: both outcomes are recorded.
  - **Result (2026-11-30)**:
    - T003 RED: 1 of 2 failing, listing 3 `differs` and 3 `missing`, as expected.
    - GREEN: 2 of 2 pass. The touched suites give 62 tests, 62 pass.
    - Mutation: with a newline appended, the guard fails `differs scripts/lib/spec-for-branch.mjs`. Restored, it passes.

**Checkpoint**: 9 of 9 in step locally. US2 and US3 need T005's libraries.

---

## Phase 4: User Story 2 - Moving and counting a proposal behave as before, through the shared code (Priority: P2)

**Goal**: `stage` and `record-tests` go through `moveProposalStage` and `postTestCount`, with MCM's completion kept in `scripts/lib/stage-completion.mjs` ([contracts/adapters.md §1–3](contracts/adapters.md), research R2–R4).

**Independent Test**: every existing `backlog-stage.test.mjs` test passes, including both interrupted-move tests. The new unit tests and the missing-label row pass.

### Tests for User Story 2

- [x] T008 [US2] Create `scripts/__tests__/stage-completion.test.mjs`, which drives `moveProposalStageResumable` over an
  in-memory fake port. The port records its writes and can fail a named write once. Cases, as rows of data-model.md
  *StageMove*:
  - `moved`: writes comment, remove, add;
  - `already`: no writes;
  - case A: ours, old label still there → remove, add, no comment, `completed`;
  - case B: ours, no stage label → add only, `completed`;
  - case B with the target label missing from the repository → `ProposalStageRefusal`, no writes;
  - no stage label and not ours → `stage_ambiguous` refusal, no writes;
  - ours, no stage label, but the issue is closed → the library's closed refusal, no writes. This pins that the
    guards run before case B.
  - Put a `// FR-004–FR-007, SC-004` comment on the tests.
  - **Scenarios covered**: US2-AC1 to US2-AC6
  - **Verify RED**: `node --test scripts/__tests__/stage-completion.test.mjs` → expected: fails to load — `Cannot find module '…/scripts/lib/stage-completion.mjs'`.
- [x] T009 [US2] Add to `scripts/__tests__/backlog-stage.test.mjs`:
  1. **A refusal row**, `a repository missing the target stage label`. `stageForge` gains an optional `labelIds`
     override, and the row's forge omits `status/spec-in-progress`. Expect exit 2, `writes` `[]`, and
     `nothing was written` (FR-006).
  2. **A record-tests test**, `not from a proposal needs no write token`: no `MCM_FORGE_ISSUE_TOKEN`, so exit 0,
     counts printed and nothing posted. This pins research R3. It passes today, and must still pass after T011.
  3. **A named FR-013 change** to the existing test `baseline: prints the count at HEAD…`: the posted-body
     assertion becomes ``/^Test baseline at <sha7> on branch `108-x`: 3 test declarations\.$/``, which is BELAY's
     wording (research R4, R9).
  - **Scenarios covered**: US2-AC5, US2-AC7
  - **Verify RED**: `node --test --test-name-pattern "missing the target stage label|baseline: prints|needs no write token" scripts/__tests__/backlog-stage.test.mjs` → expected: 2 failing. The missing-label row fails because a comment is written first (`writes` holds `POST …/comments`). The baseline test fails because the body has `(` after `declarations`. The no-token test passes.

### Implementation for User Story 2

- [x] T010 [US2] Create `scripts/lib/stage-completion.mjs` per [contracts/adapters.md §2](contracts/adapters.md) and
  research R2. It imports only `./proposal-stage.mjs` and `./stage-trailer.mjs`, memoises `getIssue`/`listComments`,
  and re-exports `ProposalStageRefusal`. Its header comment says why it exists (BELAY #124 item 4) and when to delete
  it.
  - **Verify GREEN** (T008): `node --test scripts/__tests__/stage-completion.test.mjs` → expected: 0 failures.
- [x] T011 [US2] In `scripts/backlog.mjs`:
  - **The port**: add `forgePort(connectFn)` with a lazy connection (contracts §1).
  - **`stage`**: `normalizeSpecDir` → `checkStageRequest` → the `spec.md` check → `moveProposalStageResumable`.
    Map `ProposalStageRefusal` to `BacklogError(message, EXIT.usage)`, and keep the three output lines and `--json`.
  - **`record-tests`**: keep the counting and printing, then call `postTestCount` and print `skipped` / `posted` as
    contracts §3.
  - **Clean-up**: drop the imports that become unused. Re-point the comments at lines 69, 958 and 1022 to "BELAY
    pdlc 0.2.10 libraries (`scripts/lib/proposal-stage.mjs`, …)".
  - **Verify GREEN** (T009, and T008 still green): `node --test scripts/__tests__/backlog-stage.test.mjs scripts/__tests__/stage-completion.test.mjs scripts/__tests__/backlog.test.mjs` → expected: 0 failures. Both existing interrupted-move tests pass unchanged.

- **Result (2026-11-30)**:
  - T008 RED: `ERR_MODULE_NOT_FOUND` for `stage-completion.mjs`.
  - T009 RED: 2 failing (the missing-label row wrote a comment; the baseline body had `(`), and the no-token test passed.
  - GREEN: `stage-completion` 9 of 9. `backlog-stage` + `stage-completion` + `backlog` give 137 tests, 137 pass, 0 skipped. Both existing interrupted-move tests are unchanged.
  - `scripts/backlog.mjs` no longer imports `checkTransition`, `stageFromLabels`, `renderTrailer` or `findProposalNumbers`.

**Checkpoint**: proposal moves and counts run on the shared code. MCM's extra behaviour is in one small file.

---

## Phase 5: User Story 3 - Merges and planning find the right spec, and read title markers the same way BELAY does (Priority: P3)

**Goal**: one lookup rule (`specForBranch`) and case-insensitive markers in close-on-merge, feature-dir and forge-pr. An unmarked title stays partial (research R5, R6).

**Independent Test**: the existing close-on-merge, feature-dir and forge-pr tests pass, apart from the named changes. The new cases pass.

### Tests for User Story 3

- [x] T012 [P] [US3] `scripts/__tests__/feature-locator.test.mjs`:
  - **Named FR-013 changes**:
    - the `titleSuffix` case `'feat: x [full feature]'` now expects `'full'`. Add `'x [partial feature]'` →
      `'partial'` and `'x [FULL FEATURE]  '` → `'full'`;
    - replace the `featureNumberOf` and `specFolderAt` describe blocks with `specFolderAt({ git, sha, branch })`.
  - **`specFolderAt` cases**:
    - `108-x` → `specs/108-x/`;
    - `108-x-outcomes` with folder `108-x` → `specs/108-x/`;
    - `chore/108-x` → `specs/108-x/`;
    - an exact-name folder wins over a second folder with the same number;
    - two `108-*` with no exact match → reason `more than one spec folder for feature 108`;
    - `specs/1080-x` is not feature 108;
    - `chore/1129-x` → reason `no specs/1129-*/spec.md`;
    - `main` → reason `no feature number`;
    - a folder with only `plan.md` is not counted;
    - `ls-tree` failure → reason.
  - **Scenarios covered**: US3-AC1, US3-AC2, US3-AC3
  - **Verify RED**: `node --test scripts/__tests__/feature-locator.test.mjs` → expected: the lower-case and upper-case `titleSuffix` cases fail (got `none`), and the `specFolderAt` cases fail (the `branch` argument is ignored, so there is no folder).
- [x] T013 [P] [US3] `scripts/__tests__/feature-merged.test.mjs`:
  - **Named FR-013 change**: the case `a branch with no feature number` (`chore/1129-security-cadence`) is renamed
    `an item branch whose number has no spec folder`, and now expects `/no specs\/1129-\*\/spec\.md/`. It is still
    one line, exit 0, nothing written.
  - **Add** `a title ending [full feature] in lower case with trailing spaces closes the proposal`. It is the
    existing close test with title `'feat(ci): suite outcomes [full feature]  '`.
  - The unmarked-title test (line ~183) stays unchanged (FR-011).
  - **Named FR-013 change, found at GREEN**: the case `two spec folders with the number` used branch `108-proposal-intake`, which now matches its folder exactly. It now merges from `108-proposal-intake-outcomes`, which has no exact-name folder, and still expects `more than one spec folder`.
  - **Scenarios covered**: US3-AC3, US3-AC4
  - **Verify RED**: `node --test --test-name-pattern "no spec folder|lower case" scripts/__tests__/feature-merged.test.mjs` → expected: 2 failing: the skip line says `no feature number`, and the lower-case title posts "partly merged".
- [x] T014 [P] [US3] `scripts/__tests__/feature-dir.test.mjs`: add `a folder named exactly like the branch wins over another folder with its number`. The branch is `108-a` and the folders are `108-a` and `108-b`. It resolves `specs/108-a`, exits 0, and writes `feature.json`. The existing two-folder refusal uses branch `108-x`, with no exact match, so it stays.
  - **Scenarios covered**: US3-AC1, US3-AC2
  - **Verify RED**: `node --test --test-name-pattern "named exactly like the branch" scripts/__tests__/feature-dir.test.mjs` → expected: 1 failing — exit 2 `more than one folder has that number`.
- [x] T015 [P] [US3] `scripts/__tests__/forge-pr.test.mjs`: add `Full Feature: a lower-case [full feature] title is refused while a task is open, as [Full Feature] is`.
  - **Scenarios covered**: US3-AC5
  - **Verify RED**: `node --test --test-name-pattern "lower-case" scripts/__tests__/forge-pr.test.mjs` → expected: 1 failing — the PR is created (POST made).

### Implementation for User Story 3

- [x] T016 [US3] `scripts/lib/feature-locator.mjs`:
  - **`specFolderAt({ git, sha, branch })`**: list `specs/*/spec.md` at `sha`, pass the folder names to
    `specForBranch`, and map `none` / `ambiguous` to the reasons in research R5. `featureKey` decides "no feature
    number".
  - **`titleSuffix`**: case-insensitive, per contracts §5.
  - **`locateProposal`**: pass `branch`.
  - **Clean-up**: remove `featureNumberOf`, and update the header comment ("MCM differs from BELAY here…") to say
    that the lookup is BELAY's `spec-for-branch.mjs`, and that only the no-marker rule differs.
  - **Verify GREEN** (T012): `node --test scripts/__tests__/feature-locator.test.mjs` → 0 failures.
- [x] T017 [US3] `scripts/feature-merged.mjs`: update header comment line 8 ("→ its head branch's leading feature number →") to name `specForBranch`. No logic change: it reads `locateProposal`.
  - **Verify GREEN** (T013): `node --test scripts/__tests__/feature-merged.test.mjs scripts/__tests__/feature-outcomes.test.mjs scripts/__tests__/feature-merged-workflow.guard.test.mjs` → 0 failures.
- [x] T018 [P] [US3] `scripts/feature-dir.mjs`:
  - **Branch step**: pass the names under `specs/` that hold a `spec.md` to `specForBranch(branch, names)`. A folder
    resolves as today. `ambiguous` refuses with the same message shape. `none` falls through to `feature.json`. The
    "no leading feature number" reason uses `featureKey`.
  - **Comments**: update the ORDER comment (lines 11–17).
  - **Verify GREEN** (T014): `node --test scripts/__tests__/feature-dir.test.mjs` → 0 failures. Then run `node scripts/feature-dir.mjs` and check it prints `feature directory: specs/110-pdlc-library-adoption (from branch 110-pdlc-library-adoption)`.
- [x] T019 [P] [US3] `scripts/forge-pr.mjs` `fullFeatureRefusal`: find the folder with `specForBranch`. An ambiguous result keeps today's refusal text, naming the key. Update the doc comment at line 182. The suffix test already goes through `titleSuffix`.
  - **Verify GREEN** (T015): `node --test scripts/__tests__/forge-pr.test.mjs` → 0 failures.

- **Result (2026-11-30)**:
  - RED: `feature-locator` 16 failing; `feature-merged` 2; `feature-dir` 1; `forge-pr` 1. Each failed for the reason stated.
  - GREEN:
    - `feature-locator` + `feature-merged` + `feature-outcomes` + `feature-merged-workflow.guard`: 87 of 87;
    - `feature-dir`: 11 of 11;
    - `forge-pr`: 28 of 28.
  - The hook prints `feature directory: specs/110-pdlc-library-adoption (from branch 110-pdlc-library-adoption)`.

**Checkpoint**: one lookup rule, markers in any case, and the unmarked rule kept.

---

## Phase 6: User Story 4 - The proposal pick-up rule reads correctly when the skill loads (Priority: P4)

**Goal**: the pick-up paragraph contains no literal placeholder ([contracts/adapters.md §7](contracts/adapters.md), research R8).

**Independent Test**: the new test passes, and the gate reports 5 registered local edits (SC-006).

### Tests for User Story 4

- [x] T020 [US4] Add test `proposal pick-up: the paragraph names no template placeholder` to
  `scripts/__tests__/check-speckit-overrides.test.mjs`. For each file in `SPECIFY_ENTRY_POINTS`, it takes the paragraph
  that starts at `PICKUP_MARKER` and runs to the next blank line, and asserts it does not include `'$ARGUMENTS'`. Put a
  `// FR-015, SC-006` comment on the test.
  - **Scenarios covered**: US4-AC1, US4-AC2
  - **Verify RED**: `node --test --test-name-pattern "names no template placeholder" scripts/__tests__/check-speckit-overrides.test.mjs` → expected: 1 failing — `$ARGUMENTS` found in `.claude/skills/speckit-specify/SKILL.md`.

### Implementation for User Story 4

- [x] T021 [P] [US4] `.claude/skills/speckit-specify/SKILL.md`: in the pick-up paragraph, change "fill the spec template's `$ARGUMENTS` on the **Input** line with that first line alone" to "fill the spec template's **Input** line (the quoted text after `User description:`) with that first line alone". Nothing else in the file changes.
- [x] T022 [P] [US4] `.github/agents/speckit.specify.agent.md`: the same change.
  - **Verify GREEN** (T020, after T021 and T022): `node --test scripts/__tests__/check-speckit-overrides.test.mjs` → 0 failures. `node scripts/check-speckit-overrides.mjs` reports `5 registered local edit(s)`, and `--selftest` exits 0.
- [x] T023 [US4] `docs/runbooks/spec-kit.md` row 2d: add one clause saying that the paragraph names the Input line without the template placeholder, because Claude Code substitutes the placeholder when a skill loads (feature 110).
  - **Done when**: the row says so, and the gate is still green (no `inventory-stale`).

- **Result (2026-11-30)**:
  - T020 RED: 1 failing — `$ARGUMENTS` found in `.claude/skills/speckit-specify/SKILL.md`.
  - GREEN: `check-speckit-overrides.test.mjs` 69 of 69. The gate passes with `5 registered local edit(s)`, and `--selftest` exits 0.

**Checkpoint**: the rule reads the same in the loaded skill as in the file.

---

## Phase 7: Polish & Cross-Cutting Concerns

- [x] T024 [P] `docs/runbooks/backlog.md` lines 148–160:
  - **Close on merge**: the spec is found by BELAY's `spec-for-branch` rule (a folder with the branch's exact name,
    else the one with its feature number), and markers match in any letter case. "With no suffix" stays partial,
    MCM's rule, which differs from BELAY.
  - **Counts on the proposal**: the posted comment gives the total, and at close-out the change since the merge
    base; the counts by kind are printed locally and appear in the closing comment.
  - **Done when**: both paragraphs say so, and line 141 is unchanged.
- [x] T025 [P] `docs/runbooks/ci-diagnostics.md` lines 1141–1146 and 1153: `open` finds the spec with the shared rule, and matches `[Full Feature]` in any case. Close-on-merge reads markers in any case; no marker is partial.
  - **Done when**: both passages say so.
- [x] T026 [P] `docs/runbooks/spec-kit.md` row 7a: `feature-dir.mjs` finds the folder with `specForBranch` (exact name, then number) before `.specify/feature.json`.
  - **Done when**: the row says so, and `node scripts/check-speckit-overrides.mjs` is green.
- [x] T027 Run `node scripts/wiki-refresh.mjs --stale`. For each page listed (expected: `openwiki/runbooks/backlog.md`, `ci-diagnostics.md`, `spec-kit.md`), run `--diff`, edit only what the diff invalidates, then `--record`.
  - **Done when**: `--stale` prints nothing, and `node scripts/check-openwiki-okf.mjs` and `node scripts/check-openwiki-governance.mjs` pass.
- [x] T028 **Close-out re-search**: re-run T001's searches. Confirm:
  - `featureNumberOf` has 0 hits;
  - `scripts/backlog.mjs` no longer calls `checkTransition`, `stageFromLabels`, `renderTrailer` or `findProposalNumbers` itself (SC-005);
  - every hit routed to T004, T011, T016–T019 and T023–T026 now reads correctly;
  - every "no change" hit is still true.
  - Record the result here.
  - **Result (2026-11-30)**:
    - `featureNumberOf`: 0 hits. `scripts/backlog.mjs` calls none of `checkTransition`, `stageFromLabels`, `renderTrailer` or `findProposalNumbers` (SC-005).
    - Remaining hits are expected:
      - `cdaf325` appears only as historical "ported from" provenance (two skills' `source:`, `check-speckit-overrides.mjs:27`);
      - `leading feature number` appears only in `feature-dir.mjs:75`'s message for a branch with no number, which is still accurate;
      - `counted by` appears only in the closing comment (`feature-merged.mjs:75`), which keeps the counts by kind.
    - The routed hits read correctly. The "no change" hits are still true.
- [x] T029 Regression and touched tiers (quickstart §5). Record the counts here:
  - `node --test scripts/__tests__/*.test.mjs`: note the known `check-pnpm-version` failure and the
    `cc-usage-findings` failure under load, as on `main`;
  - every `node scripts/check-*.mjs` command guardrails runs, with their `--selftest`s;
  - `pdlc-library-files.guard.test.mjs` 2 of 2;
  - web E2E regression (final validation checklist): record it as not applicable. No app, BFF or service code changes, which is how 109 was handled.
  - **Result (2026-11-30)**:
    - Full suite: **2764 tests, 2762 pass, 2 fail, 0 skipped** on the first run.
      - `check-pnpm-version` "GREEN on the real tree": container pnpm vs the pin, the same on `main`.
      - `semgrep-html-comment-regex.guard` (#1107): this feature's own `stage-completion.test.mjs:38` used a regex literal opening `<!--`. It now uses `endsWith`, and both files pass (11 of 11).
    - Gates: 33 guardrails `check-*` commands (with `--selftest`s; `check-dependency-downgrade` needs a CI base ref and was not run). 32 pass. `check-sast-findings` exits 2 for want of `security/sast/reports/findings.json`, which only CI's scan writes. It fails the same way on `main`.
    - `pdlc-library-files.guard.test.mjs`: 2 of 2.
    - `wiki-refresh.mjs --stale`: nothing. `okf` and `governance` pass.
    - Web E2E: not applicable (no app, BFF or service code), as for 109.
- [x] T030 **Open the PR** from a real branch: run `git push origin HEAD:110-pdlc-library-adoption`, then `node scripts/forge-pr.mjs open`. This spec is not from a proposal, so the title takes no suffix. Tick this task in the branch's LAST commit. The PR description and closing comment carry the sha and the CI evidence.
  - **Done** 2026-11-30: ticked in the branch's last commit on `110-pdlc-library-adoption`. The PR number and that commit's sha are in the PR description and its closing comment, because a file cannot hold the sha of the commit that contains it.
- [ ] T031 (after merge) The operator runs pdlc `check_setup` against MCM from Claude Desktop (pdlc 0.2.10), and checks that `contract_files` lists all nine `in_step` (SC-001; MCM's T081). Then report the result, the warnings, and whether #116 items 1 and 2 show up end to end, on BELAY #124. Posting outside this repository needs the user's go-ahead.

---

## Dependencies & Execution Order

- T001 is done. T002 comes before T003.
- **US1**: T003 (RED) → T004 ∥ T005 → T006 (GREEN) → T007.
- **US2** needs T005: T008 ∥ T009 (RED) → T010 (GREEN T008) → T011 (GREEN T009).
- **US3** needs T005: T012 ∥ T013 ∥ T014 ∥ T015 (RED) → T016 → T017 ∥ T018 ∥ T019 (GREEN).
- **US4** is independent of US1–US3: T020 (RED) → T021 ∥ T022 (GREEN) → T023.
- **Polish** waits for all stories. T024–T026 can run in parallel, then T027 → T028 → T029 → T030.

## Parallel Example

```text
T004  scripts/lib/{stage-trailer,proposal-marker,collect-test-results}.mjs
T005  scripts/lib/{spec-for-branch,proposal-stage,proposal-test-count}.mjs
T012  scripts/__tests__/feature-locator.test.mjs
T013  scripts/__tests__/feature-merged.test.mjs
T014  scripts/__tests__/feature-dir.test.mjs
T015  scripts/__tests__/forge-pr.test.mjs
T021  .claude/skills/speckit-specify/SKILL.md
T022  .github/agents/speckit.specify.agent.md
```

## Implementation Strategy

One PR. The stories share the libraries, and a failure in any of them names its own test file, so it would be unambiguous (PR-batching rule).

MVP is US1, which T081 needs. US2 and US3 complete the adoption (SC-005). US4 is a small fix carried along.

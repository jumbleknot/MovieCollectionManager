---

description: "Task list for feature 111: in step with pdlc 0.2.11, with MCM's stage wrapper retired"
---

# Tasks: In step with pdlc 0.2.11, with MCM's stage wrapper retired

**Input**: Design documents from `specs/111-pdlc-0-2-11/`

**Prerequisites**: plan.md, spec.md, research.md, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Test tasks carry **Verify RED**, and their implementation tasks carry **Verify GREEN**. Documentation tasks use "Done when".

**Organization**: by user story. Put node:test flags BEFORE the file path. This spec is not from a proposal, so the count tasks are left out.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 **Doc-impact sweep** (constitution "Documentation").
  - **Searched**: 2026-12-01, at `88d39112`, with `git grep -n` for `stage-completion`, `moveProposalStageResumable`, `2c6082e2` and `0.2.10`, outside `specs/`.
  - **Hits and routing**: listed in [research.md R5](research.md):
    - `docs/runbooks/backlog.md:157-168` → T012;
    - `openwiki/runbooks/backlog.md` → T014;
    - `SOURCE.md` → T004;
    - `pdlc-library-files.guard.test.mjs` header → T004;
    - `scripts/backlog.mjs` → T007, T009;
    - `docs/runbooks/spec-kit.md:50` → T013;
    - `openwiki/runbooks/spec-kit.md` → T014.
  - **No change**: `scripts/lib/feature-locator.mjs:3` (`spec-for-branch.mjs` is unchanged in 0.2.11).
- [x] T002 Fetch BELAY `c39bcba`'s `library-files.json`, `scripts/lib/proposal-stage.mjs` and `scripts/lib/proposal-test-count.mjs` into the scratchpad. Use the forge API raw endpoint with `MCM_FORGE_ISSUE_TOKEN`, never printing the token. Read them as data.
  - **Done when**: both libraries match the list's hashes (CRLF→LF sha256), and the list differs from MCM's copy in those two entries only. Record it here.
  - **Result (2026-12-01)**: both libraries `in_step` against the list at `c39bcba`. The list differs from MCM's copy in exactly those two hashes.

---

## Phase 3: User Story 1 - The pdlc 0.2.11 setup check finds MCM in step (Priority: P1) 🎯 MVP

**Independent Test**: the list guard passes against the list at `c39bcba`.

- [x] T003 [US1] (FR-001, FR-002) Replace `scripts/__tests__/fixtures/pdlc-contract/library-files.json` with BELAY's list at `c39bcba` (test data first).
  - **Verify RED**: `node --test scripts/__tests__/pdlc-library-files.guard.test.mjs` → expected: 1 failing, listing `differs scripts/lib/proposal-stage.mjs` and `differs scripts/lib/proposal-test-count.mjs`.
- [x] T004 [US1] (FR-001) Make the files and notes match `c39bcba`:
  - copy the two libraries from T002 byte for byte;
  - `SOURCE.md`: move the commit to `c39bcba` (pdlc 0.2.11, BELAY feature 023; only these two changed). The example of MCM's own file becomes the port in `scripts/backlog.mjs`;
  - `pdlc-library-files.guard.test.mjs`: header and the count message say 0.2.11, with no wrapper named.
  - **Verify GREEN**: `node --test scripts/__tests__/pdlc-library-files.guard.test.mjs` → 0 failures.
  - **Expected and correct at this point**: `stage-completion.test.mjs` may now fail. The library returns `resumed` and posts no comment itself, so the wrapper's `completed` mapping no longer applies. That is US2's work.

**Checkpoint**: 9 of 9 in step.

---

## Phase 4: User Story 2 - An interrupted stage move is finished by the shared library alone (Priority: P2)

**Independent Test**: `backlog-stage.test.mjs` passes unchanged, and `scripts/lib/stage-completion.mjs` is gone.

- [x] T005 [US2] Run its RED before T004 copies the new library. Create `scripts/__tests__/proposal-stage.test.mjs` from `stage-completion.test.mjs`. It uses the same in-memory port and the same nine cases, now calling `moveProposalStage` from `../lib/proposal-stage.mjs`.
  - **Named FR-008 change**: case A and case B expect `{ status: 'resumed', from: 'ready' | null }` instead of `completed`.
  - **Add** the spec-folder case (US2-AC4): our stage and branch but another spec folder in the trailer. With the old label still present, a comment is posted (a fresh move). With no stage label, the move is refused with `stage_ambiguous`.
  - **Delete** `scripts/__tests__/stage-completion.test.mjs`. Put a `// FR-003, FR-005` comment on the file.
  - **Scenarios covered**: US2-AC1 to US2-AC4
  - **Verify RED** (against the old library: `git stash` T004's library copy, or run before T004): `node --test scripts/__tests__/proposal-stage.test.mjs` → expected: case A fails (a comment is posted, status `moved`), and case B fails (refused, `stage_ambiguous`). Record the run.
  - **Verify GREEN** (with T004's library): `node --test scripts/__tests__/proposal-stage.test.mjs` → 0 failures.
- [x] T006 [US2] Delete `scripts/lib/stage-completion.mjs`.
  - **Verify RED**: `node --test scripts/__tests__/backlog-stage.test.mjs` → expected: fails to load, because `backlog.mjs` still imports the deleted file.
- [x] T007 [US2] (FR-003, FR-004) `scripts/backlog.mjs` `stage`:
  - import `moveProposalStage` and `ProposalStageRefusal` from `./lib/proposal-stage.mjs`;
  - call it with `forgePort(...)`;
  - map `resumed` to the existing `move to <stage> completed (the stage comment was already posted)` text and `--json` status;
  - update the doc comment (pdlc 0.2.11; no wrapper).
  - **Verify GREEN**: `node --test scripts/__tests__/backlog-stage.test.mjs scripts/__tests__/backlog.test.mjs scripts/__tests__/proposal-stage.test.mjs` → 0 failures. Both interrupted-move tests are unchanged.
  - **Result (2026-12-01)**:
    - T003 RED: 2 `differs` (the two libraries).
    - T005 RED on the old library: 3 failing — case A, case B, and case B's missing-label variant, which was refused `stage_ambiguous`.
    - T004/T005 GREEN: guard + `proposal-stage` 12 of 12.
    - T006 RED: `ERR_MODULE_NOT_FOUND`.
    - T007 GREEN: `backlog-stage` + `backlog` + `proposal-stage` 138 of 138, with `backlog-stage.test.mjs` unchanged.

---

## Phase 5: User Story 3 - The posted test counts show the count for each test kind again (Priority: P3)

- [x] T008 [US3] **Named FR-008 change** in `scripts/__tests__/backlog-stage.test.mjs`, test "baseline: prints the count at HEAD…":
  - The posted body must equal BELAY's sentence, a blank line, then `` Tests by kind: <kinds>; counted by `scripts/count-repo-metrics.mjs`. ``, where `<kinds>` is the text inside the parentheses of the printed first line.
  - In the close-out test, assert that the body ends with the same kind of paragraph.
  - **Scenarios covered**: US3-AC1, US3-AC2 (AC3 is the existing no-token test)
  - **Verify RED**: `node --test --test-name-pattern "baseline: prints|close-out: also" scripts/__tests__/backlog-stage.test.mjs` → expected: 2 failing — no detail paragraph.
- [x] T009 [US3] (FR-006) `scripts/backlog.mjs` `record-tests`: pass ``detail: `Tests by kind: ${byKind(at)}; counted by \`scripts/count-repo-metrics.mjs\`.` `` to `postTestCount`, and update the doc comment.
  - **Verify GREEN**: `node --test scripts/__tests__/backlog-stage.test.mjs` → 0 failures.
  - **Result (2026-12-01)**: T008 RED was 2 failing (no detail paragraph). GREEN: `backlog-stage` 35 of 35.

---

## Phase 6: User Story 4 - The setup check knows MCM's branch numbering is patched (Priority: P4)

- [x] T010 [US4] Add test `the git extension config declares MCM's numbering patch to pdlc` to `scripts/__tests__/pdlc-library-files.guard.test.mjs`. It reads `.specify/extensions/git/git-config.yml` and asserts a line `pdlc_numbering_patched: true`. It also asserts that both `create-new-feature-branch` scripts still carry `MCM local edit (feature 108)`, because the declaration is only true while the patch is. Put a `// FR-007` comment on the test.
  - **Verify RED**: `node --test --test-name-pattern "numbering patch" scripts/__tests__/pdlc-library-files.guard.test.mjs` → expected: 1 failing — key not found.
- [x] T011 [US4] Add `pdlc_numbering_patched: true` to `.specify/extensions/git/git-config.yml`, with a comment naming feature 108's edit and runbook row 8.
  - **Verify GREEN**: the T010 command → 0 failures. Then `node scripts/check-speckit-overrides.mjs` passes.
  - **Result (2026-12-01)**: T010 RED was 1 failing (`git-config.yml lacks pdlc_numbering_patched: true`). GREEN: guard 3 of 3. The Spec Kit gate passes.

---

## Phase 7: Polish & Cross-Cutting Concerns

- [x] T012 [P] (FR-009) `docs/runbooks/backlog.md`:
  - **"Counts on the proposal"**: the posted comment ends with the counts by kind.
  - **"Shared code"**: the library itself finishes an interrupted move, and MCM adds nothing to it.
  - **Done when**: `stage-completion` has no hit in `docs/`.
- [x] T013 [P] (FR-009) `docs/runbooks/spec-kit.md` row 8: add one sentence. `pdlc_numbering_patched: true` in `.specify/extensions/git/git-config.yml` declares the patch to pdlc 0.2.11's `check_setup`. A reinstall re-copies that file, and `pdlc-library-files.guard.test.mjs` fails if the key is lost.
  - **Done when**: the gate is still green.
- [x] T014 (FR-009) `node scripts/wiki-refresh.mjs --stale`, then `--diff`, edit and `--record` each listed page (expected: `openwiki/runbooks/backlog.md`, `openwiki/runbooks/spec-kit.md`).
  - **Done when**: `--stale` prints nothing, and `okf` and `governance` pass.
- [x] T015 **Close-out re-search**: re-run T001's searches, and record the result here.
  - **Done when**: `stage-completion` and `moveProposalStageResumable` have 0 hits outside `specs/`, and `2c6082e2` appears only in `SOURCE.md`'s history line, if at all.
  - **Result (2026-12-01)**: `stage-completion` and `moveProposalStageResumable` have 0 hits outside `specs/`. `2c6082e2` appears only on `SOURCE.md:5`, the history line.
- [x] T016 Regression, recorded here:
  - `node --test scripts/__tests__/*.test.mjs`;
  - the guardrails `check-*` commands with their `--selftest`s;
  - web E2E: not applicable (no app code).
  - **Result (2026-12-01)**:
    - Full suite: **2766 tests, 2764 pass, 2 fail, 0 skipped**. Both failures are known and the same on `main`:
      - `check-pnpm-version`: container pnpm vs the pin;
      - `cc-usage-findings:30`: store unreachable under load. It passes 6 of 6 run alone.
    - Gates: 33 run, 32 pass. `check-sast-findings` needs CI's `security/sast/reports/findings.json`, as on `main`.
    - Wiki: `--stale` is empty, and `okf` and `governance` pass.
    - Web E2E: not applicable.
- [x] T017 **Open the PR** from a real branch (`git push origin HEAD:111-pdlc-0-2-11`, then `node scripts/forge-pr.mjs open`). No title suffix, because this spec is not from a proposal. Tick this task in the branch's last commit.
  - **Done** 2026-12-01: ticked in the branch's last commit. The PR number and sha are in the PR description and closing comment.
- [ ] T018 (after merge) The operator installs pdlc 0.2.11 from release `pdlc-v0.2.11` and runs `check_setup` (MCM's T081). Expected: nine `in_step`, and no `numbered_branches_unscoped` warning. Report it on a new BELAY item, with the user's go-ahead.

---

## Dependencies & Execution Order

- T002 → T003 (RED) → T004 (GREEN).
- T005's RED runs before T004's library copy lands, or with it stashed. T005 GREEN → T006 (RED) → T007 (GREEN).
- T008 (RED) → T009 (GREEN), after T007, because both edit `backlog.mjs`.
- T010 (RED) → T011 (GREEN) is independent.
- Polish: T012 and T013 in parallel → T014 → T015 → T016 → T017.

## Implementation Strategy

One PR. It is small, and every failure names its own test file.

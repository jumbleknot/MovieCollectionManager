# Feature Specification: In step with pdlc 0.2.11, with MCM's stage wrapper retired

**Feature Branch**: `111-pdlc-0-2-11`

**Created**: 2026-12-01

**Status**: Draft

**Input**: User description: "Bring MCM in step with BELAY pdlc 0.2.11 (BELAY feature 023, main c39bcba): copy the two changed shared libraries, retire MCM's stage-completion wrapper now that the library finishes an interrupted move, put the per-kind test counts back in the posted count comments through the library's new detail line, and declare MCM's branch-numbering patch to pdlc's setup check."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The pdlc 0.2.11 setup check finds MCM in step (Priority: P1)

An operator runs pdlc 0.2.11's setup check against MCM from Claude Desktop. It compares the nine shared files with BELAY's published list at `c39bcba`. All nine are in step. Today two are out of step: the stage library and the test-count library, which BELAY changed in its feature 023. The local check reports the same result without Claude Desktop.

**Why this priority**: The hand-off confirmation (MCM's T081) needs pdlc 0.2.11, and on 0.2.11 MCM's two copies are reported out of step.

**Independent Test**: Run the local check against the list copied from BELAY `c39bcba`: all nine are in step.

**Acceptance Scenarios**:

1. **Given** MCM after this feature, **When** the nine files are compared with BELAY's list at `c39bcba`, **Then** all nine match.
2. **Given** either library edited locally, **When** the local check runs, **Then** it fails and names the file.

---

### User Story 2 - An interrupted stage move is finished by the shared library alone (Priority: P2)

When a stage move stopped after its comment was posted, running the same move again finishes it. There are two cases: the old label is still on the issue, or no stage label is left. The re-run makes only the missing label changes and never posts a second comment. Feature 110's MCM wrapper did this. BELAY's library now does it itself, so the wrapper is removed and the stage command calls the library directly. The command's output and exit codes do not change.

**Why this priority**: The wrapper was written to be deleted once BELAY fixed the library. Keeping it would duplicate BELAY's logic, and could disagree with it.

**Independent Test**: The existing stage tests pass unchanged, including both interrupted-move tests. The wrapper file no longer exists.

**Acceptance Scenarios**:

1. **Given** a move interrupted after its comment, with the old label still on the issue, **When** it is run again, **Then** the labels are swapped, no second comment is posted, and the output says the move was completed.
2. **Given** a move interrupted after the old label was removed, **When** it is run again, **Then** the new label is added and no second comment is posted.
3. **Given** a repository missing the target stage label, **When** the move runs, **Then** it is refused and nothing is written.
4. **Given** a re-run on the same branch but naming a different spec folder, **When** the latest trailer names the original folder, **Then** the move is not treated as interrupted. It follows the normal rules: a fresh move, or a refusal.

---

### User Story 3 - The posted test counts show the count for each test kind again (Priority: P3)

When record-tests posts a baseline or close-out count on a proposal, the comment has BELAY's wording followed by one more line with the count for each test kind. That line is the same breakdown record-tests already prints locally. Feature 110 had to drop it, because the library had no place for it.

**Why this priority**: The per-kind count shows reviewers which kind of test a feature added. It is wanted, but not required.

**Independent Test**: A record-tests baseline against a stubbed proposal posts a comment whose first paragraph is BELAY's wording and whose last paragraph lists the counts by kind.

**Acceptance Scenarios**:

1. **Given** a spec from an open proposal, **When** record-tests runs at baseline, **Then** the posted comment ends with a paragraph giving the count for each test kind.
2. **Given** close-out, **When** it posts, **Then** the same kind of paragraph ends the comment after the delta sentence.
3. **Given** a spec not from a proposal, **When** record-tests runs, **Then** nothing is posted and no token is needed, as today.

---

### User Story 4 - The setup check knows MCM's branch numbering is patched (Priority: P4)

MCM patched Spec Kit's branch-numbering scripts in feature 108, so that item branches such as `chore/1129-x` do not take feature numbers. pdlc 0.2.11 reads a declaration of that patch from the git extension's config. With the declaration, the setup check stops warning `numbered_branches_unscoped`, so the hand-off confirmation can expect an empty warnings list.

**Why this priority**: It only removes a known, explained warning.

**Independent Test**: The git extension config declares the patch, and the Spec Kit gate still passes.

**Acceptance Scenarios**:

1. **Given** MCM's git extension config, **When** it is read, **Then** it carries `pdlc_numbering_patched: true` with a comment naming the patch.
2. **Given** the operator's setup check on 0.2.11 after merge, **When** it reports, **Then** `numbered_branches_unscoped` is not among the warnings.

---

### Edge Cases

- **An interrupted move whose stage was changed by hand since.** The library follows its normal rules, and refuses any move the stage table forbids. This is the same as feature 110.
- **The detail line is empty.** The library then leaves the comment as BELAY's wording alone. MCM always has at least one test kind, so this does not happen in practice.
- **A future BELAY release changes a shared file again.** The local check names it, and the fix is another byte-for-byte copy.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `scripts/lib/proposal-stage.mjs` and `scripts/lib/proposal-test-count.mjs` MUST be identical to BELAY's at `c39bcba`, after line-ending normalisation. MCM's copy of BELAY's published list and its provenance note MUST name `c39bcba` (pdlc 0.2.11).
- **FR-002**: The other seven shared files MUST stay unchanged. They already match the list at `c39bcba`.
- **FR-003**: The stage command MUST call the shared stage library directly. MCM's completion wrapper and its unit tests MUST be removed.
- **FR-004**: The library's `resumed` result MUST be reported with the stage command's existing "completed (the stage comment was already posted)" output. Every other output and exit code is unchanged.
- **FR-005**: The behaviours the removed wrapper tests covered MUST remain covered by tests run against the shared library:
  - moved, already, both interrupted cases, and the missing label;
  - a stage-less issue that is not ours;
  - a closed issue;
  - a refused transition.
- **FR-006**: record-tests MUST pass the counts by kind to the library's detail line. That line MUST be the same breakdown it prints locally.
- **FR-007**: The git extension config MUST declare `pdlc_numbering_patched: true`.
- **FR-008**: Existing tests MUST pass. A test may change only where this spec changes the behaviour it asserts, and each such change MUST be named in the tasks. Expected changes: the posted baseline count wording (detail paragraph), and the moved wrapper tests.
- **FR-009**: The documents that describe the wrapper, the count comment and the provenance, and the wiki pages derived from them, MUST be updated in the same change.

### Key Entities

- **Published list**: BELAY's nine paths and hashes at `c39bcba`. Only the stage library's hash and the test-count library's hash changed since `2c6082e2`.
- **Count comment**: BELAY's sentence, then the detail paragraph with the counts by kind.
- **Numbering-patch declaration**: one key in the git extension config, which pdlc 0.2.11 reads.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 9 of 9 shared files are in step with BELAY `c39bcba`, by the local check and, after merge, by the operator's 0.2.11 setup check. Today it is 7 of 9.
- **SC-002**: MCM-owned code for finishing interrupted moves goes to zero lines: the wrapper file is removed.
- **SC-003**: Every existing stage test passes unchanged, including both interrupted-move tests.
- **SC-004**: A posted count comment carries the count for each test kind, matching the locally printed breakdown.
- **SC-005**: The operator's setup check on 0.2.11 lists no `numbered_branches_unscoped` warning.

## Assumptions

- **Source.** BELAY `main` at `c39bcba` (pdlc 0.2.11, release `pdlc-v0.2.11`). Checked 2026-11-30:
  - its published list differs from `2c6082e2` only in the two libraries' hashes;
  - BELAY's copies of those libraries match the new hashes.
- **Resume rule.** BELAY's library treats a move as interrupted only when the latest trailer names the same stage, branch **and** spec folder. MCM's wrapper did not check the spec folder. The stricter rule is accepted: a re-run naming another folder is a different request.
- **Status name.** The library reports `resumed`. MCM keeps its existing wording for that outcome, so the stage hook's output is unchanged.
- **Detail wording.** The detail paragraph is `Tests by kind: <kind> <n>, …; counted by \`scripts/count-repo-metrics.mjs\`.`
- **Config key.** `.specify/extensions/git/git-config.yml` is configuration that Spec Kit copies on install, not a hash-managed file. The Spec Kit gate does not check its content.
- **After merge.** The operator installs pdlc 0.2.11 and runs the hand-off check (T081). That check and the report to BELAY are outside this feature.
- **No new tooling.** No new dependency, secret, workflow trigger or CI test run is added.

# Feature Specification: In step with pdlc 0.2.10's shared files, keeping MCM's own rules

**Feature Branch**: `110-pdlc-library-adoption`

**Created**: 2026-11-30

**Status**: Draft

**Input**: User description: "Bring MCM in step with BELAY pdlc 0.2.10's contract files and adopt its shared libraries (BELAY features 020–022, BELAY main 2c6082e2), keeping MCM's own rules where they differ: an unmarked merge title stays partial, and stage keeps finishing an interrupted move."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The pdlc setup check finds MCM in step (Priority: P1)

An operator runs pdlc's setup check against MCM from Claude Desktop. It compares the nine files that MCM shares with BELAY against BELAY's published list. Every one is reported in step, so the hand-off confirmation has nothing to explain. Today three are out of step and three are missing. When BELAY later changes one of the files, the operator sees it as out of step and copies it across in one MCM change. A local check reports the same result without Claude Desktop.

**Why this priority**: This is what the hand-off confirmation (MCM's T081) now requires, and it is the only way MCM can tell it has fallen behind BELAY.

**Independent Test**: Run the local check of the nine files against the list BELAY publishes: all nine are in step. Change one byte in any of them, and the check fails and names the file.

**Acceptance Scenarios**:

1. **Given** MCM after this feature, **When** the nine files are compared with BELAY's list, **Then** all nine match.
2. **Given** a shared file edited locally, even by one comment line, **When** the local check runs, **Then** it fails and names that file.
3. **Given** a shared file missing, **When** the local check runs, **Then** it fails and names it as missing.
4. **Given** the setup check run by the operator after merge, **When** it reports, **Then** every contract file is in step.

---

### User Story 2 - Moving and counting a proposal behave as before, through the shared code (Priority: P2)

When a spec is started or planned, the stage hook moves its proposal using BELAY's shared stage library. When a spec's test counts are recorded, BELAY's shared count library decides whether and where to post. MCM keeps everything it relies on today:

- the same refusals, with the same exit codes;
- a re-run at the same stage says so and writes nothing;
- counts are printed before anything reaches the forge;
- a count problem never stops implementation.

It also gains BELAY's fix: a repository missing a stage label is refused before anything is written.

**Why this priority**: The shared code is the point of BELAY 021. It means MCM stops carrying its own copy of the same logic. Without it, MCM's copy drifts from BELAY's.

**Independent Test**: Run the existing stage and record-tests tests, unchanged apart from the changes named in FR-013: all pass. Run new tests for the missing-label refusal and for both interrupted-move cases.

**Acceptance Scenarios**:

1. **Given** a ready proposal and a new spec, **When** the stage hook runs, **Then** the proposal gets one stage comment and its stage label changes, as today.
2. **Given** the same command run again, **When** the proposal is already at that stage on that branch, **Then** it says "already" and writes nothing.
3. **Given** a move that was interrupted after its comment was posted, with the labels not yet swapped, **When** it is run again, **Then** the labels are swapped and **no second comment** is posted.
4. **Given** a move interrupted after the old label was removed but before the new one was added, **When** it is run again, **Then** the new label is added and no second comment is posted.
5. **Given** a repository whose stage label is missing, **When** the move runs, **Then** it is refused and nothing is written: no comment, no label change.
6. **Given** a refusal of any kind, **When** the command exits, **Then** it exits with the usage code, as today. A forge failure keeps its own exit code.
7. **Given** record-tests at a baseline or at close-out, **When** it runs, **Then** the total and the counts by kind are printed before any forge call, and the posted comment uses BELAY's wording.

---

### User Story 3 - Merges and planning find the right spec, and read title markers the same way BELAY does (Priority: P3)

Close-on-merge and the before-plan hook find a branch's spec with BELAY's shared rule:
- a folder named exactly like the branch's last segment wins;
- otherwise, the one folder with the branch's feature number;
- several candidates is never guessed: close-on-merge writes nothing, and the hook refuses.

For MCM's branches the answer is the same as today. Title markers are matched ignoring letter case and trailing spaces, in both the close-on-merge step and the PR-opening refusal. A title with **no** marker still gets one "partly merged" comment, and the proposal stays open. This is MCM's rule, kept on purpose, although BELAY's differs.

**Why this priority**: The behaviour barely changes for MCM. The value is one shared rule, and case-insensitive markers that agree with BELAY's tooling.

**Independent Test**: Run the existing close-on-merge and feature-dir tests, unchanged apart from the changes named in FR-013: all pass. Run new tests for exact-name precedence, the ambiguous case, `[full feature]` in lower case with trailing spaces, and the unmarked title.

**Acceptance Scenarios**:

1. **Given** branch `108-proposal-intake-outcomes` and folder `specs/108-proposal-intake/`, **When** the spec is looked up, **Then** that folder is found, as today.
2. **Given** two folders with the same feature number and no exact-name match, **When** close-on-merge runs, **Then** it writes nothing and logs why. **When** the before-plan hook runs, **Then** it refuses.
3. **Given** a PR titled `… [full feature]  ` (lower case, trailing spaces), **When** it merges, **Then** the proposal is closed as for `[Full Feature]`.
4. **Given** a PR title with neither marker, **When** it merges, **Then** one "partly merged" comment says neither marker was present, and the proposal stays open at its stage.
5. **Given** `[full feature]` in lower case on a spec with unchecked tasks, **When** the PR is opened through the project's PR tool, **Then** it is refused, as `[Full Feature]` is today.

---

### User Story 4 - The proposal pick-up rule reads correctly when the skill loads (Priority: P4)

Feature 109 added a paragraph to both specify entry points that names the spec template's placeholder literally. Claude Code replaces every literal placeholder in a skill with the whole description when the skill loads. So in the loaded skill, the rule's key sentence contains the full description where the placeholder's name should be, and reads as nonsense. The rule is reworded to name the template's **Input** line without writing the placeholder, so it reads the same whether or not the loader substitutes.

**Why this priority**: The probe in feature 109 still produced the right Input line, so nothing is broken today. But a garbled rule is one a model may not follow next time.

**Independent Test**: Search both entry points' pick-up paragraphs for the literal placeholder: none is found. The Spec Kit gate still finds both paragraphs by their heading.

**Acceptance Scenarios**:

1. **Given** the specify skill as Claude Code loads it with a long description, **When** the pick-up paragraph is read, **Then** it names the Input line and does not contain the description.
2. **Given** either entry point, **When** the Spec Kit gate runs, **Then** both pick-up paragraphs are still found by their heading and the gate passes.

---

### Edge Cases

- **BELAY changes a shared file after this feature.** The local check and the setup check both report it out of step. The fix is a byte-for-byte copy in an MCM change, never an edit of MCM's copy.
- **A shared file saved with Windows line endings.** It still counts as in step, because line endings are normalised before comparison, as BELAY's check does.
- **An interrupted move where someone has since changed the stage by hand.** The latest trailer no longer matches the labels in a way MCM can finish. The move follows the normal path and is refused or allowed as today. It is never "completed" into a state the trailer doesn't name.
- **Branch `chore/1129-x`** (an item branch, four digits). No spec folder matches, so close-on-merge does nothing, and the hook falls back to `.specify/feature.json`, refusing if that names no existing spec, as today.
- **A title ending `[Partial Feature]` in any case.** Partly merged, as today.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The nine files on BELAY's published list MUST be identical to BELAY's at the same paths, after line-ending normalisation.
- **FR-002**: Where those files came from, and at which BELAY commit, MUST be recorded in MCM's existing provenance note, not inside the files.
- **FR-003**: MCM MUST keep a copy of BELAY's published list, and a check that fails, naming the file, when any of the nine is missing or differs from it. The existing check that the proposal form is byte-identical stays.
- **FR-004**: Moving a proposal's stage MUST go through BELAY's shared stage code for every decision it makes. MCM keeps access (credentials, the origin-repository guard), the working-tree check, output and exit codes.
- **FR-005**: A re-run that finds the move's comment already posted but the labels not yet in the target state MUST finish the label change without posting a second comment. That covers both the old label still present and no stage label at all.
- **FR-006**: A repository missing a stage label MUST be refused before any write.
- **FR-007**: Refusals MUST exit with MCM's usage code, and forge failures MUST keep their existing exit codes.
- **FR-008**: Recording test counts MUST go through BELAY's shared count code to decide whether and where to post. The total and the counts by kind MUST still be printed before any forge call. The posted comment uses BELAY's wording.
- **FR-009**: Close-on-merge, the before-plan hook and the PR-opening refusal MUST find a branch's spec with BELAY's shared rule. An ambiguous match writes nothing on merge, and refuses before planning.
- **FR-010**: Title markers MUST be matched ignoring letter case and trailing whitespace, only at the end of the title, in both close-on-merge and the PR-opening refusal.
- **FR-011**: A merged title with no marker MUST still produce one "partly merged" comment and leave the proposal open at its stage (MCM's rule, kept on purpose).
- **FR-012**: The partly merged comment's own marker MUST stay as it is, unless BELAY confirms that its tooling reads BELAY's marker name.
- **FR-013**: Existing tests for stage, record-tests, close-on-merge and the before-plan hook MUST pass. A test may change only where this spec changes the behaviour it asserts: the posted count wording, marker case, the missing-label refusal, and the spec lookup (its function signature, and the skip line for a four-digit branch number with no folder). Each such change MUST be named in the tasks.
- **FR-014**: The documents that describe these behaviours, and the wiki pages derived from them, MUST be updated in the same change.
- **FR-015**: The proposal pick-up paragraph in both specify entry points MUST NOT contain the literal template placeholder. It keeps its heading, its meaning, and its registration as a local edit. Spec Kit's own sentences that mention the placeholder are not changed.

### Key Entities

- **Shared contract file**: one of the nine files MCM copies from BELAY. It is identified by its path, and is in step when its normalised content matches BELAY's published hash.
- **Published list**: BELAY's list of the nine paths and their hashes, at a recorded BELAY commit. MCM keeps a copy.
- **Stage move**: a proposal's change from one stage to the next. It is recorded as a comment carrying a stage trailer, plus a label swap, and can be interrupted between the two.
- **Title marker**: `[Partial Feature]`, `[Full Feature]` or none, at the end of a merged PR's title.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 9 of 9 shared files are in step, by the local check and, after merge, by the operator's setup check. Today it is 3 of 9.
- **SC-002**: A one-byte change to any shared file fails the local check in 100% of cases, and the failure names the file.
- **SC-003**: Every existing stage, record-tests, close-on-merge and before-plan test passes, apart from the named changes in FR-013.
- **SC-004**: Both interrupted-move cases finish with exactly one stage comment on the proposal.
- **SC-005**: Lines of MCM-maintained logic that duplicate BELAY's stage, count and spec-lookup decisions go to zero. MCM keeps only the wrappers: access, the interrupted-move completion, output and exit codes.
- **SC-006**: 0 literal placeholders in either pick-up paragraph, and the Spec Kit gate still reports 5 registered local edits.

## Assumptions

- **Source.** BELAY `main` at `2c6082e2`, with pdlc 0.2.10. The six libraries in it already match BELAY's published hashes (checked 2026-11-30).
- **MCM's copies.** MCM's three existing copies differ from BELAY's only by a provenance comment at the top of each file.
- **Byte-for-byte copies.** The shared files are copied unchanged, so MCM's extra behaviour lives in its own wrappers. The interrupted-move completion is also proposed to BELAY, and if BELAY adds it, MCM's wrapper can be removed later.
- **Count comment wording.** Taking BELAY's wording drops the by-kind detail from the two count comments. That detail is still printed locally and still appears in the closing comment. MCM has asked BELAY for an optional detail field.
- **Spec lookup.** MCM's feature folders use three-digit numbers. BELAY's rule accepts three or more digits, or a timestamp. No current MCM folder or branch gives a different answer under it.
- **Unmarked titles.** The user decided on 2026-11-30 that an unmarked title stays partial. BELAY has been told that MCM differs.
- **After merge.** The operator runs the setup check with pdlc 0.2.10 installed.
- **Pick-up wording.** The user added the feature 109 wording fix to this feature on 2026-11-30. Feature 109's own spec set stays as merged; this feature records the change.
- **No new tooling.** No new dependency, secret, workflow trigger or CI test run is added.

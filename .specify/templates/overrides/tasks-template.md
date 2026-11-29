<!-- forked-from: .specify/templates/tasks-template.md sha256=fc29a233f6f5a27ca31f1aa46b596af6500c627441c6e62b2bc4a1d721525842 spec-kit=1.4.2 -->
---

description: "Task list template for feature implementation"
---

# Tasks: [FEATURE NAME]

**Input**: Design documents from `/specs/[###-feature-name]/`

**Prerequisites**: plan.md (required), spec.md (required for user stories), research.md, data-model.md, contracts/

**Tests**: REQUIRED in this repository (project override; constitution "Test-Driven Development", NON-NEGOTIABLE). Every test task and its paired implementation task use the TDD checkpoint format in `docs/templates/feature-test-tasks-template.md`: the test task names the acceptance scenarios it covers and a **Verify RED** command with the expected failure; the implementation task that follows it carries a **Verify GREEN** command with the expected pass. Documentation and config tasks use that template's "Done when" form instead.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3)
- Include exact file paths in descriptions

## Path Conventions

- **Single project**: `src/`, `tests/` at repository root
- **Web app**: `backend/src/`, `frontend/src/`
- **Mobile**: `api/src/`, `ios/src/` or `android/src/`
- Paths shown below assume single project - adjust based on plan.md structure

<!--
  ============================================================================
  IMPORTANT: The tasks below are SAMPLE TASKS for illustration purposes only.

  The /speckit-tasks command MUST replace these with actual tasks based on:
  - User stories from spec.md (with their priorities P1, P2, P3...)
  - Feature requirements from plan.md
  - Entities from data-model.md
  - Endpoints from contracts/

  Tasks MUST be organized by user story so each story can be:
  - Implemented independently
  - Tested independently
  - Delivered as an MVP increment

  DO NOT keep these sample tasks in the generated tasks.md file.

  EXCEPTION (project override, feature 101): the **Doc-impact sweep** task in Phase 1 and the
  **Close-out re-search** task in the Polish phase are REQUIRED. Keep both in every tasks.md and
  number them in sequence with the rest. And every real test task keeps the Verify RED / Verify
  GREEN fields shown in the User Story 1 sample (constitution "TDD Checkpoint Format"): the sample
  tasks go, the format stays.

  CONDITIONAL (project override, feature 108): the two blocks marked `proposal-only` (the
  **Record the test baseline** task in Phase 1 and the **Record the test count** task before
  **Open the PR**) are kept ONLY when the spec's **Input** line names `Proposal #<n>` (a spec
  picked up from a backlog proposal). Then keep both tasks, numbered in sequence, without the
  marker comments. Otherwise DROP both blocks entirely: a spec not from a proposal gets no count
  task. For a proposal spec, the **Open the PR** task also titles each PR with `[Partial Feature]`
  or, for the PR that completes the feature, `[Full Feature]`.
  See docs/runbooks/spec-kit.md for every way this repository customises Spec Kit.
  ============================================================================
-->

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization and basic structure

- [ ] T001 Create project structure per implementation plan
- [ ] T002 Initialize [language] project with [framework] dependencies
- [ ] T003 [P] Configure linting and formatting tools
- [ ] T00X **Doc-impact sweep** (REQUIRED in every tasks.md, not a sample; constitution "Documentation"). List the
  identifiers this feature renames, removes or changes the meaning of: file and directory paths, nx
  `project:target` names, script names and flags, environment variables, compose service, container,
  volume, network, stack and profile names, ports, workflow and job names, and user-visible labels.
  Search every `*.md` outside `specs/`, `docs/proposals/` and `docs/decisions/` for each one. Every
  hit becomes a named doc task, or a one-line note saying why it needs no change. Record the terms
  and the result in this task.
  <!--
    /speckit-tasks: RUN these searches NOW, while generating tasks.md, and write the outcome into
    this task as checked-off evidence: the exact command, the term list, and one line per hit with
    its disposition (→ T0NN, or "no change: <reason>"). Use, per term:
      git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'
    Each hit needing a change becomes its own task in the Polish phase, naming the file.
    Dated records ("measured on …", incident logs, version history) are history: "no change".
  -->
<!-- proposal-only: begin — keep only when the spec's Input line names `Proposal #<n>`; otherwise drop this block -->
- [ ] T00X **Record the test baseline** (feature 108, FR-027). Before the first code task, run
  `node scripts/backlog.mjs record-tests --spec specs/[###-feature-name] --point baseline` and record the count and the
  commit it prints in this task. It comments the baseline on the proposal the spec came from. When that issue is not an
  open proposal, nothing is posted and that is not a failure. On a non-zero exit (3 credential, 4 authorisation,
  5 transport), record the counts and the exit code here, say so, and continue: the closing comment's count comes from
  CI, not from this task.
<!-- proposal-only: end -->

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core infrastructure that MUST be complete before ANY user story can be implemented

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

Examples of foundational tasks (adjust based on your project):

- [ ] T004 Setup database schema and migrations framework
- [ ] T005 [P] Implement authentication/authorization framework
- [ ] T006 [P] Setup API routing and middleware structure
- [ ] T007 Create base models/entities that all stories depend on
- [ ] T008 Configure error handling and logging infrastructure
- [ ] T009 Setup environment configuration management

**Checkpoint**: Foundation ready - user story implementation can now begin in parallel

---

## Phase 3: User Story 1 - [Title] (Priority: P1) 🎯 MVP

**Goal**: [Brief description of what this story delivers]

**Independent Test**: [How to verify this story works on its own]

### Tests for User Story 1 (REQUIRED — TDD checkpoint format) ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation.** A Verify RED that shows
> 0 failures means the test is trivially passing: fix the test before implementing. When the
> behaviour already exists, use a mutation RED (apply a named source edit, observe the failure,
> revert). Format and rules: `docs/templates/feature-test-tasks-template.md`.

- [ ] T010 [P] [US1] Contract test for [endpoint] in tests/contract/test_[name].py
  - **Scenarios covered**: US1-AC1 [acceptance criterion from spec.md]
  - **Verify RED**: `[exact command running only this test]` → expected: [N] failing — `[assertion message]`
- [ ] T011 [P] [US1] Integration test for [user journey] in tests/integration/test_[name].py
  - **Scenarios covered**: US1-AC2 [acceptance criterion from spec.md]
  - **Verify RED**: `[exact command running only this test]` → expected: [N] failing — `[assertion message]`

### Implementation for User Story 1

- [ ] T012 [P] [US1] Create [Entity1] model in src/models/[entity1].py
- [ ] T013 [P] [US1] Create [Entity2] model in src/models/[entity2].py
- [ ] T014 [US1] Implement [Service] in src/services/[service].py (depends on T012, T013)
- [ ] T015 [US1] Implement [endpoint/feature] in src/[location]/[file].py (prerequisite: T010, T011 verified RED)
  - **Verify GREEN**: `[same commands as T010 and T011]` → expected: 0 failures — `[N passed]`; then the touched suite still passes
- [ ] T016 [US1] Add validation and error handling
- [ ] T017 [US1] Add logging for user story 1 operations

**Checkpoint**: At this point, User Story 1 should be fully functional and testable independently

---

## Phase 4: User Story 2 - [Title] (Priority: P2)

**Goal**: [Brief description of what this story delivers]

**Independent Test**: [How to verify this story works on its own]

### Tests for User Story 2 (REQUIRED — TDD checkpoint format, as in User Story 1) ⚠️

- [ ] T018 [P] [US2] Contract test for [endpoint] in tests/contract/test_[name].py
- [ ] T019 [P] [US2] Integration test for [user journey] in tests/integration/test_[name].py

### Implementation for User Story 2

- [ ] T020 [P] [US2] Create [Entity] model in src/models/[entity].py
- [ ] T021 [US2] Implement [Service] in src/services/[service].py
- [ ] T022 [US2] Implement [endpoint/feature] in src/[location]/[file].py
- [ ] T023 [US2] Integrate with User Story 1 components (if needed)

**Checkpoint**: At this point, User Stories 1 AND 2 should both work independently

---

## Phase 5: User Story 3 - [Title] (Priority: P3)

**Goal**: [Brief description of what this story delivers]

**Independent Test**: [How to verify this story works on its own]

### Tests for User Story 3 (REQUIRED — TDD checkpoint format, as in User Story 1) ⚠️

- [ ] T024 [P] [US3] Contract test for [endpoint] in tests/contract/test_[name].py
- [ ] T025 [P] [US3] Integration test for [user journey] in tests/integration/test_[name].py

### Implementation for User Story 3

- [ ] T026 [P] [US3] Create [Entity] model in src/models/[entity].py
- [ ] T027 [US3] Implement [Service] in src/services/[service].py
- [ ] T028 [US3] Implement [endpoint/feature] in src/[location]/[file].py

**Checkpoint**: All user stories should now be independently functional

---

[Add more user story phases as needed, following the same pattern]

---

## Phase N: Polish & Cross-Cutting Concerns

**Purpose**: Improvements that affect multiple user stories

- [ ] TXXX [P] Doc task for each Doc-impact sweep hit (one task per hit, each naming its file)
- [ ] TXXX **Close-out re-search**: re-run the Doc-impact sweep's searches for the OLD identifiers;
  every remaining hit in a doc that states current procedure is fixed, or justified here
- [ ] TXXX Code cleanup and refactoring
- [ ] TXXX Performance optimization across all stories
- [ ] TXXX [P] Additional unit tests (if requested) in tests/unit/
- [ ] TXXX Security hardening
- [ ] TXXX Run quickstart.md validation
<!-- proposal-only: begin — keep only when the spec's Input line names `Proposal #<n>`; otherwise drop this block -->
- [ ] TXXX **Record the test count** (feature 108, FR-027), after the last code commit and immediately before opening
  the PR: run `node scripts/backlog.mjs record-tests --spec specs/[###-feature-name] --point close-out` and record the
  count, the delta since the merge base and the exit code in this task. When the issue is not an open proposal, nothing
  is posted and that is not a failure. On a non-zero exit, record the counts and the exit code here, say so, and continue
<!-- proposal-only: end -->
- [ ] TXXX **Open the PR** from a real branch (`git push origin HEAD:<branch>`, per
  `docs/runbooks/ci-diagnostics.md`). For a spec from a proposal, end the title with `[Partial Feature]`, or with
  `[Full Feature]` on the PR that completes the feature: only a merged `[Full Feature]` PR closes the proposal, and
  `scripts/forge-pr.mjs open` refuses that title while any task above is unchecked (this task and `(after merge)` tasks
  are exempt). Tick this task in the branch's LAST commit and quote the
  branch, the PR number and that commit's sha. **CI evidence is never recorded here**: a file cannot
  hold the CI result of the commit that contains it, and a commit added to record it is a new head
  that reruns every required job (app-e2e included, as its paths filter compares the whole PR with
  `main`). The run ids, the `ci-status.mjs` verdict and the merge sha go in the PR's closing comment
  and in each backlog item's closing comment, posted with `MCM_FORGE_ISSUE_TOKEN` (the `git credential fill` token answers 403)
- [ ] TXXX (after merge) Any step that can only happen once the PR has merged (an operator run, a cleanup). Mark it
  `(after merge)` in its first line, so `forge-pr.mjs open` does not count it against a `[Full Feature]` title

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies - can start immediately
- **Foundational (Phase 2)**: Depends on Setup completion - BLOCKS all user stories
- **User Stories (Phase 3+)**: All depend on Foundational phase completion
  - User stories can then proceed in parallel (if staffed)
  - Or sequentially in priority order (P1 → P2 → P3)
- **Polish (Final Phase)**: Depends on all desired user stories being complete

### User Story Dependencies

- **User Story 1 (P1)**: Can start after Foundational (Phase 2) - No dependencies on other stories
- **User Story 2 (P2)**: Can start after Foundational (Phase 2) - May integrate with US1 but should be independently testable
- **User Story 3 (P3)**: Can start after Foundational (Phase 2) - May integrate with US1/US2 but should be independently testable

### Within Each User Story

- Tests MUST be written and verified RED before implementation, and the paired implementation task verified GREEN
- Models before services
- Services before endpoints
- Core implementation before integration
- Story complete before moving to next priority

### Parallel Opportunities

- All Setup tasks marked [P] can run in parallel
- All Foundational tasks marked [P] can run in parallel (within Phase 2)
- Once Foundational phase completes, all user stories can start in parallel (if team capacity allows)
- All tests for a user story marked [P] can run in parallel
- Models within a story marked [P] can run in parallel
- Different user stories can be worked on in parallel by different team members

---

## Parallel Example: User Story 1

```bash
# Launch all tests for User Story 1 together (if tests requested):
Task: "Contract test for [endpoint] in tests/contract/test_[name].py"
Task: "Integration test for [user journey] in tests/integration/test_[name].py"

# Launch all models for User Story 1 together:
Task: "Create [Entity1] model in src/models/[entity1].py"
Task: "Create [Entity2] model in src/models/[entity2].py"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1: Setup
2. Complete Phase 2: Foundational (CRITICAL - blocks all stories)
3. Complete Phase 3: User Story 1
4. **STOP and VALIDATE**: Test User Story 1 independently
5. Deploy/demo if ready

### Incremental Delivery

1. Complete Setup + Foundational → Foundation ready
2. Add User Story 1 → Test independently → Deploy/Demo (MVP!)
3. Add User Story 2 → Test independently → Deploy/Demo
4. Add User Story 3 → Test independently → Deploy/Demo
5. Each story adds value without breaking previous stories

### Parallel Team Strategy

With multiple developers:

1. Team completes Setup + Foundational together
2. Once Foundational is done:
   - Developer A: User Story 1
   - Developer B: User Story 2
   - Developer C: User Story 3
3. Stories complete and integrate independently

---

## Notes

- [P] tasks = different files, no dependencies
- [Story] label maps task to specific user story for traceability
- Each user story should be independently completable and testable
- Verify tests fail before implementing (Verify RED), and pass after (Verify GREEN)
- Commit after each task or logical group
- Stop at any checkpoint to validate story independently
- Avoid: vague tasks, same file conflicts, cross-story dependencies that break independence

# Feature Specification: Test Coverage Gates

**Feature Branch**: `114-test-coverage-gates`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "Proposal #1207: Proposal: Test coverage gates"

## Overview

MCM states a 70% code-coverage minimum in several governing documents, but nothing enforces it and most projects are never measured. A measurement on 2026-12-07 found the one project with a configured threshold at 66.2%, below the stated minimum, without anyone knowing.

This feature replaces the unenforced flat rule with two enforced gates on every pull request: a bar on the coverage of the lines a change adds or modifies, and a per-project floor that overall coverage may not fall below. It measures every project the same way and corrects the documents so they state only what is enforced.

### Scope by testing tier

One rule decides how each testing tier is treated: **a tier counts toward the gates when the same commit always executes the same lines; otherwise it is measured and reported for information only.**

| Tier | Projects | Coverage in this feature |
|------|----------|--------------------------|
| Unit | All seven | Measured. Counts toward both gates. |
| Integration | mc-service, mcm-app (BFF), movie-mcp, spreadsheet-mcp, web-api-mcp | Measured. Counts toward both gates. |
| Golden (replay) | movie-assistant | Measured. Counts toward both gates. |
| Integration, live model | movie-assistant | Measured. Informational only. |
| E2E, blocking web tier | mcm-app | Measured. Informational only. |
| E2E, model-decision web tier and mobile flows | mcm-app | Not measured. |
| Guard and policy tests | Repository scripts and policies | Not measured. |

Every test in every tier keeps running and keeps blocking merges exactly as it does today. This feature changes only whether line coverage is collected while a tier runs, and what that coverage is used for.

### Terms

- **Project**: one of the separately tested parts of MCM: mcm-app, design-system, mc-service, movie-assistant, movie-mcp, spreadsheet-mcp and web-api-mcp.
- **Line coverage**: the share of a project's executable lines that ran at least once during a set of tests.
- **Gated tiers**: the tiers that count toward the gates for a project, as the table above states.
- **Gated figure**: a project's line coverage from its gated tiers together. A line counts as covered when any gated tier ran it.
- **Informational figure**: line coverage from a tier that does not count toward the gates. It is reported, never gated, and carries no target.
- **Combined figure**: a project's line coverage from its gated tiers and its informational tiers together.
- **Changed lines**: the executable lines a pull request adds or modifies, compared with the main branch.
- **Floor**: the recorded minimum gated figure for a project.
- **Shell file**: a file whose only job is wiring, such as a route file, a layout file or a process entry point.
- **Coverage check**: the required pull-request check that applies both gates.

## Clarifications

### Session 2026-12-08

- Q: When a project's coverage rises two points or more above its floor, how should the floor be raised? → A: Manually at feature close-out; the check reports that a raise is due and a person raises the floor.
- Q: What should happen on a pull request that changes mc-service code when the integration job would not normally run? → A: Always run it; any pull request that changes mc-service code runs its integration tests, so it always gets a coverage verdict. (Extended by the tier answer below to every project with a gated integration or golden tier.)
- Q: How much extra time per pull request is acceptable for the coverage check to add to CI? → A: Up to 5 minutes.
- Q: Which code should the informational E2E coverage figure cover? → A: mcm-app only (the web client and the BFF), from the blocking web E2E tier, reported beside the gated figure and combined with it.
- Q: Which testing tiers count toward the gates? → A: Every tier in which the same commit always executes the same lines: unit tests for all projects, integration tests for mc-service, mcm-app and the three MCP servers, and golden replay for movie-assistant. Tiers that can vary on identical code (movie-assistant's live-model integration tests and the web E2E tier) are measured and reported for information only.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Changed code must be tested (Priority: P1)

An Engineer, or a coding agent working as one, opens a pull request. The coverage check looks only at the lines that pull request adds or modifies and fails when too few of them are exercised by the project's gated tiers. The failure names the uncovered lines so the author knows exactly what to test.

**Why this priority**: Untested new code merging unnoticed is the main risk this feature exists to remove. It is also the closest reading of the constitution's rule, which is worded for new features, and the form of coverage rule the research supports best.

**Independent Test**: Open a pull request that adds a function with no test and confirm the check fails and lists that function's lines; add a test in any gated tier and confirm the check passes.

**Acceptance Scenarios**:

1. **Given** a pull request whose changed lines in a project are 80% or more covered by its gated tiers, **When** the coverage check runs, **Then** the changed-lines gate passes for that project.
2. **Given** a pull request whose changed lines in a project are less than 80% covered, **When** the coverage check runs, **Then** the check fails and lists each uncovered changed line by file and line.
3. **Given** a changed line that no unit test runs but an integration test in a gated tier does, **When** the coverage check runs, **Then** that line counts as covered.
4. **Given** a changed line that only an informational tier runs, **When** the coverage check runs, **Then** that line counts as uncovered.
5. **Given** a pull request that changes only shell files in a project, **When** fewer than 50% of those changed lines are covered, **Then** the check fails; **and when** 50% or more are covered, **Then** the changed-lines gate passes.
6. **Given** a pull request that changes both shell and non-shell files, **When** the coverage check runs, **Then** each group is judged against its own bar and both must pass.
7. **Given** a pull request with no changed executable lines in a project (for example documentation, comments or deletions only), **When** the coverage check runs, **Then** the changed-lines gate passes for that project.

---

### User Story 2 - Coverage cannot silently decline (Priority: P1)

Each project has a recorded floor for its gated figure. A pull request that would take a project below its floor fails the coverage check. Floors start at measured levels, so no test-writing is required to begin, and they are raised as coverage improves. Lowering a floor is a deliberate, recorded decision by the Architect.

**Why this priority**: Without a floor, coverage erodes one small change at a time and nobody sees it. That is how the only measured project fell below the stated minimum.

**Independent Test**: On a branch, remove tests until a project's gated figure falls below its floor and confirm the check fails naming the project, the floor and the measured value.

**Acceptance Scenarios**:

1. **Given** a project at or above its floor after a pull request's changes, **When** the coverage check runs, **Then** the no-regression gate passes for that project.
2. **Given** a pull request that takes a project below its floor, **When** the coverage check runs, **Then** the check fails and states the project, its floor and its measured gated figure.
3. **Given** a pull request that only deletes covered code and leaves the project at or above its floor, **When** the coverage check runs, **Then** the check passes.
4. **Given** a project that is measured but has no recorded floor, **When** the coverage check runs, **Then** the check fails and names the project.
5. **Given** a project whose gated figure exceeds its floor by two percentage points or more, **When** the coverage check runs, **Then** the check still passes and reports that a floor raise is due, naming the project, the floor and the measured value.
6. **Given** a floor raise is reported as due, **When** the feature is closed out, **Then** a person raises the floor to the measured value rounded down to a whole percentage point.
7. **Given** a proposed change that lowers a floor, **When** it is reviewed, **Then** it is accepted only with a recorded decision stating the reason.

---

### User Story 3 - Every project is measured the same way (Priority: P2)

The Architect and Product Owner can see a gated figure for every project, produced by the same rules: the same kind of coverage, the same exclusions, the tiers the scope table names, and no project left unmeasured. A missing measurement is a failure, never a silent pass.

**Why this priority**: The two gates are only trustworthy if every project is measured and the numbers mean the same thing everywhere. Today one project is measurable on request and six are not measured at all.

**Independent Test**: Trigger a pull-request run that touches every project and confirm seven gated figures are reported, one per project, each built from the tiers the scope table names.

**Acceptance Scenarios**:

1. **Given** a pull request that touches a project, **When** CI runs, **Then** a gated figure for that project is reported on the pull request, with the contribution of each gated tier shown.
2. **Given** a project whose coverage result from any of its gated tiers is missing or unreadable, **When** the coverage check runs, **Then** the check fails and names the project and the tier; it never passes because a result is absent or a test run was skipped.
3. **Given** any project, **When** its coverage is measured, **Then** test files, mocks, type declarations and generated code are excluded from the count.
4. **Given** a pull request that changes the code of a project with a gated integration or golden tier, **When** CI runs, **Then** that tier runs and the project receives a coverage verdict, whatever else the pull request touches.
5. **Given** a feature merges to the main branch, **When** suite outcomes are posted to its proposal, **Then** each project's gated figure is included.

---

### User Story 4 - The documents say only what is enforced (Priority: P3)

An Engineer or coding agent reading the constitution, the validation checklist, the task template or the testing strategy finds the two gates, the floors and the scope by tier described as they are enforced, and no statement of a flat 70% gate or of a measurement that no job runs.

**Why this priority**: False assurance in the documents is what let the gap go unnoticed, but correcting them has value only once the gates exist.

**Independent Test**: Search the repository's documents for the flat 70% rule and for the retired mc-service coverage command and confirm neither is stated as current practice.

**Acceptance Scenarios**:

1. **Given** the feature is complete, **When** the governing documents are read, **Then** each describes the changed-lines gate, the floors, the shell-file bars and the scope by tier consistently.
2. **Given** the feature is complete, **When** the documents are searched, **Then** none states a flat 70% coverage gate or describes a coverage measurement that no CI job runs.
3. **Given** the testing-tiers page, **When** it is read, **Then** it lists the guard tier alongside the unit, integration, golden and E2E tiers.

---

### User Story 5 - See what the non-gated tiers exercise (Priority: P3)

The Architect can see how much of mcm-app runs during the blocking web E2E tier, and how much of movie-assistant runs during its live-model integration tests, each beside the project's gated figure and combined with it. This shows whether code with a low gated figure, such as mcm-app's shell files, is a real gap or is exercised elsewhere. The figures are for information: they never change the coverage check's verdict and carry no target.

**Why this priority**: It improves judgement about where tests are missing, but the gates work without it. These tiers can take different paths on identical code, and E2E tests exist to prove user flows, so a coverage target on them would reward tests that touch code without asserting anything.

**Independent Test**: Run the blocking web E2E tier and movie-assistant's live-model integration tests on a pull request and confirm an informational figure and a combined figure are reported for each project, and that the coverage check's verdict is the same as it would be without them.

**Acceptance Scenarios**:

1. **Given** a pull-request run in which the blocking web E2E tier executes, **When** the run completes, **Then** an informational figure and a combined figure for mcm-app are reported beside its gated figure.
2. **Given** a pull-request run in which movie-assistant's live-model integration tests execute, **When** the run completes, **Then** an informational figure and a combined figure for movie-assistant are reported beside its gated figure.
3. **Given** any informational figure, however low, **When** the coverage check runs, **Then** its verdict is unchanged.
4. **Given** a pull-request run in which an informational tier does not execute, **When** coverage is reported, **Then** its informational and combined figures are shown as not measured, and the coverage check's verdict is unaffected.
5. **Given** mcm-app's informational figure is reported, **When** it is read, **Then** it shows shell and non-shell files separately, as the gated figure does.
6. **Given** a feature merges to the main branch, **When** suite outcomes are posted to its proposal, **Then** the informational and combined figures are included and labelled informational.

---

### Edge Cases

- A pull request touches several projects: each project is judged separately, and one failing project fails the check.
- A pull request renames or moves a file without changing its content: the moved lines are not counted as changed lines.
- A pull request adds a new file that is classed as shell: it is judged at the shell bar from its first appearance.
- A pull request changes which files are classed as shell, or changes a floor or threshold: the change is visible in review and the check uses the values from the pull request itself.
- A project's tests fail outright in a gated tier: the test failure is reported as such, and the coverage check does not report a pass for that project.
- A pull request changes a project's code but nothing else that would normally start its integration or golden job: that job still runs, so the project always receives a verdict. If the stack those tests need cannot start, the check fails for that project; it does not pass as not applicable.
- A project has no first CI measurement of its gated figure yet: its floor is recorded from that first measurement, and until then the missing-floor rule does not block unrelated pull requests.
- A very small change (for example two changed lines, one uncovered) falls below 80%: the bar still applies; the failure lists the single line.
- A gated tier is found to execute different lines on the same commit: it is moved to informational by a recorded decision, and the project's floor is re-measured without it.
- Some tests in an informational tier fail or are retried: the informational figure is still reported and is marked as coming from a run with failures.
- Collecting an informational figure fails: the figure is shown as not measured with the reason; that tier's own test result and the coverage check's verdict are unaffected.
- The non-blocking model-decision web E2E tier or the mobile flows run: they contribute to no figure.

## Requirements *(mandatory)*

### Functional Requirements

**Scope by tier**

- **FR-001**: Line coverage MUST be collected for each project during the tiers the scope table marks as measured, and during no others.
- **FR-002**: A project's gated figure MUST be built from its gated tiers together: unit tests for all seven projects; integration tests as well for mc-service, mcm-app, movie-mcp, spreadsheet-mcp and web-api-mcp; golden replay as well for movie-assistant.
- **FR-003**: A tier MUST count toward the gates only if the same commit always executes the same lines in it. A tier that does not meet this MUST be informational.
- **FR-004**: Moving a tier between gated and informational MUST be a recorded decision that gives the reason, and the affected project's floor MUST be re-measured.
- **FR-005**: Collecting coverage MUST NOT change which tests run in any tier or whether they pass.

**Changed-lines gate**

- **FR-006**: The coverage check MUST compute, per project, the share of a pull request's changed lines that are covered by the project's gated tiers, and fail when it is below 80%.
- **FR-007**: For changed lines in shell files, the bar MUST be 50% instead of 80%, judged separately from non-shell changed lines in the same project.
- **FR-008**: On failure the check MUST list every uncovered changed line by file and line number.
- **FR-009**: A project with no changed executable lines in a pull request MUST pass the changed-lines gate.

**No-regression gate**

- **FR-010**: Each project MUST have a recorded floor for its gated figure, and the check MUST fail when a pull request's result is below it.
- **FR-011**: mcm-app MUST have two floors: one for its non-shell files and one for its shell files.
- **FR-012**: design-system's initial floor MUST be 89%. *(Amended 2026-12-09 during implementation: 89% left out the files no test loads; counting them, as FR-027 requires, gives 76%. The floor is 76% with a recorded decision in `scripts/coverage-policy.json`; see research R11.)*
- **FR-013**: Every other project's initial floor MUST be recorded from the first CI measurement of its gated figure, rounded down to a whole percentage point.
- **FR-014**: An initial floor recorded under FR-013 MUST NOT be lower than the project's unit-only measurement of 2026-12-07 (mcm-app non-shell 67%, mcm-app shell 10%, movie-assistant 90%, movie-mcp 48%, spreadsheet-mcp 60%) unless the difference is explained in a recorded decision.
- **FR-015**: A failure of this gate MUST state the project, its floor and its measured gated figure.
- **FR-016**: When a project's gated figure exceeds its floor by two percentage points or more, the check MUST report that a floor raise is due, naming the project, the floor and the measured value, and MUST NOT fail for that reason.
- **FR-017**: A floor raise that is due MUST be made by a person as a step of feature close-out, to the measured value rounded down to a whole percentage point. The close-out checklist MUST include this step.
- **FR-018**: A floor MUST NOT be lowered without a recorded decision that gives the reason.
- **FR-019**: A project that is measured but has no recorded floor MUST fail the check.

**Measurement**

- **FR-020**: Line coverage MUST be measured for all seven projects by the same rules.
- **FR-021**: Any pull request that changes the code of a project with a gated integration or golden tier MUST run that tier, so that the project always receives a coverage verdict.
- **FR-022**: Test files, mocks, type declarations and generated code MUST be excluded from the measurement in every project and every tier.
- **FR-023**: Which files are shell MUST be recorded per project. For mcm-app, shell files are the screen and layout route files outside the BFF routes, and the assistant polyfill files. Other projects MAY record none.
- **FR-024**: Shell files MUST remain measured; they are held to lower bars, not excluded.

**Policy record**

- **FR-025**: Floors, the two changed-lines bars, the shell classification and each tier's status (gated, informational or not measured) MUST be recorded in one place that is the single source the check reads, with no second copy that can drift.
- **FR-026**: 75% MUST be stated as an aspiration for every project's gated figure and MUST NOT be enforced.

**Integrity of the check**

- **FR-027**: A missing or unreadable coverage result from any gated tier of a project the pull request touches MUST fail the check; an absent result or a skipped test run MUST never read as a pass.
- **FR-028**: The check MUST be able to prove it detects each failure it exists to catch (a low changed-lines share, a breached floor, a missing result, a missing floor) without a real pull request.
- **FR-029**: The same commit MUST always produce the same verdict.
- **FR-030**: The check MUST be a required check for merging to the main branch.
- **FR-031**: The check MUST run on the existing CI runner without depending on any external service beyond those the gated tiers already use.

**Reporting**

- **FR-032**: Each project's gated figure MUST be visible on the pull request, with the contribution of each gated tier shown.
- **FR-033**: Gated figures MUST be included with the suite outcomes posted to a proposal when its feature merges.

**Informational figures**

- **FR-034**: When the blocking web E2E tier runs, line coverage of mcm-app (its web client and its BFF) MUST be measured during that run and reported as an informational figure.
- **FR-035**: When movie-assistant's live-model integration tests run, line coverage of movie-assistant MUST be measured during that run and reported as an informational figure.
- **FR-036**: For each project with an informational figure, a combined figure MUST be reported.
- **FR-037**: Informational and combined figures MUST use the same exclusions as the gated figure, and for mcm-app the same shell and non-shell split.
- **FR-038**: Informational and combined figures MUST NOT affect the coverage check's verdict, and no floor, bar or target MUST be set on them.
- **FR-039**: When an informational tier does not run, or its figure cannot be collected, the figures MUST be shown as not measured with the reason, and MUST NOT be shown as zero.
- **FR-040**: The non-blocking model-decision web E2E tier and the mobile E2E flows MUST NOT contribute to any figure.
- **FR-041**: Informational and combined figures MUST be visible on the pull request and included, labelled informational, with the suite outcomes posted to a proposal when its feature merges.

**Documents**

- **FR-042**: The constitution, the final validation checklist, the feature test tasks template, the testing strategy, the testing-tiers page, the README and the learnings log MUST be corrected to describe this policy, including the scope by tier, and MUST NOT state a flat 70% gate or a measurement that no job runs.
- **FR-043**: The testing-tiers page MUST list the guard tier.
- **FR-044**: The corrected documents MUST state that informational figures carry no target.

### Key Entities

- **Project**: a separately tested part of MCM. Has a name, its gated tiers, its informational tiers, a shell classification and one or two floors.
- **Tier status**: for one project and one testing tier, whether that tier is gated, informational or not measured.
- **Coverage result**: one project's line coverage from one tier for one commit: total executable lines, covered lines, and which lines were covered.
- **Gated figure**: a project's coverage from its gated tiers together for one commit.
- **Informational report**: for one run of an informational tier, the project's informational figure and combined figure (split into shell and non-shell for mcm-app), or a not-measured state with its reason. Not part of the verdict.
- **Coverage policy**: the single record of the floors, the changed-lines bars (80% and 50%), the shell classification, each tier's status and the 75% aspiration.
- **Policy decision**: a recorded reason for lowering a floor or changing a tier's status, with who decided and when.
- **Coverage verdict**: the outcome of the check for one pull request: pass or fail per project and per gate, with the uncovered changed lines or the breached floor, and any floor raise that is due.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of pull requests to the main branch receive a coverage verdict before they can merge.
- **SC-002**: A pull request in which fewer than 80% of changed non-shell lines are covered by gated tiers is blocked in 100% of cases, and the uncovered lines are listed.
- **SC-003**: A pull request that takes any project below its floor is blocked in 100% of cases, with the project, floor and measured value stated.
- **SC-004**: All seven projects report a gated figure built from every tier the scope table marks as gated for them; zero projects and zero gated tiers are unmeasured.
- **SC-005**: Zero coverage verdicts pass because a result was missing or a test run was skipped.
- **SC-006**: Zero governing documents state a flat 70% gate or a coverage measurement that no job runs.
- **SC-007**: No project's gated figure on the main branch is lower three months after the feature merges than its initial floor.
- **SC-008**: An author can tell from the failure message alone which lines to test or which floor was breached, without opening another tool.
- **SC-009**: Collecting coverage and running the coverage check add no more than 5 minutes in total to a pull request's CI run, measured against the same jobs on the same pull request without them.
- **SC-010**: 100% of pull requests that change the code of a project with a gated integration or golden tier receive that project's coverage verdict.
- **SC-011**: 100% of runs of an informational tier report an informational figure and a combined figure for its project, or a not-measured state with its reason.
- **SC-012**: Zero coverage verdicts differ because of an informational or combined figure.
- **SC-013**: In every measured tier, the pass, fail and flaky counts are the same with coverage collection as without it on the same commit.
- **SC-014**: Re-running the coverage check on the same commit gives the same gated figure for every project in 100% of cases.

## Assumptions

- The measurements taken on 2026-12-07 at commit `73f7173d` were unit-only. They are the basis for design-system's floor and the lower bounds in FR-014. The main branch has moved since; if a first CI measurement comes in below a lower bound, the floor is set to that measurement rounded down and the difference is recorded as a policy decision.
- mc-service was not measured on 2026-12-07, so it has no lower bound.
- The integration tests of mcm-app and the three MCP servers, and movie-assistant's golden replay, are assumed to execute the same lines on the same commit. web-api-mcp's integration tests call an external movie-data service; if that makes its lines vary, FR-004 applies.
- Raising any project's coverage above its starting floor is out of scope. No tests are written for that purpose in this feature.
- Mutation testing and other measures of test quality are out of scope.
- The existing structural coverage checks (BFF route coverage, platform parity, the golden dataset, agent test classification) are unchanged.
- The 50% shell bar is a starting value, to be reviewed once the check has run on real pull requests.
- The 5-minute limit in SC-009 covers the time that collecting coverage adds to jobs that already run, plus the check itself. It does not count the duration of an integration or golden job that runs on a pull request only because of FR-021; that duration is accepted.
- Because the gated figure depends on integration and golden jobs, the coverage verdict arrives when the slowest of those jobs finishes.
- Tool choices are left to planning. The proposal recorded three suggestions for the Architect: one common coverage report format across all languages, a compiler-instrumentation-based tool for mc-service in place of the current one, and a dedicated coverage target per project.
- When mcm-app's unit tests were run on a clean checkout during measurement, 37 of 171 test files loaded only after a module path was supplied by hand. Planning should confirm whether CI loads all 171 without it, since a suite that fails to load would understate coverage.
- Possible follow-up, not part of this feature: have CI enforce the mapping from each acceptance scenario to a web test and a mobile flow. Today that mapping is the Platform Parity Table in a feature's task list and is checked by review only. A check could fail a feature whose table is missing, has an unresolved gap, has an N/A without a reason, or names a test that does not exist.

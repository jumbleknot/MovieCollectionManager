# Feature Specification: Proposal intake — proposals and specs from Claude Desktop, with or without the tool

**Feature Branch**: `108-proposal-intake`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "Make MCM accept proposals and specs from Claude Desktop's pdlc tool, passing its setup checks, while working fully without the tool. Source: docs/proposals/PRD-ProposalsInBacklog.md (copied from BELAY at cdaf325; its D2/G4 close-on-spec is superseded by BELAY feature 016's close-on-merge) plus BELAY docs/runbooks/pdlc.md, 'Hand off to a target repository (worked example: MCM)', items 1 to 10, in that order."

## Context

BELAY's `pdlc` server lets an author shape a feature proposal in Claude Desktop, file it as a backlog item, and
write and approve its spec there, before Claude Code plans and builds it. BELAY's runbook states what a target
repository must have for that to work. MCM has none of it yet: no proposal form, none of the six proposal and stage
labels, no stage verb, no stage hooks and no close-on-merge.

Three things set the shape of this feature:

- **The tool is optional.** Everything here must work with the server stopped: a proposal filed through the web
  form, picked up with `/speckit-specify` in Claude Code, planned, built and closed on merge.
- **Today's work is unchanged.** Filing an ordinary backlog item with today's form, listing ready work and running
  the spec-driven flow for a feature that did not come from a proposal behave exactly as they do now.
- **MCM is larger than BELAY.** BELAY's test suite is one kind (node:test) in one CI job. MCM has eight test kinds
  across six CI jobs, a non-blocking model-decision tier, and `nx affected` runs that skip projects. The counts and
  outcomes this feature reports must be right for all of them, and say when something did not run.

Reference material (read-only): BELAY at commit `cdaf325`, the files listed in its runbook's hand-off table.

### Decisions already made (2026-11-29)

| # | Decision |
|---|---|
| A1 | The proposal form is byte-identical to BELAY's master form. |
| A2 | The six new labels match BELAY's master label list exactly (names, colours, descriptions). |
| A3 | **Exception**: `status/bot-managed` keeps MCM's colour `#bfd4f2` and description "Another automation owns this — never edit". The tool's setup check compares label names only and does not require this label. Label setup stays create-only, so no existing label on the forge is edited. |
| A4 | Close on merge uses the run token first and the existing `CI_DIGEST_TOKEN` (already `write:issue`) on a 401 or 403. No new secret. |
| A5 | Each CI test job reports its own outcomes; every job that runs tests is in scope (see Clarifications). |
| A6 | The test counter's rule covers every MCM test kind (FR-030 to FR-038); the measurement log notes the method change. |
| A7 | The new hook skills are named `speckit-mcm-spec-stage` and `speckit-mcm-feature-dir`. |
| A8 | Delivered as two pull requests under this one spec: PR A `[Partial Feature]` (everything except the app-ci outcomes) and PR B `[Full Feature]` (outcomes reporting in the app-ci workflow), so an app-ci failure is never ambiguous. |
| A9 | Playwright outcomes are reported separately for the `@gate` and `@model-decision` tiers. |
| A10 | Projects that `nx affected` skips are reported as "not run (unaffected)", never as zero. |
| A11 | The two count tasks appear in a feature's task list only when its spec came from a proposal. |
| A12 | The closing count uses MCM's own counter. |
| A13 | The feature-numbering defect in Spec Kit's branch script (both forms) is fixed in this feature, not filed separately. |

## Clarifications

### Session 2026-11-29

- Q: Which CI jobs should post a test-outcomes comment on the proposal when its feature merges? → A: Every job that
  runs tests: guardrails (script tests, pytest), app-ci's unit jobs (`nx affected`, Rust unit), the integration jobs
  (Rust against live Mongo and Keycloak, dev-usage), and app-e2e (web Playwright and Maestro mobile).
- Q: If the stage step after `/speckit-specify` or `/speckit-plan` can't update the proposal's issue, should that
  command stop, or finish and warn? → A: Finish and warn: print a clear "stage not recorded" warning with the exact
  command to re-run; stop only when the Input line names two different proposals.
- Q: When a proposal's feature ships in more than one pull request, which merge should close the proposal? → A: By PR
  title convention: a proposal's feature PR ends `[Partial Feature]` or `[Full Feature]`; a `[Full Feature]` PR is
  opened only when every task is complete; only its merge closes the proposal; any earlier merge posts "partly
  merged".
- Q: How should the app-ci unit-test job report outcomes for a merge, given that its affected set is empty on a push
  to `main`? → A: Leave CI unchanged. This feature adds no test run anywhere; outcomes are read only from runs CI
  already makes on that commit, and a job that ran nothing on `main` reports "not run on main: tested in PR #<n>'s
  checks". The created-test count is a static count from git objects and runs no test either.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - File a proposal and have it picked up as a feature (Priority: P1)

An author files a feature proposal for MCM, either from Claude Desktop or through the forge's web form, and confirms
it as ready. A developer in Claude Code sees it in the ready listing, starts `/speckit-specify` from it, and the
proposal's issue records that its spec is in progress.

**Why this priority**: Proposal intake is the purpose of the feature. Without the form and labels nothing else has an
item to act on, and the web-form path is what makes the tool optional.

**Independent Test**: With the `pdlc` server stopped, file a proposal through the web form, mark it ready, list ready
work, run `/speckit-specify` with `Proposal #<n>` on its Input line, and check the issue's labels and comments.

**Acceptance Scenarios**:

1. **Given** the forge's "New issue" page, **When** an author opens it, **Then** both today's backlog-item form and
   the new proposal form are offered, and a proposal filed through it carries `type/proposal`,
   `status/proposal-draft` and one priority label.
2. **Given** a draft proposal, **When** the ready listing runs, **Then** the draft is not listed and is counted among
   the hidden items with its reason.
3. **Given** a proposal marked ready (`status/needs-spec`), **When** the ready listing runs, **Then** it is listed with
   the other ready work, in priority order.
4. **Given** a ready proposal, **When** `/speckit-specify` runs with `Proposal #<n>` on the spec's Input line, **Then**
   the issue gains a stage comment and `status/spec-in-progress`, and `status/needs-spec` is removed.
5. **Given** the tool's setup checks run against MCM after the merge and label setup, **Then** they report the form in
   step, no missing labels, the default branch protected and Spec Kit supported.

---

### User Story 2 - Pick up a spec approved in Claude Desktop and build it (Priority: P1)

An author writes, clarifies and approves a spec in Claude Desktop, which publishes it on a feature branch and moves
the proposal to ready-to-plan. A developer in Claude Code sees the branch and spec folder in the ready listing,
checks the branch out in a worktree and runs `/speckit-plan` without any fix-up. The proposal moves to
in-engineering.

**Why this priority**: This is the second pick-up the runbook requires, and the one that depends on MCM's Spec Kit
finding a feature folder on a branch it did not create.

**Independent Test**: Push a branch holding `specs/NNN-x/spec.md` whose Input line names an open proposal, post a
ready-to-plan stage comment on that proposal, list ready work, check the branch out in a fresh worktree, and run
`/speckit-plan`.

**Acceptance Scenarios**:

1. **Given** a proposal at ready-to-plan, **When** the ready listing runs, **Then** it is listed with the `branch:` and
   `spec:` read from its latest stage comment.
2. **Given** that branch checked out in a fresh worktree with no `.specify/feature.json`, **When** `/speckit-plan`
   runs, **Then** it finds the feature folder without being told where it is.
3. **Given** `/speckit-plan` has run, **Then** the issue carries `status/in-engineering` alone among the stage labels,
   with a stage comment, and the ready listing hides it as taken.
4. **Given** a proposal in engineering, **When** `/speckit-plan` runs again, **Then** nothing is posted twice and no
   label changes.

---

### User Story 3 - Close the proposal when its feature merges, with what it added (Priority: P1)

When a feature branch from a proposal merges into `main`, the proposal closes on its own, labelled
`status/merged`, with the number of tests the feature created. Each CI test job then adds the pass, fail, skip and
todo counts from the run it already makes on that commit.

**Why this priority**: The proposal must stay open until the feature exists (BELAY 016's correction of D2), and
closing by hand is what gets forgotten.

**Independent Test**: Merge a feature branch whose spec names an open proposal and check the issue: one closing
comment with the created count, `status/merged`, closed; then one outcomes comment per CI test job that ran.

**Acceptance Scenarios**:

1. **Given** a merge into `main` of a PR titled `[Full Feature]` whose spec's Input line names one open proposal,
   **When** the close-on-merge workflow runs, **Then** the issue gets a comment with the test declarations created (merge commit minus its parent, by
   kind), is relabelled `status/merged`, and is closed.
2. **Given** a `[Partial Feature]` merge for that proposal, **When** the workflow runs, **Then** it posts "partly
   merged: PR #<n>" and the proposal stays open at its stage.
3. **Given** a merge whose spec names no proposal, or that has no spec, **When** the workflow runs, **Then** it logs
   one line and succeeds without touching any issue.
4. **Given** the workflow is re-run for a merge already processed, **Then** nothing is posted twice.
5. **Given** a merge from a proposal, **When** each CI test job finishes on `main`, **Then** it posts that job's
   outcomes from its own run, and the comment says which targets did not run and why.
6. **Given** an outcomes report cannot be read, **Then** the comment says "unknown" with the reason and the job does
   not fail.

---

### User Story 4 - Everything that is not a proposal keeps working as today (Priority: P1)

A developer files a bug or chore with today's backlog-item form, lists ready work, and runs the full spec-driven flow
for a feature that did not come from a proposal. Nothing about that changes.

**Why this priority**: Most of MCM's work is not proposals. A regression here costs more than the feature gains.

**Independent Test**: Run the ready listing, setup and form validation on a backlog with no proposals and compare to
today; run `/speckit-specify`, `/speckit-plan` and `/speckit-tasks` for a feature with no `Proposal #` on its Input
line and check that no issue is touched and no count task appears.

**Acceptance Scenarios**:

1. **Given** a backlog with no proposal items, **When** the ready listing runs, **Then** it returns the same items in
   the same order as before this feature.
2. **Given** a spec with no `Proposal #<n>` on its Input line, **When** the stage hooks run, **Then** each says the spec
   is not from a proposal and changes nothing.
3. **Given** a feature not from a proposal, **When** its task list is generated, **Then** it contains no count tasks.
4. **Given** today's backlog-item form, **Then** it is unchanged and still passes form validation.

---

### User Story 5 - Test counts that are right for every MCM test kind (Priority: P2)

The created-test count on a closed proposal, and the measurement log, count tests the same way for every kind of test
MCM has, and fix the two places the current counter is wrong.

**Why this priority**: A wrong count is worse than none, since it reads as fact. It matters only once close-on-merge
exists, so it ranks after the flow itself.

**Independent Test**: Run the counter on fixtures of each kind, and on commit `c514f05b`, and compare to the expected
numbers.

**Acceptance Scenarios**:

1. **Given** a fixture for each kind, **When** the counter runs, **Then** each kind's count matches the rule in
   FR-030 to FR-038.
2. **Given** commit `c514f05b`, **When** the counter runs, **Then** the total is 6231 (6184 before this feature; first written 6165, corrected in T050) and the
   per-kind counts explain the difference.
3. **Given** any existing flag, output or field of the counter, **Then** it is still present with the same meaning.

---

### User Story 6 - New feature numbers are not thrown by item branches (Priority: P2)

When a feature branch is created, by `/speckit-specify` in Claude Code or by the tool's spec start, its number is
the next feature number after `specs/` and the existing feature branches, not after a backlog item's number.

**Why this priority**: Measured while starting this feature on 2026-11-29: the branch script proposed `1130` because a
branch named `chore/1129-security-cadence` existed. MCM names item branches `<type>/<item>-<slug>` routinely. The tool
runs this same script to name a spec started from Claude Desktop, so the wrong number would also reach the spec
folder it creates.

**Independent Test**: With an `chore/1129-x` branch present and `specs/107-*` the highest folder, run the branch
script in both its forms and check the number proposed.

**Acceptance Scenarios**:

1. **Given** `specs/107-*` is the highest folder and `chore/1129-x` exists, **When** a new feature branch is created,
   **Then** it is numbered 108.

---

### Edge Cases

- A spec's Input line names a closed issue or one that is not a proposal: the stage verb refuses, and the hook warns
  "stage not recorded" without blocking Spec Kit (FR-013a). Two different proposals: the hook stops and asks which.
- A stage move outside the stage table (for example draft to in-engineering): refused, nothing posted.
- The stage comment posts but the label change fails: re-running completes the change without a second comment.
- An issue somehow carries two stage labels: the verb reports it and leaves exactly one when it completes.
- A proposal's latest stage comment has no readable trailer: the ready listing lists it without branch and spec, and
  warns.
- A spec folder exists on a branch whose name does not match the folder: the before-plan hook uses the spec folder
  on the branch, and says when there is more than one.
- A proposal's PR is merged without a `[Partial Feature]` or `[Full Feature]` suffix: treated as partial; the
  comment names the missing suffix and the proposal stays open.
- Two `[Full Feature]` PRs for the same spec: the first closes the proposal; the second finds it closed and does
  nothing.
- The run token cannot comment or close: the workflow uses `CI_DIGEST_TOKEN`; with neither able to, it fails loudly
  naming the missing permission, without touching other issues.
- A later push to `main` cancels a run mid-way: an outcomes comment that still posts says the run was cancelled and
  the counts may be partial.
- A test job ran on a commit that did not merge a proposal: no comment is posted.
- `nx affected` runs no project of a kind: that kind is "not run (unaffected)", never 0.
- A `@model-decision` failure appears in its own row and is never added to the gate tier's failures.
- The merge commit or its parent cannot be counted: the closing comment says "unknown" with the reason, and the
  proposal still closes.
- The `pdlc` server is never installed: every path above works.

## Requirements *(mandatory)*

### Functional Requirements

**The form (runbook item 1)**

- **FR-001**: The repository MUST offer a proposal form, byte-identical to BELAY's master form at `cdaf325`, beside the
  unchanged backlog-item form.
- **FR-002**: Form validation MUST check both forms, and a guard MUST fail when the proposal form differs from the
  copied master by a single byte.

**The labels (item 2)**

- **FR-003**: The backlog tool's label set MUST include `type/proposal`, `status/proposal-draft`,
  `status/spec-in-progress`, `status/ready-to-plan`, `status/in-engineering` and `status/merged`, with the master's
  colours and descriptions.
- **FR-004**: `status/bot-managed` MUST keep MCM's colour and description (A3); a test MUST pin that exception so it is
  deliberate, not drift.
- **FR-005**: A filter naming a label not in the set MUST still be refused locally, so an unknown name never returns
  the unfiltered list.
- **FR-006**: Label setup MUST remain create-only: it creates missing labels and never edits an existing one.

**The ready listing (item 3)**

- **FR-007**: The ready listing MUST list ready proposals (`status/needs-spec`) and ready-to-plan specs, the latter with
  the `branch:` and `spec:` from the latest stage comment.
- **FR-008**: It MUST hide drafts, specs in progress and items in engineering, as well as bot-managed items, and report
  how many it hid and why.
- **FR-009**: For items that are not proposals, its result MUST be the same as today's, in the same order.

**The stage verb and hooks (item 4)**

- **FR-010**: The backlog tool MUST have a stage verb equal to BELAY's: it posts the stage comment with its trailer
  first and changes the label second, refuses any move outside the stage table, and is idempotent.
- **FR-011**: The trailer grammar and stage table MUST come from BELAY's fixtures, copied unchanged, and be tested
  against them.
- **FR-012**: A mandatory hook after `/speckit-specify` MUST move the named proposal to spec-in-progress, and one after
  `/speckit-plan` to in-engineering, each reading `Proposal #<n>` from the spec's Input line.
- **FR-013**: Both hooks MUST do nothing, and say so, when the Input line names no proposal.
- **FR-013a**: When a hook cannot record the stage (no credential, permission refused, forge unreachable, the issue
  is not an open proposal, or the move is refused), the Spec Kit command MUST still finish, and the hook MUST print a
  "stage not recorded" warning naming the reason and the exact command to re-run. The hook stops the command only when
  the Input line names two different proposals, and then asks which one.
- **FR-014**: A hook before `/speckit-plan` MUST record the feature folder for Spec Kit 1.4.2 when the branch was
  checked out rather than created by Spec Kit.
- **FR-015**: The new hook skills MUST be registered with MCM's Spec Kit override gate, and that gate MUST pass.

**Close on merge (item 5)**

- **FR-016**: On every push to `main`, a workflow MUST find the merged pull request, find its spec folder by the
  feature number leading its branch name (`NNN-…`, so several branches of one feature map to one spec), and read the
  one proposal that spec's Input line names. When that proposal is open and the PR's title ends `[Full Feature]`, it
  MUST comment with the created-test count, label the issue `status/merged` and close it.
- **FR-016a**: When the PR's title ends `[Partial Feature]`, or has neither suffix, the workflow MUST post a one-line
  "partly merged: PR #<n>" comment (naming the missing suffix when there is none) and leave the proposal open at its
  current stage.
- **FR-016b**: The PR tool MUST refuse to open a PR titled `[Full Feature]` while the spec's `tasks.md` has an
  unchecked task that must be done before the PR exists, naming the first one. Not checked: the task that opens the
  PR itself (its description starts **Open the PR**) and tasks marked `(after merge)`. PRs whose spec names no
  proposal need no suffix.
- **FR-017**: The workflow MUST NOT be a required check, MUST run no test, and MUST NOT fail a merge in any way.
- **FR-018**: It MUST use the run token first and `CI_DIGEST_TOKEN` only on a 401 or 403 (A4), and MUST publish a
  failure digest like every MCM job.
- **FR-019**: It MUST be idempotent and re-runnable for a given merge commit.

**The suite outcomes (item 6)**

- **FR-020**: Each CI test job MUST take its outcomes from its own run: its runner's built-in report where the runner
  has one, otherwise the step log CI already writes. No new dependency or toolchain.
- **FR-021**: On a push to `main` that merged a proposal, each test job MUST post its passed, failed, skipped and todo
  counts as its last-but-one step, and MUST never fail its job doing so. The jobs in scope are every job that runs
  tests: guardrails' script-test and pytest jobs; app-ci's `nx affected` and Rust unit jobs; its integration jobs
  (Rust against live Mongo and Keycloak, and dev-usage); and app-e2e, for both web Playwright and the Maestro mobile
  flows.
- **FR-022**: The list of reported targets MUST live in one config file, and a guard MUST fail when it disagrees with
  the CI test steps.
- **FR-023**: Playwright outcomes MUST be reported separately for the `@gate` and `@model-decision` tiers.
- **FR-024**: A target that did not run (unaffected, skipped by a change filter, or cancelled) MUST be reported as not
  run, with the reason, never as zero. A job whose `main` run executes nothing (app-ci's `nx affected` job) reports
  "not run on main: tested in PR #<n>'s checks".
- **FR-024a**: This feature MUST NOT add a test run, a second invocation of an existing run, or a change to which
  tests run, in any CI job. Outcomes come only from the runs CI already makes.
- **FR-025**: The app-ci part of the outcomes MUST ship in its own pull request (A8).

**The count tasks (item 7)**

- **FR-026**: The tasks-template override MUST gain BELAY's two count tasks (test baseline first, test count second to
  last), emitted only when the spec's Input line names a proposal (A11).
- **FR-027**: The count verb MUST warn and continue when there is no open proposal to post to.

**Docs (item 8)**

- **FR-028**: The backlog runbook MUST describe the labels, stages, proposal form, both pick-ups and close on merge;
  the lifecycle page MUST describe where Stage 1 now lives; and every wiki page summarising a changed source MUST be
  refreshed in the same pull request.

**Independence (item 10)**

- **FR-029**: Nothing in MCM may call, require or check for the `pdlc` server, and a guard test MUST prove it.

**The counting rule (A6, A12)**

- **FR-030**: node:test: each `test(`, `it(`, `t.test(` and `await t.test(`, with their `.skip`, `.todo` and `.only`
  forms, counts one.
- **FR-031**: Jest: each `it(` and `test(`, with `.skip`, `.only` and `.todo`, counts one; an `it.each` or `test.each`
  counts one even when its table spans several lines.
- **FR-032**: Playwright: each `test(` counts one; `test.skip`, `test.fixme` and `test.fail` count only when their first
  argument is a title string; `test.describe`, `test.step` and hooks never count.
- **FR-033**: pytest: each `def test_` or `async def test_` at any indent counts one; parametrisation does not multiply.
- **FR-034**: Rust: each `#[test]` or `#[<path>::test` attribute counts one.
- **FR-035**: Maestro: each flow file with an `appId:` header and a name not starting with `_` counts one.
- **FR-036**: Rego: each `test_` rule counts one, and `*_test.rego` files are classed as test files.
- **FR-037**: Shell: each `*.test.sh` harness counts one.
- **FR-038**: Every existing counter flag, output and field MUST keep its meaning; per-kind counts are added beside
  them, the total row stays, and the measurement log records the method change.
- **FR-039**: The closing comment's created count MUST come from this counter, by kind, at the merge commit and its
  first parent, read from git objects.

**Feature numbering (User Story 6)**

- **FR-040**: The branch script, in both its forms, MUST number a new feature after the `specs/` folders and the
  existing feature branches only, ignoring `<type>/<item>-<slug>` item branches. It is fixed in this feature, as a
  local edit of the vendored script registered with MCM's Spec Kit override gate so it survives an upgrade (A13).

### Key Entities

- **Proposal**: a backlog issue labelled `type/proposal`, titled `Proposal: <feature name>`, with one priority label
  and exactly one status or stage label at a time.
- **Stage**: one of draft, ready, spec-in-progress, ready-to-plan, in-engineering, merged; moves only along BELAY's
  stage table.
- **Stage comment**: an issue comment whose last line is a machine-readable trailer naming the stage, branch and
  spec folder.
- **Spec link**: the `Proposal #<n>` on a spec's Input line, the only link from a feature to its proposal.
- **Test count**: test declarations by kind at one commit, by the counting rule.
- **Outcomes report**: one job's results from its own run: passed, failed, skipped, todo per target, or not run with
  the reason.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The tool's setup check reports MCM ready (form in step, no missing labels, default branch protected) and
  its Spec Kit check reports supported, on the first try after the merge and one label setup run.
- **SC-002**: With the server stopped, a proposal filed through the web form goes from draft to closed at merge using
  only the web form and Claude Code, with no manual label edit beyond the author marking the proposal ready.
- **SC-003**: For a backlog with no proposals, the ready listing's output is identical to today's, and a feature not
  from a proposal touches no issue and gets no count tasks.
- **SC-004**: The proposal's timeline shows each stage in turn, never two stage labels at once, and it closes only
  when the merge lands, with `status/merged`.
- **SC-005**: A branch published from Claude Desktop plans in Claude Code with zero manual steps beyond checkout.
- **SC-006**: The closing comment's created count equals the counter run by hand at the merge commit and its parent;
  each job's outcomes comment matches that job's CI test log, per target; and CI ran the tests once.
- **SC-007**: On commit `c514f05b`, the counter reports 6231 test declarations, and every count it reported before this
  feature is unchanged except the corrected kinds.
- **SC-008**: No merge to `main` is blocked, delayed or turned red by close-on-merge or outcomes reporting.

## Assumptions

- BELAY features 014 and 016 have merged and the `pdlc` server is 0.2.4 or later, so the master form, labels and
  trailer at `cdaf325` are final.
- `main` is protected and Spec Kit 1.4.2 is initialised in MCM (confirmed 2026-11-29).
- The forge's run token may or may not be able to comment on and close issues (MCM's earlier measurement says not;
  BELAY's later one, on the same host, says it can); this is measured once during the feature, and the fallback
  covers both.
- The operator runs label setup once after PR A merges; the labels do not exist on the forge before then.
- When BELAY's form, labels, trailer or stage table change, MCM's copies are refreshed by hand in a pull request,
  as BELAY's runbook describes.
- PR B (app-ci outcomes) merges after PR A, and until it does only the guardrails jobs post outcomes.
- A ready proposal is picked up in Claude Code by starting `/speckit-specify` with `Proposal #<n>: <title>` followed
  by its body, as in BELAY; the ready listing shows that command for each ready proposal.
- Outcomes comments are posted for any merge from a proposal's feature, `[Partial Feature]` or `[Full Feature]`, so
  each partial merge's test results are on record.

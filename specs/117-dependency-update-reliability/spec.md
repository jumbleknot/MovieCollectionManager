# Feature Specification: Dependency update reliability

**Feature Branch**: `117-dependency-update-reliability`

**Created**: 2026-12-13

**Status**: Draft

**Input**: User description: "Proposal #1248: Proposal: Dependency update reliability"

## Context

Keeping this repository's dependencies current is slow and unreliable. The catch-up of 2026-12-11 to
2026-12-13 took about 48 hours for 24 merged pull requests (16 from the dependency bot, 8 written by
hand), 8 bot pull requests closed unmerged, 11 production deploys, 11 hand-started bot runs and five
session context resets. Most of the elapsed time was waiting for CI. Most of the hands-on work went to
problems that blocked many pull requests at once, not to individual upgrades.

What went wrong, as measured in that catch-up:

- **Breakage that affects every pull request was first seen on the bot's pull requests, not on
  main.** All six pull requests from the weekly run failed for one shared reason (four new advisories
  in the agent's dependencies), and an override with no upper bound let a lockfile refresh pull in a
  breaking major. Every upgrade looked broken until the common cause was traced.
- **Some update pull requests are red by design.** Five tool version bumps changed only the version
  and left the checksum behind, so the checksum guard failed as intended (item #1127). Each such batch
  needed a hand-made pull request, and one guarded tool is not covered by the checksum refresh at all.
- **CI throughput was the biggest cost.** There is one runner and every pull request runs the full
  pipeline. Each merge cancels the main run in progress, and each lockfile pull request conflicted
  after the merge before it, costing another bot run and another full CI pass.
- **The weekly window builds a backlog.** Routine updates are only created in the weekly window. When
  that run's pull requests all fail, the waiting list grows and has to be cleared by hand in batches.
- **Results not caused by the change under test blocked deploys.** A mobile assistant flow that
  depends on model and movie-database answers failed on main, turned main red and blocked the deploy,
  although the change was not the cause.
- **The helpers used to work through a batch were throwaway.** Merge-when-green, wait-for-deploy and
  dashboard helpers were rewritten from scratch during the session, broke twice, and one reported
  success when it had merged nothing.
- **The shared failure went unnoticed for weeks.** It was found during the catch-up, not in the week
  it started.
- **Almost every step was started by hand.** Ticking the dashboard, starting bot runs, rebasing after
  each merge, merging when green and watching each deploy were all done by a person or a session
  acting for one.

The value sought: a weekly batch of routine updates is cleared the same day it is created, with no
hands-on work in a normal week; an update pull request is red only when the update itself is the
problem; repo-wide breakage is visible on main before the weekly update run; and less of the single
runner's time goes to CI passes that add no information.

## Clarifications

### Session 2026-12-13

- Q: May pull requests that change only CI tooling skip the app end-to-end tests? → A: No. Every pull
  request keeps running the full pipeline as today; runner savings come from grouping and merge order
  only, and no merge gate changes.
- Q: When the daily check on main finds a new advisory in a dependency already in use, what should the
  failure do beyond being visible? → A: The check fails and a backlog item is filed; merges and
  deploys of unrelated work continue.
- Q: When should the non-blocking (model-dependent) mobile assistant flows run? → A: At the same
  points as the non-blocking web assistant tests, so one rule covers both.
- Q: Is a daily repo-wide check enough ahead of the weekly update run? → A: No. Besides running daily,
  it must also complete just before each weekly update run, because breakage can appear in the 24
  hours before the window.
- Q: Which update pull requests may merge on their own once all required checks pass? → A: The CI tool
  pin group, the patch and minor group, the lockfile refresh, and patch or minor security fixes, as
  named by a written policy. Major upgrades never.
- Q: Automatic merges deploy to production unattended; when may they happen? → A: At any time.
- Q: What should happen automatically when a weekly batch's pull requests fail? → A: Failures not
  caused by the change are retried; a pull request that conflicts after an earlier merge is rebased;
  and once a shared cause is fixed, waiting updates are re-requested, all without a person starting
  it.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Tool version updates arrive complete (Priority: P1)

The Engineer opens a pull request the dependency bot raised for a pinned tool. The pull request
already carries the matching checksum change, so the checksum guard passes and it can merge without
anyone writing a follow-up pull request by hand.

**Why this priority**: It removes a whole class of pull requests that are red by design, and it was
the highest-payoff change identified in the catch-up (item #1127).

**Independent Test**: Take one tool version bump raised by the bot for a checksum-guarded tool and
confirm it passes the checksum guard with no human-authored commit or pull request.

**Acceptance Scenarios**:

1. **Given** a checksum-guarded tool has a newer version, **When** the bot raises its update,
   **Then** the update contains both the new version and its matching checksum, and the checksum guard
   passes.
2. **Given** the list of tools the checksum guard covers, **When** it is compared with the list of
   tools whose checksums are refreshed automatically, **Then** the two lists are the same.
3. **Given** a tool is added to the checksum guard later, **When** it is not also covered by the
   automatic refresh, **Then** a check fails and names the tool.
4. **Given** a checksum for the new version cannot be obtained, **When** the bot raises the update,
   **Then** the update is visibly incomplete and fails the guard, and no wrong or stale checksum is
   written.

---

### User Story 2 - Repo-wide breakage shows on main first (Priority: P1)

A new security advisory is published against a dependency the app or the agent already uses, or an
override is written with no upper bound. The Engineer learns of it from a failed check on main within
a day, and always before the weekly update run starts, not from a set of unrelated update pull
requests all turning red.

**Why this priority**: In the catch-up every upgrade looked broken until one shared cause was traced.
Seeing the cause on main first is what makes each update pull request's result mean something.

**Independent Test**: With no update pull request open, confirm that an advisory newly applying to a
dependency in use fails a scheduled check on main within 1 day of publication; that the check has
completed within the hour before a weekly update run starts; and that a change introducing an override
without an upper bound cannot merge.

**Acceptance Scenarios**:

1. **Given** an advisory is published against a dependency of the app or the agent, **When** the
   scheduled check on main next runs, **Then** it fails within 1 day of publication and names the
   dependency and the advisory.
2. **Given** that failure, **When** no update pull request is open, **Then** the failure is still
   visible without anyone opening a pull request.
3. **Given** an advisory is already accepted as a time-boxed risk, **When** the scheduled check runs,
   **Then** it does not fail for that advisory until the acceptance expires.
4. **Given** a change adds or edits a dependency override with no upper bound, **When** its checks
   run, **Then** a check fails before merge and names the override.
5. **Given** the existing overrides, **When** this feature is delivered, **Then** every one of them
   has an upper bound or a written, reviewed reason why it cannot.
6. **Given** the scheduled check fails for a new advisory, **When** it finishes, **Then** one backlog
   item exists for that advisory, and merges and deploys of unrelated work are not blocked by it.
7. **Given** the scheduled check fails again for an advisory that already has an open backlog item,
   **When** it finishes, **Then** no duplicate item is filed.
8. **Given** the weekly update run is about to start, **When** it starts, **Then** the repo-wide check
   has completed on the current main within the hour before, and its result is known.
9. **Given** that pre-window check failed, **When** the weekly update run creates its pull requests,
   **Then** the run still proceeds and the weekly report names the shared cause up front.

---

### User Story 3 - Fewer update pull requests through the one runner (Priority: P2)

The weekly run creates a small number of routine update pull requests instead of one per package. They
merge in turn, and the lockfile refresh comes last, so the earlier ones do not need a further bot run
and CI pass just to resolve a conflict with it.

**Why this priority**: CI throughput on the single runner was the biggest elapsed-time cost. It ranks
below Stories 1 and 2 because grouping only pays off once the grouped pull requests are not red for
shared or by-design reasons.

**Independent Test**: Count the routine update pull requests one weekly run creates, and confirm that
merging them in the intended order needs no rebase caused by the lockfile refresh.

**Acceptance Scenarios**:

1. **Given** a normal weekly run, **When** it completes, **Then** it has created at most 5 routine
   update pull requests, not counting security fixes and major upgrades.
2. **Given** several pinned CI tools have newer versions, **When** the weekly run completes, **Then**
   they arrive together in one pull request.
3. **Given** several patch and minor updates are available, **When** the weekly run completes,
   **Then** they arrive together in one pull request.
4. **Given** the week's routine pull requests and the lockfile refresh, **When** they are merged in
   the intended order, **Then** the lockfile refresh is last and no other routine pull request needed
   a rebase because of it.
5. **Given** one member of a grouped pull request breaks the build, **When** the Engineer reads the
   failure, **Then** the member responsible can be identified and held back so the rest can merge.
6. **Given** a pull request that changes only CI tooling, **When** its checks run, **Then** it runs
   the same full pipeline as any other pull request.

---

### User Story 4 - Model-dependent mobile flows do not block (Priority: P2)

A mobile assistant flow fails because the model or the movie database answered differently on this
run. The pull request can still merge and main can still deploy. The flow keeps running, and its
result stays visible so a real regression is not hidden.

**Why this priority**: One varying answer turned main red and blocked a deploy during the catch-up.
The web assistant tests already separate what may block a merge from what runs without blocking; the
mobile flows do not.

**Independent Test**: Make a model-dependent mobile flow fail on otherwise unchanged code and confirm
the merge and the deploy proceed while the failure is reported.

**Acceptance Scenarios**:

1. **Given** the mobile assistant flows, **When** they are classified, **Then** every flow is either
   merge-blocking or non-blocking, and none is in both groups or in neither.
2. **Given** a non-blocking mobile flow fails, **When** the pipeline finishes, **Then** the merge is
   not blocked, main is not marked failed for that reason, and the deploy proceeds.
3. **Given** a non-blocking mobile flow fails, **When** someone looks at the run, **Then** the failure
   and the counts are visible without re-running anything.
4. **Given** a merge-blocking mobile flow fails, **When** the pipeline finishes, **Then** the merge is
   blocked as it is today.
5. **Given** the non-blocking flows have not run for longer than their expected interval, **When**
   that is checked, **Then** it is reported as stale rather than silently absent.
6. **Given** the non-blocking web assistant tests run at certain points, **When** the non-blocking
   mobile flows are scheduled, **Then** they run at those same points.

---

### User Story 5 - Eligible updates merge themselves (Priority: P2)

An update pull request that the written policy names merges on its own once every required check has
passed, and then deploys, with no action from the Engineer. The Engineer and the Scrum Master can see
afterwards what merged and how its deploy went, and a person can pause it at any moment.

**Why this priority**: Merging when green and watching the deploy were most of the hands-on steps in
the catch-up. It ranks below Stories 1 and 2 because automatic merging is only safe once a red pull
request means the update itself is the problem.

**Independent Test**: Raise an eligible update whose checks all pass and confirm it merges and deploys
with no human action; raise a major upgrade whose checks all pass and confirm it does not merge.

**Acceptance Scenarios**:

1. **Given** an update pull request the policy names as eligible, **When** every required check has
   passed, **Then** it merges without any human action, at whatever time that happens.
2. **Given** an eligible pull request with a failed or missing required check, **When** automatic
   merging evaluates it, **Then** it is not merged.
3. **Given** a major upgrade, or any pull request the policy does not name, **When** all its checks
   pass, **Then** it is not merged automatically.
4. **Given** several eligible pull requests are ready, **When** they merge automatically, **Then**
   they merge in the intended order and the lockfile refresh is last.
5. **Given** a pull request changes the policy itself, **When** its checks pass, **Then** it is not
   merged automatically.
6. **Given** an automatic merge has happened, **When** the Engineer or Scrum Master looks, **Then**
   the merge and the outcome of its deploy are recorded and visible.
7. **Given** the deploy that follows an automatic merge fails, **When** the failure is detected,
   **Then** no further automatic merge happens until a deploy has succeeded again, and the failure is
   reported.
8. **Given** a person pauses automatic merging, **When** eligible pull requests go green, **Then**
   none merges until a person resumes it.

---

### User Story 6 - A failed batch recovers by itself (Priority: P2)

A weekly batch hits trouble that is not a real problem with any update: a download is cut off, a pull
request conflicts after the one before it merged, or every pull request failed for a shared cause that
has since been fixed on main. The batch gets going again without the Engineer ticking the dashboard or
starting bot runs. What needs judgement still comes to a person.

**Why this priority**: The catch-up needed 11 hand-started bot runs and three hand-ticked batches. It
ranks with Story 5 because the two together are what take a normal week to zero hands-on work.

**Independent Test**: Interrupt a download during a pull request's run, cause a conflict by merging an
earlier pull request, and fix a shared cause on main while updates are waiting; confirm each recovers
with no hand-started action.

**Acceptance Scenarios**:

1. **Given** a pull request's run fails for a reason not caused by the change, **When** the failure is
   detected, **Then** the run is retried automatically, once.
2. **Given** the retry also fails, **When** it finishes, **Then** the pull request stays red, is not
   retried again automatically, and is reported.
3. **Given** a pull request's run fails because of the change itself, **When** the failure is
   detected, **Then** it is not retried automatically.
4. **Given** a pull request conflicts after an earlier merge, **When** the conflict is detected,
   **Then** it is rebased without a hand-started bot run.
5. **Given** updates are waiting because a shared cause failed the batch, **When** that cause is fixed
   on main, **Then** the waiting updates are re-requested and rebased without anyone ticking the
   dashboard.
6. **Given** a shared failure has no fix yet, **When** the batch is evaluated, **Then** nothing is
   retried in a loop, and tracing the cause, accepting a risk or changing a hold rule is left to a
   person.

---

### User Story 7 - Permanent, honest batch helpers (Priority: P3)

The steps of clearing a batch exist as permanent helpers in the repository: select waiting updates on
the bot's dashboard, merge a pull request when it is green, and wait for a deploy to finish. The
automation in Stories 5 and 6 uses them, and the Engineer, working with the coding agent, can run them
by hand. Each helper reports failure when it fails.

**Why this priority**: The throwaway versions broke twice and one reported success after merging
nothing. They are the building blocks of Stories 5 and 6 and are ranked lower only because their value
arrives through those stories.

**Independent Test**: Run each helper against a case where it cannot do its job (nothing to merge, a
failed deploy) and confirm it exits with a failure and says why.

**Acceptance Scenarios**:

1. **Given** the merge helper is asked to merge and merges nothing, **When** it exits, **Then** it
   exits with a failure and states that nothing was merged.
2. **Given** the deploy helper is waiting and the deploy fails, **When** it exits, **Then** it exits
   with a failure; **and given** the deploy succeeds, **Then** it exits with success.
3. **Given** harmless variation in the pipeline's output formatting, **When** the deploy helper reads
   it, **Then** it does not report a failure that did not happen.
4. **Given** a helper's wait runs out with nothing failed, **When** it exits, **Then** it reports a
   timeout, distinct from both success and failure.
5. **Given** the helpers, **When** the repository's tests run, **Then** each helper's success, failure
   and timeout outcomes are covered by tests.

---

### User Story 8 - A shared failure is noticed in the week it starts (Priority: P3)

After the weekly run, the Scrum Master or the Engineer reads the existing weekly dependency-health
report and sees at once whether the week's update pull requests are failing for one shared reason, and
what merged by itself, so anything stuck is dealt with that week instead of during a catch-up weeks
later.

**Why this priority**: It is the cheapest change and mostly a habit, and Story 2 already removes the
most damaging case. It still closes the gap that let the backlog build for weeks.

**Independent Test**: In a week where all update pull requests fail the same check, confirm the weekly
report says so.

**Acceptance Scenarios**:

1. **Given** all or most of the week's update pull requests fail the same check, **When** the weekly
   report is published, **Then** it states that they share a failure and names the check.
2. **Given** updates are waiting because earlier runs failed, **When** the weekly report is published,
   **Then** it shows how many are waiting and whether that number grew since the previous week.
3. **Given** the weekly report, **When** the weekly triage step is carried out, **Then** the step is
   written down, takes about 15 minutes, and says what to do when a shared failure is reported.
4. **Given** pull requests merged automatically during the week, **When** the weekly report is
   published, **Then** it lists them with their deploy outcomes, and says whether automatic merging is
   paused or stopped.

---

### Edge Cases

- A checksum for a new tool version cannot be fetched, or the published checksum changes after
  release: the update must fail visibly, never carry a guessed or stale checksum.
- An advisory is published with no fixed version available: the check on main still fails until the
  risk is fixed or accepted through the existing time-boxed acceptance.
- The advisory source is unreachable when the scheduled check runs: the run is reported as unable to
  check, not as a pass.
- The same advisory is found on consecutive days: one backlog item, not one per run.
- The pre-window check is still running, or could not run, when the weekly window opens: the weekly
  report says the result was not available, and does not present it as a pass.
- A week has more than 5 routine updates' worth of exceptions: the cap applies to a normal week, and
  the report shows when it is exceeded and why.
- A security fix arrives outside the weekly window: it is still raised promptly and is not held back
  to join a group.
- An eligible pull request goes green while another automatic merge's deploy is still in progress: it
  waits for that deploy's outcome before merging.
- A person pushes a commit to an eligible pull request: it merges automatically only once the checks
  on the new commit have all passed.
- Automatic merging is paused or stopped for a long time: the weekly report keeps saying so.
- A failure cannot be told apart as caused by the change or not: it is treated as caused by the
  change and is not retried automatically.
- The non-blocking mobile flows go red and stay red: that must be visible as a standing failure, not
  normalised.
- A helper is interrupted mid-batch: running it again must not merge anything twice or report a
  success it did not achieve.
- A merge lands while main's previous run is still in progress: the helpers must report the outcome of
  the run that actually deploys.

## Requirements *(mandatory)*

### Functional Requirements

**Complete tool updates (Story 1)**

- **FR-001**: An update the dependency bot raises for a checksum-guarded tool MUST include the
  checksum that matches the new version.
- **FR-002**: Every tool the checksum guard covers MUST also be covered by the automatic checksum
  refresh, including the one tool that is not covered today.
- **FR-003**: A check MUST fail, naming the tool, when a tool is covered by the checksum guard but not
  by the automatic refresh.
- **FR-004**: When a matching checksum cannot be obtained, the update MUST fail the guard visibly and
  MUST NOT carry a stale or unverified checksum.

**Breakage visible on main (Story 2)**

- **FR-005**: A scheduled check on main MUST detect advisories newly applying to the dependencies of
  the app and of the agent, without depending on any update pull request being open.
- **FR-006**: That check MUST run often enough that a newly published advisory fails it within 1 day.
- **FR-007**: Its failure MUST name the dependency and the advisory, MUST be visible where failures on
  main are already seen, and MUST result in exactly one open backlog item per advisory. It MUST NOT
  block merges or deploys of unrelated work.
- **FR-008**: The check MUST honour the existing time-boxed risk acceptances and MUST report "unable
  to check" as distinct from a pass.
- **FR-009**: A check MUST fail before merge when a dependency override has no upper bound, naming the
  override.
- **FR-010**: Every existing override MUST have an upper bound, or a written reason recorded where the
  check can read it.
- **FR-028**: Besides running daily, the repo-wide check MUST complete on the current main within 1
  hour before each weekly update run. If it fails, the weekly run MUST still create its pull requests
  and the weekly report MUST name the shared cause up front.

**Fewer pull requests through the runner (Story 3)**

- **FR-011**: Updates to pinned CI tools MUST be raised together as one pull request per weekly run.
- **FR-012**: Routine patch and minor updates MUST be raised together as one pull request per weekly
  run.
- **FR-013**: Security fixes and major upgrades MUST remain separate from those groups and MUST NOT be
  delayed by them.
- **FR-014**: The intended merge order MUST place the lockfile refresh last, and that order MUST be
  written down where the Engineer, the helpers and automatic merging use it.
- **FR-015**: Every pull request, including one that changes only CI tooling, MUST keep running the
  full pipeline as today. This feature MUST NOT reduce what any pull request runs before merge.

**Mobile flows that do not block (Story 4)**

- **FR-016**: Every mobile assistant flow MUST carry an explicit classification as merge-blocking or
  non-blocking, using the same rule the web assistant tests already follow.
- **FR-017**: A failure in a non-blocking mobile flow MUST NOT block a merge, mark main as failed, or
  stop a deploy.
- **FR-018**: Non-blocking mobile flows MUST keep running at the same points as the non-blocking web
  assistant tests, MUST publish their results where the other test results are read, and MUST be
  detectable as stale when they stop running.

**Automatic merging (Story 5)**

- **FR-029**: A written, reviewed policy MUST state which update pull requests may merge
  automatically. Initially these are: the CI tool pin group, the patch and minor group, the lockfile
  refresh, and patch or minor security fixes. Major upgrades MUST never merge automatically.
- **FR-030**: An eligible pull request MUST merge automatically only when every required check has
  passed on its latest commit; a failed or missing required check MUST prevent the merge. No required
  check is removed or relaxed for it.
- **FR-031**: Automatic merges MUST follow the intended order, with the lockfile refresh last, and MAY
  happen at any time.
- **FR-032**: A pull request that changes the policy itself MUST never merge automatically.
- **FR-033**: Every automatic merge and the outcome of its deploy MUST be recorded where the Engineer
  and the Scrum Master can see it.
- **FR-034**: When a deploy that follows an automatic merge fails, further automatic merges MUST stop
  until a deploy has succeeded again, and the failure MUST be reported.
- **FR-035**: A person MUST be able to pause and resume automatic merging with one action.

**Self-recovery of a failed batch (Story 6)**

- **FR-036**: A failed run whose failure was not caused by the change (for example an interrupted
  download) MUST be retried automatically, once. After that the pull request MUST stay red and be
  reported. A failure that cannot be classified MUST be treated as caused by the change.
- **FR-037**: A pull request that conflicts after an earlier merge MUST be rebased without a
  hand-started bot run.
- **FR-038**: Once a shared cause is fixed on main, the updates left waiting MUST be re-requested and
  rebased without anyone selecting them on the dashboard.
- **FR-039**: Tracing a shared failure, accepting a risk and changing a hold rule MUST remain actions
  a person takes; nothing in this feature does them automatically.

**Batch helpers (Story 7)**

- **FR-019**: The repository MUST provide permanent helpers to select waiting updates on the bot's
  dashboard, to merge a pull request once its required checks pass, and to wait for a deploy to
  finish, usable both by the automation and by a person.
- **FR-020**: Each helper MUST exit with a failure when it did not achieve its outcome, MUST
  distinguish a timeout from a failure, and MUST say which occurred.
- **FR-021**: Each helper MUST be safe to run again after an interruption.
- **FR-022**: Each helper's success, failure and timeout outcomes MUST be covered by automated tests.

**Weekly visibility (Story 8)**

- **FR-023**: The weekly dependency-health report MUST state when the week's update pull requests
  share a failing check, and name it.
- **FR-024**: The report MUST show how many updates are waiting and whether that number grew since the
  previous report.
- **FR-025**: A weekly triage step that follows the report MUST be documented, including what to do
  when a shared failure is reported.
- **FR-040**: The report MUST list the week's automatic merges with their deploy outcomes, and MUST
  say whether automatic merging is currently paused or stopped.

**Throughout**

- **FR-026**: No change in this feature may weaken an existing security gate without an explicit,
  recorded decision.
- **FR-027**: Any check or test that stops blocking a merge MUST keep running and keep reporting its
  results.

### Key Entities

- **Routine update**: a patch or minor dependency update, a pinned-tool version update, or the
  lockfile refresh. Excludes security fixes and major upgrades.
- **Checksum-guarded tool**: a tool the pipeline downloads at a pinned version and verifies against a
  recorded checksum.
- **Override**: a rule that forces a transitive dependency into a version range; has a lower bound
  and, after this feature, an upper bound.
- **Risk acceptance**: an existing time-boxed entry that suppresses a known advisory until its expiry.
- **Mobile assistant flow**: an end-to-end mobile test of the assistant; classified as merge-blocking
  or non-blocking.
- **Weekly batch**: the routine update pull requests one weekly run creates.
- **Auto-merge policy**: the written, reviewed statement of which update pull requests may merge
  without a person; changed only through a pull request a person merges.
- **Automatic merge record**: what merged automatically, when, and how its deploy went.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A tool version update raised by the bot passes the checksum guard with no
  human-authored pull request or commit.
- **SC-002**: The set of tools the checksum guard covers and the set whose checksums are refreshed
  automatically are identical.
- **SC-003**: A newly published advisory in the app's or the agent's dependencies fails a scheduled
  check on main within 1 day, with no update pull request open, and has exactly one backlog item.
- **SC-004**: An override without an upper bound fails a check before it can merge.
- **SC-005**: A normal weekly run produces at most 5 routine update pull requests, not counting
  security fixes and major upgrades.
- **SC-006**: A failure in a model-dependent mobile flow is reported and does not block a merge or a
  deploy.
- **SC-007**: A helper that merges nothing, or that sees a failed deploy, exits with a failure.
- **SC-008**: A weekly batch of routine updates is merged and deployed the same day it is created.
- **SC-009**: The next weekly round after delivery is completed within all of the limits above.
- **SC-010**: In a normal week, every eligible pull request whose checks pass is merged and deployed
  with zero Engineer actions.
- **SC-011**: A normal week needs zero hand-started bot runs and zero hand-ticked dashboard entries.
- **SC-012**: Each weekly update run starts with a repo-wide check result less than 1 hour old.
- **SC-013**: No major upgrade, and no pull request with a failed or missing required check, is ever
  merged automatically.

## Assumptions

- The people involved are the Engineer (working with the coding agent), who handles what needs
  judgement, and the Scrum Master, who watches whether the queue is healthy.
- "Same day" means the calendar day the weekly run creates the batch, in the repository owner's time
  zone.
- "Normal weekly run" and "normal week" mean a week with no outstanding backlog from earlier failed
  runs and no shared failure; the first round after delivery may exceed the cap while the existing
  backlog clears.
- The weekly update window itself is kept; this feature does not change when routine updates are
  created.
- The classification rule for mobile flows, and when the non-blocking ones run, are the ones already
  in force for the web assistant tests: assertions on live model or movie-database answers do not
  block; everything else does.
- The weekly triage is a short documented step for a person, fed by the existing weekly report; it is
  not a new tool.
- Defaults chosen here, not stated by the owner: the pre-window check completes within 1 hour before
  the weekly run; a failed pre-window check does not hold the weekly run back; a failure not caused by
  the change is retried once.
- Safeguards added here because automatic merges deploy to production unattended while deploy
  verification stays out of scope: automatic merging stops after a failed deploy (FR-034) and a person
  can pause it (FR-035). The existing health probe remains the only automated check that a deploy
  worked.
- How a failure is classified as "not caused by the change" is for planning; the requirement is that
  anything unclassified is not retried.
- Whether the existing scheduled infrastructure image scan already detects new advisories in app
  dependencies is not confirmed; planning establishes this before deciding whether FR-005 needs a new
  check or an extension of that one.
- Implementation ideas from the catch-up write-up and the owner (running the existing checksum refresh
  as a step after each bot update, a lint rule for override bounds, a policy file for automatic
  merging) are inputs to planning, not requirements.
- The relationship to BELAY's work on per-repository dependency-bot overhead is not resolved here;
  everything in this specification is delivered in this repository.

## Out of Scope

- Individual dependency upgrades themselves, including upgrades that are really features.
- Automatic merging of major upgrades, or of anything other than dependency update pull requests.
- The security bug and the backlog items filed during the catch-up (#1212, #1214, #1223, #1244).
- Verifying that a deploy changed what is running.
- Adding a second runner.
- Letting any pull request skip part of the pipeline.

# Feature Specification: Governed feature flags

**Feature Branch**: `122-governed-feature-flags`

**Created**: 2026-12-22

**Status**: Draft

**Input**: User description: "Proposal #1325: Proposal: Governed feature flags"

## Overview

MCM is built and maintained with AI, so changes reach production faster and more often than before. Today every deployment is also a release: once code is in production its behaviour is live, and the only remedy for a bad change is to fix forward and wait for the full pipeline. Only the assistant has a runtime switch. The app, the BFF and mc-service have none, and the flags that do exist follow no rules.

This feature separates deployment from release in every part of MCM, and puts flags under strict rules so they stay few, short-lived and predictable.

**In scope**: runtime flags in the app (web and Android), the BFF, mc-service, and the assistant and its tools; three kinds of flag (release, experiment, kill switch); the rule for when a flag is allowed; a record of every flag in the repository; a declared default per flag; both-state testing; enforced cleanup of overdue flags; a regular flag report; bringing the assistant's existing flags under the same rules.

**Out of scope**:

- Experiment analytics: measuring which variant wins, statistics, dashboards.
- Flagging existing features. Nothing already shipped is retrofitted, apart from the assistant's existing flags.
- Flags for BELAY and other repositories.
- User-facing settings. A flag is an operator control, never a preference a user sets for themselves.
- A hard cap on the number of live flags. A report is provided instead.
- Testing combinations of flags.

## Clarifications

### Session 2026-12-22

- Q: When a flag passes its removal date but is still off in production (the feature was never released), what should happen? → A: No cleanup PR is drafted. An issue asks the Product Owner to decide: release it, remove the feature, or set a new date. The report marks it overdue.
- Q: May a release or experiment flag's removal date be extended beyond 30 days? → A: Once, by up to 30 days, with a recorded reason. 60 days is the absolute ceiling.
- Q: When a flag is switched off, how quickly must behaviour in the BFF, mc-service and the assistant stop for someone who already has the app open? → A: Within 1 minute, including for open sessions. Screens still update on the next app load.
- Q: If a flag is switched off while someone is using that feature, what should they see when they next act on it, before their screen has reloaded? → A: A plain "temporarily unavailable" message. The feature disappears on their next load.

### Session 2026-12-22 (planning amendment)

- Q: Who writes the change that removes an overdue flag, given that drafting it unattended would spend money on every due flag? → A: An Engineer's coding session writes it, not an unattended job. The daily check files a cleanup item in the backlog instead of drafting a PR. To keep cleanup from drifting, every PR's checks warn about an overdue flag for a grace period of 7 days after its removal date, then fail until the flag is removed or validly extended.
- Q: Should an overdue flag block dependency updates and urgent fixes? → A: Never dependency updates: the dependency bot's PRs, whether merged automatically or by hand, only get the warning. An urgent fix is unblocked by first extending the overdue flag; the overdue check never blocks the main branch itself, only PRs into it.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Release a feature without deploying (Priority: P1)

The Product Owner wants a finished feature to reach production switched off. They turn it on for themselves only, check it against real production data, then turn it on for everyone. If it misbehaves, they turn it off again. None of these steps needs a deployment. This works for a feature in the app, the BFF, mc-service or the assistant.

**Why this priority**: it is the reason for the feature. It replaces "fix forward and wait for the pipeline" with an immediate off-switch.

**Independent Test**: deploy one flagged feature per part of MCM with its flag off, then turn each on for one named user, on for everyone, and off again, and observe the behaviour at each step with no deployment in between.

**Acceptance Scenarios**:

1. **Given** a flagged feature deployed to production with its flag off, **When** any user loads the app, **Then** the feature is not visible and not reachable.
2. **Given** that feature, **When** the Product Owner turns the flag on for themselves only, **Then** they see the feature after their next app load or sign-in, and every other user does not.
3. **Given** the flag on for everyone, **When** the Product Owner turns it off, **Then** no user has the feature after their next app load or sign-in, and no deployment has run.
4. **Given** a flagged feature in each of the app, the BFF, mc-service and the assistant, **When** each flag is turned on and then off, **Then** each feature follows its flag.
5. **Given** the flag service cannot be reached, **When** a flagged feature is used, **Then** it behaves as that flag's declared default, immediately and without an error to the user.
6. **Given** a flag has been turned on or off in production, **When** the Product Owner looks it up, **Then** they can see who changed it and when.
7. **Given** a user has the app open and is using a flagged feature, **When** the Product Owner turns the flag off, **Then** within 1 minute the BFF, mc-service and the assistant no longer perform that feature for that user's open session.
8. **Given** that user's screen still shows the feature, **When** they act on it after the flag is off, **Then** they see a plain "temporarily unavailable" message, not a generic error, and the feature is gone after their next app load.

---

### User Story 2 - A flag exists only where it is warranted, and is fully recorded (Priority: P1)

The Product Owner and the Analyst are asked "does this feature need a flag, and why?" every time a spec is written. The Architect is asked the same question every time a plan is written. Either may ask for a flag, each for their own reasons: release or experiment reasons in the spec, risk reasons in the plan. A flag is allowed only for a new user-visible feature, a risky change to existing behaviour, an experiment, or an operational kill switch. Every flag is recorded in the repository, and an Engineer cannot merge a flag that has no complete record or lacks its tests.

**Why this priority**: without these rules, Story 1 trades release risk for flag sprawl and stale code. The rules must arrive together with the capability.

**Independent Test**: open a PR that adds a flag with an incomplete record, and another that adds a flag tested in one state only; both fail. Write a spec and a plan; both contain an answer to the flag question.

**Acceptance Scenarios**:

1. **Given** a new spec is being written, **When** it is complete, **Then** it records an answer to "does this feature need a flag, and why?".
2. **Given** a new plan is being written, **When** it is complete, **Then** it records an answer to the same question, including a flag the spec did not ask for if the Architect adds one for risk.
3. **Given** a PR that adds a flag whose record is missing its kind, reason, declared default or removal date, **When** the PR's checks run, **Then** they fail and say which part is missing.
4. **Given** a PR that adds a release or experiment flag with a removal date more than 30 days after its creation, **When** the checks run, **Then** they fail.
5. **Given** a PR that adds a flag used in code but tested in only one state, **When** the checks run, **Then** they fail.
6. **Given** a flag requested for a "risky change to existing behaviour", **When** its record is read, **Then** its reason names the specific failure the flag guards against.
7. **Given** a bug fix, refactor, dependency update or minor tweak, **When** its spec and plan answer the flag question, **Then** the answer is no.
8. **Given** a flag that has not been extended, **When** a PR moves its removal date up to 30 days later and records a reason, **Then** the checks pass.
9. **Given** a flag that has already been extended once, or an extension with no reason, or a date more than 60 days after the flag's creation, **When** the checks run, **Then** they fail.

---

### User Story 3 - An overdue flag cannot be ignored (Priority: P2)

When a release or experiment flag passes its removal date, is still in the code, and is on for everyone in production, a cleanup item is filed in the backlog without anyone asking for it. An Engineer's coding session picks it up and opens a cleanup PR. The PR removes the flag, its record, the code path that can no longer be reached, and the tests that existed only to exercise the flag's two states. The behaviour that stays is still covered by tests that do not depend on a flag.

When the overdue flag is not on for everyone, the feature has not been fully released, so removing the switch would be a product decision. In that case no cleanup item is filed. An issue asks the Product Owner to decide.

Cleanup is not left to goodwill. From the day a flag falls due, every PR's checks warn that it is overdue. Once a grace period has passed, they fail, and no PR can merge until the flag is removed or its removal date is validly extended. Dependency updates are exempt: they only ever get the warning.

**Why this priority**: it bounds the cost of Stories 1 and 2 over time. It cannot be exercised until a flag exists and ages.

**Independent Test**: let one released flag pass its removal date; a cleanup item appears, and PR checks warn but pass. Let the grace period pass; PR checks fail. Merge the cleanup PR; checks pass again, and searching the code and tests for the flag finds nothing, while the kept behaviour is still tested. Let one unreleased flag pass its date; an issue for the Product Owner appears and no cleanup item does.

**Acceptance Scenarios**:

1. **Given** a release or experiment flag past its removal date, still in the code and on for everyone in production, **When** the next cleanup check runs, **Then** a cleanup item for that flag is filed in the backlog for an Engineer.
2. **Given** a cleanup PR written from that item, **When** it is read, **Then** it removes the flag, its record, the unreachable code path and the tests that only exercised the flag's two states.
3. **Given** the cleanup PR has merged, **When** the code and tests are searched for the flag, **Then** nothing refers to it.
4. **Given** the cleanup PR has merged, **When** the permanent test suite runs, **Then** every behaviour the flag's kept-state tests verified is still verified by a test that does not depend on a flag.
5. **Given** a kill switch, **When** any amount of time passes, **Then** no cleanup item is filed for it and no PR check warns or fails about it.
6. **Given** a cleanup item is already open for a flag, **When** the cleanup check runs again, **Then** no second item is filed for the same flag.
7. **Given** a release or experiment flag past its removal date that is not on for everyone in production, **When** the next cleanup check runs, **Then** no cleanup item is filed, and an issue asks the Product Owner to choose: release it, remove the feature, or set a new date.
8. **Given** that issue, **When** the Product Owner chooses to remove the feature, **Then** a backlog item to remove the flag together with the unreleased feature's code and tests is filed for an Engineer.
9. **Given** that issue, **When** the Product Owner turns the flag on for everyone, **Then** the next cleanup check files the normal cleanup item.
10. **Given** that issue and a flag already extended once, **When** the Product Owner is offered the choices, **Then** setting a new date is not among them.
11. **Given** a release or experiment flag past its removal date but within the grace period, **When** any PR's checks run, **Then** they warn that the flag is overdue, name it and its backlog item, and do not block the merge.
12. **Given** a release or experiment flag past its removal date by more than the grace period, **When** the checks run for any PR other than a dependency update, **Then** they fail, name the flag, and say how to clear it: remove the flag, or extend its date if it has not been extended.
13. **Given** checks failing because of an overdue flag, **When** a PR removes that flag or validly extends its removal date, **Then** that PR's checks pass on that account.
14. **Given** a release or experiment flag past its removal date by more than the grace period, **When** the checks run for a dependency update PR, whether it will merge automatically or by hand, **Then** they warn and do not block the merge.
15. **Given** checks failing because of an overdue flag that has not been extended, **When** an urgent fix must merge, **Then** a PR extending that flag merges first, and the fix's checks then pass on that account.

---

### User Story 4 - See every flag at a glance (Priority: P2)

The Product Owner and the Scrum Master receive a regular report listing every flag: its kind, its age, its removal date and whether it is on or off in production. They use it to see what is live, what is about to fall due and what is overdue.

**Why this priority**: it replaces a hard cap on the number of flags. It is useful as soon as two or three flags exist.

**Independent Test**: with at least one flag of each kind, read the report and check each row against the flag's record and its production state.

**Acceptance Scenarios**:

1. **Given** flags exist, **When** the weekly report is produced, **Then** it lists every flag with its kind, age, removal date and current production state.
2. **Given** a flag past its removal date, **When** the report is produced, **Then** that flag is marked overdue, shows whether it is still within the grace period or now blocking merges, and links to its cleanup item or to the issue awaiting the Product Owner's decision.
3. **Given** a flag whose removal date was extended, **When** the report is produced, **Then** it shows the extension and its reason.
4. **Given** no flags exist, **When** the report is produced, **Then** it says so.

---

### User Story 5 - Compare two variants of a feature (Priority: P3)

The Product Owner wants to compare two versions of a feature. Today they are the only production user, so they switch between the two variants themselves. Later, with more users, they expose a variant to a stated percentage of users.

**Why this priority**: experiments are the second goal, but nothing can be compared between groups until production has more users.

**Independent Test**: put one feature behind an experiment flag with two variants; switch the Product Owner between them, then set a percentage and check which users get which variant.

**Acceptance Scenarios**:

1. **Given** an experiment flag with two variants, **When** the Product Owner selects a variant for themselves, **Then** they see that variant after their next app load or sign-in.
2. **Given** an experiment flag set to a stated percentage of users, **When** users load the app, **Then** that share of users gets the variant, and each user keeps the same variant on every visit.
3. **Given** an experiment flag, **When** its record is read, **Then** it carries a removal date no more than 30 days after creation, like a release flag.

---

### User Story 6 - The assistant's existing flags follow the same rules (Priority: P3)

The assistant already has a kill switch and flags that predate these rules. They are given records, declared defaults and both-state tests, and they appear in the report, so MCM has one set of flag rules and no exceptions.

**Why this priority**: the existing flags work today. Bringing them into line removes an exception; it adds no new capability.

**Independent Test**: check each existing assistant flag for a complete record and both-state tests, and find it in the report.

**Acceptance Scenarios**:

1. **Given** the assistant's existing kill switch and flags, **When** their records are read, **Then** each has a kind, a reason and a declared default.
2. **Given** those flags, **When** the tests run, **Then** each is tested on and off.
3. **Given** those flags, **When** the report is produced, **Then** each is listed.
4. **Given** the flag service cannot be reached, **When** the assistant is used, **Then** each of its flags behaves as its declared default.

### Edge Cases

- **Flag service unreachable when a part of MCM starts**: every flag takes its declared default from the first request. Nothing waits for the flag service.
- **A flag in production with no record in the repository, or a record with no flag in production**: the report lists the mismatch.
- **A flag used in code that the flag service does not know**: it behaves as its declared default.
- **A flag turned off while a user has the app open**: the BFF, mc-service and the assistant stop performing the feature within 1 minute. The user's screen keeps showing it until their next app load or sign-in; if they act on it before then, they see a "temporarily unavailable" message.
- **A flag past its removal date that is not on for everyone in production** (off, or on only for named users or a percentage): no cleanup item is filed. An issue asks the Product Owner to release it, remove the feature, or set a new date, and the report marks the flag overdue until one of those happens. PR checks warn and then fail for it exactly as for a released flag, so the decision cannot wait indefinitely.
- **A flag that needs longer than 30 days**: its removal date may be extended once, by up to 30 days, with a recorded reason. No flag other than a kill switch lives longer than 60 days.
- **Two flags guarding the same behaviour**: not allowed. A behaviour is guarded by at most one flag, so no combination needs testing.
- **A feature spanning several parts of MCM** (for example the app and the BFF): one flag, with one record, guards it in every part.
- **A cleanup PR that an Engineer rejects**: the flag stays overdue in the report, and PR checks keep warning or failing, until a cleanup PR merges.
- **An urgent fix while checks are failing for an overdue flag**: extend the flag in a small PR of its own, then merge the fix. If the flag has already been extended once, extending is not possible, and the flag must be removed (or, if not yet released, the feature removed) before the fix can merge.
- **A dependency update while checks are failing for an overdue flag**: it is never blocked. Its checks show the warning only, so dependency updates keep flowing whatever the state of the flags.
- **The main branch with an overdue flag**: checks on the main branch itself only warn. Blocking happens at the PR, so a dependency update merged during the blocking period does not turn the main branch red.
- **The flag service unreachable when PR checks run**: the overdue check does not need it. Whether a flag is overdue depends only on its record and today's date.

## Requirements *(mandatory)*

### Functional Requirements

**Runtime control**

- **FR-001**: A feature in the app (web and Android), the BFF, mc-service, or the assistant and its tools MUST be able to be deployed switched off and switched on later with no deployment.
- **FR-002**: An operator MUST be able to turn a flag on or off in production with no deployment.
- **FR-003**: A flag change MUST take effect in what a user sees in the app no later than their next app load or sign-in.
- **FR-004**: A flag change MUST take effect in the behaviour of the BFF, mc-service and the assistant within 1 minute, including for sessions that are already open.
- **FR-005**: When a user acts on a feature whose flag has been turned off since their screen loaded, they MUST see a plain "temporarily unavailable" message and MUST NOT see a generic error.
- **FR-006**: A flag MUST be able to be on for one named user and off for everyone else.
- **FR-007**: A flag MUST be able to be on for a stated percentage of users, and a given user MUST get the same result on every visit while the percentage is unchanged.
- **FR-008**: An experiment flag MUST be able to select between two variants of a feature, and the Product Owner MUST be able to choose which variant they see.
- **FR-009**: Every change to a flag's state in production MUST be recorded with who made it and when.

**Failure behaviour**

- **FR-010**: Every flag MUST declare a default. When the flag service cannot be reached, every flag MUST take its declared default immediately.
- **FR-011**: A flagged feature MUST NOT fail or show an error because the flag service cannot be reached.

**Governance**

- **FR-012**: A flag MUST be one of three kinds: release, experiment or kill switch. Kill switches are permanent. Release and experiment flags are temporary.
- **FR-013**: A flag MUST be allowed only for a new user-visible feature, a risky change to existing behaviour, an experiment, or an operational kill switch. A bug fix, refactor, dependency update or minor tweak MUST NOT get one.
- **FR-014**: Spec creation MUST ask "does this feature need a flag, and why?" and the spec MUST record the answer. This applies to specs written in Claude Desktop and in Claude Code.
- **FR-015**: Plan creation MUST ask the same question and the plan MUST record the answer. The Architect MAY add a flag the spec did not ask for, with a stated justification.
- **FR-016**: Every flag in the code MUST have a record in the repository stating its kind, its reason, its declared default and, unless it is a kill switch, a removal date.
- **FR-017**: A removal date MUST be no more than 30 days after the flag's creation, unless extended under FR-018.
- **FR-018**: A removal date MAY be extended once, by up to 30 days, and the extension MUST record its reason. A second extension MUST be refused. No release or experiment flag may have a removal date more than 60 days after its creation.
- **FR-019**: A reason of "risky change to existing behaviour" MUST name the specific failure the flag guards against.
- **FR-020**: A PR MUST fail when it contains a flag with no record, an incomplete record, a removal date beyond the limit, a second extension or an extension with no reason, and the failure MUST say what is wrong.
- **FR-021**: A behaviour MUST be guarded by at most one flag. The Engineer adding a flag and the PR's reviewer confirm it; the checks warn when two flag records look alike, and enforce FR-023.

**Testing**

- **FR-022**: Each flag MUST have automated tests for its on state and its off state. A PR MUST fail when either is missing.
- **FR-023**: No test may depend on a combination of two or more flags.

**Cleanup**

- **FR-024**: When a release or experiment flag passes its removal date, is still in the code and is on for everyone in production, a cleanup item MUST be filed in the backlog automatically for an Engineer to carry out. At most one cleanup item may be open per flag. Filing it MUST NOT incur model or other usage-based cost; the removal itself is written in an Engineer's coding session.
- **FR-025**: A cleanup PR MUST remove the flag, its record, the code path that is no longer reachable, and the tests that existed only to exercise the flag's two states.
- **FR-026**: After a cleanup PR merges, no code or test may refer to the removed flag.
- **FR-027**: After a cleanup PR merges, every behaviour the flag's kept-state tests verified MUST still be verified by a test that does not depend on a flag. Removing a flag MUST NOT lower test coverage of the behaviour that stays.
- **FR-028**: No cleanup item may be filed for a kill switch, and the overdue check (FR-034) MUST NOT warn or fail about one.
- **FR-029**: When a release or experiment flag passes its removal date and is not on for everyone in production, no cleanup item may be filed. An issue MUST be opened asking the Product Owner to choose: release it, remove the feature, or set a new date. Setting a new date MUST be offered only when the flag has not already been extended. At most one such issue may be open per flag.
- **FR-030**: When the Product Owner chooses to remove an unreleased feature, a backlog item to remove the flag together with that feature's code and tests MUST be filed for an Engineer.
- **FR-034**: Every PR's checks MUST include an overdue-flag check. For each release or experiment flag past its removal date, it MUST warn without blocking the merge during a grace period of 7 days after that date, and MUST fail after it. A PR from the dependency-update bot MUST only ever get the warning, however long the flag is overdue, whether the PR merges automatically or by hand. Checks on the main branch itself MUST only warn. The warning and the failure MUST name the flag, its backlog item or decision issue, and how to clear it.
- **FR-035**: The overdue-flag check MUST judge a flag by the flag records in the PR being checked, so a PR that removes the flag or validly extends its removal date clears the check for that flag. It MUST NOT depend on the flag service being reachable.

**Reporting**

- **FR-031**: A report MUST be produced weekly listing every flag with its kind, age, removal date, any extension with its reason, and current production state.
- **FR-032**: The report MUST mark overdue flags, link each to its cleanup PR or decision issue, and list any mismatch between the flags recorded in the repository and the flags present in production.

**Existing flags**

- **FR-033**: The assistant's existing kill switch and flags MUST meet FR-004, FR-010, FR-011, FR-016, FR-022, FR-023, FR-031 and FR-032.

### Key Entities

- **Flag**: a named runtime switch guarding one behaviour. It has a kind (release, experiment or kill switch) and, in production, a state: off, on for everyone, on for named users, or on for a percentage of users. An experiment flag also has two variants.
- **Flag record**: the entry in the repository describing one flag: its name, kind, reason, declared default, creation date, removal date (none for a kill switch) and, if extended, the extension's reason. There is exactly one record per flag.
- **Declared default**: what the flagged feature does when the flag service cannot be reached or does not know the flag.
- **Cleanup item**: the backlog item filed automatically for one overdue, fully released flag, asking an Engineer to remove it.
- **Cleanup PR**: the change, written in an Engineer's coding session from a cleanup item, that removes the flag, its record, its unreachable code path and its flag-only tests.
- **Grace period**: the 7 days after a flag's removal date during which PR checks warn about it but do not block.
- **Decision issue**: the automatically opened issue asking the Product Owner what to do with an overdue flag that is not on for everyone.
- **Flag report**: the weekly list of every flag, joining each record with the flag's production state.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A feature in each of the four parts of MCM (app, BFF, mc-service, assistant) has been deployed to production switched off and switched on later with zero deployments in between.
- **SC-002**: After a flag is turned off in production, 100% of users are without the feature on screen by their next app load or sign-in, and the feature stops working for every open session within 1 minute.
- **SC-003**: A flag turned on for one named user is on for that user and for no one else.
- **SC-004**: A flag set to a stated percentage reaches that share of users, and each user sees the same result on every visit.
- **SC-005**: The Product Owner can switch between two variants of a feature and see the chosen one after their next app load.
- **SC-006**: 100% of specs and plans created after this feature record an answer to the flag question.
- **SC-007**: 100% of flags in the code have a complete record. A PR with an incomplete record fails every time.
- **SC-008**: With the flag service unreachable, 100% of flagged features behave as their declared default, with no user-visible error.
- **SC-009**: 100% of flags have a test for each of their two states, and zero tests depend on more than one flag.
- **SC-010**: Every fully released release or experiment flag past its removal date has a cleanup item in the backlog within one day of falling due, filed at zero usage-based cost.
- **SC-011**: After each cleanup PR merges, zero references to the removed flag remain in code or tests, and test coverage of the kept behaviour is not lower than before.
- **SC-012**: A flag report is produced every week and matches the flag records and production state on the day it is produced.
- **SC-013**: The assistant's existing kill switch and flags each have a complete record and both-state tests, and appear in the report.
- **SC-014**: One real feature has been released behind a flag and had that flag removed through a cleanup PR written from its cleanup item.
- **SC-015**: Every overdue flag that is not on for everyone has a decision issue within one day of falling due, and zero such flags have a cleanup item.
- **SC-016**: Zero release or experiment flags in the code are more than 60 days old without an open cleanup item or decision issue.
- **SC-018**: For every release or experiment flag past its removal date, 100% of PR checks warn about it during the grace period and fail after it (dependency-update PRs and the main branch only ever warn), and the first PR that removes or validly extends the flag passes that check.
- **SC-017**: A user acting on a feature switched off since their screen loaded sees the "temporarily unavailable" message in 100% of cases.

## Assumptions

- The Product Owner is the only production user today. Named-user targeting serves verification now; percentage exposure is built for when there are more users.
- The operator who turns flags on and off is the Product Owner. No new role or permission model is needed.
- The spec step in Claude Desktop follows MCM's own spec prompt and template, so asking the flag question there reaches specs written in Claude Desktop and in Claude Code. No change to BELAY's tooling is assumed. If planning finds otherwise, the BELAY part becomes its own proposal.
- Which flag service the rest of MCM uses, including whether it is the one the assistant already reads from, and how that service is kept available in production and in local development, is decided in the plan.
- The report is weekly. Where it appears is decided in the plan.
- The cleanup check runs at least daily.
- The grace period is 7 days. Once it ends, a single overdue flag blocks every PR except dependency updates, which is the intended pressure. Clearing it takes one small PR.
- Cleanup removals are written in an Engineer's Claude Code session on the existing subscription, not by an unattended job, so they add no usage-based cost.
- A flag's age is counted from the creation date in its record.
- "Fully released" means on for everyone in production. A flag that is off, or on only for named users or a percentage, is treated as not yet released when it falls due.
- Existing features other than the assistant's flags are not changed by this feature.

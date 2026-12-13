# Feature Specification: Dependency bot identity

**Feature Branch**: `118-dependency-bot-identity`

**Created**: 2026-12-13

**Status**: Draft

**Input**: User description: "Proposal #1259: Proposal: Dependency bot identity"

## Context

Feature 117 made eligible dependency updates merge themselves. That automation decides what to merge,
retry and stop from who it believes wrote a pull request or a record. Today it cannot verify that
identity, and the dependency bot runs with far more access than its job needs:

- **A dependency bot pull request cannot be told apart by its author.** The dependency bot runs under
  the repository owner's account, so its pull requests are authored by the owner. A rule that says
  "the author must be the dependency bot" also matches any pull request the owner opens by hand. The
  automation compensates by checking how the pull request looks (the bot's footer, a known branch
  name, a readable update table), and anyone who can push could imitate that look.
- **Automatic-merge records are not checked for who wrote them.** The automation rebuilds what it
  knows from every comment on its ledger (#1253), whoever posted it. A copied or quoted record can
  make it skip a pull request as already merged, stop retrying a failed one, wait on a deploy that
  never happens, or hide a failed deploy so merging continues onto a broken main. The weekly
  dependency report reads the same ledger the same way, and the CI failure digests that decide a
  retry are also accepted from anyone.
- **The dependency bot holds the owner's access.** The account that only proposes updates has more
  power than the account that merges them. Credentials on this forge are account-wide, so a dedicated
  account is the only way a limit on the bot's access means anything. BELAY already runs its
  dependency bot this way.
- **A bot pull request that a person fixes looks the same as an untouched one.** When a person, or a
  coding-agent session working for them, pushes a fix to a bot pull request, nothing marks it as
  carrying non-bot work. The automation asks for an automatic rebase when such a pull request
  conflicts, and a rebase can rebuild the branch and discard the fix.

The realistic risk in the first two is an accident, not an attack: quoting a ledger comment copies
its hidden record. The repository is private, only collaborators can comment, and a false record
cannot merge a pull request that is not eligible and green, nor start a deploy.

The value sought: automatic-merge decisions rest on verified identity; the owner's own pull requests
are never treated as the bot's; the dependency bot can do only what proposing updates needs; a fix a
person pushes to a bot pull request is never silently thrown away; and each account is a named
setting, so a later move to BELAY running the dependency bot for this repository changes names and
secrets, not logic.

## Clarifications

### Session 2026-12-13

- Q: What should happen to dependency bot pull requests that are already open under the owner's
  account when the bot switches to its own account? → A: Clear them first. Every open bot pull
  request is merged or closed before the switch, so the new account starts from an empty queue and no
  rule needs an exception for the owner's account.
- Q: When the automation ignores a ledger record or CI failure digest because the wrong account
  posted it, should anyone be told? → A: Yes, in the weekly dependency report, which counts the
  ignored records and links each one so a stray or quoted comment gets noticed and cleaned up.
- Q: When a bot pull request is recognised as carrying a person's fix, how should that be visible?
  → A: The automation adds a label to the pull request, so it shows in the pull request list and can
  be filtered; the weekly dependency report lists those pull requests too.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The dependency bot proposes under its own account (Priority: P1)

The dependency bot opens its pull requests, pushes its update branches and keeps the Dependency
Dashboard (#29) as a dedicated, restricted account. The owner's account is no longer the bot. A pull
request the owner opens by hand is never treated as a bot pull request, however closely it resembles
one, and the bot account can do only what proposing updates needs.

**Why this priority**: it removes the ambiguity every other check works around, and it takes the
owner's access away from an unattended job. The other stories build on the bot being
distinguishable.

**Independent Test**: run the dependency bot live under the new account and confirm its pull requests
are authored by that account; then open, as the owner, a pull request that copies a bot pull
request's footer, branch name and update table, and confirm it does not merge automatically.

**Acceptance Scenarios**:

1. **Given** the dependency bot runs on its schedule, **When** it proposes an update, **Then** the
   pull request is authored by the dedicated bot account and not by the owner.
2. **Given** a pull request opened by the owner that carries the bot's footer, a branch name the
   automatic-merge rules list and a valid update table, **When** all its checks pass, **Then** it does
   not merge automatically.
3. **Given** a pull request authored by the bot account that lacks the bot's footer, **When** all its
   checks pass, **Then** it does not merge automatically (the footer stays a second check).
4. **Given** the bot account, **When** its access is inspected, **Then** it is a restricted account
   with write access to this repository only, holds only the permissions the bot's work needs, and is
   not allowed to push to the protected main branch.
5. **Given** the bot's credential is missing or refused, **When** a bot run starts, **Then** the run
   fails loudly and names the credential as the cause; it never reports that there was nothing to
   update.
6. **Given** the Dependency Dashboard (#29) is now maintained by the bot account, **When** the
   automatic-merge automation needs to request a retry or a rebase through it, **Then** that request
   still works.
7. **Given** bot pull requests are open under the owner's account, **When** the switch to the bot
   account is about to be made, **Then** each of them has first been merged or closed, and the switch
   is made with none open.

---

### User Story 2 - Only the right account's records count (Priority: P1)

The automatic-merge automation trusts a ledger record only when the automatic-merge account wrote it,
and the weekly dependency report does the same. A CI failure digest counts toward a retry only when
the CI digest account wrote it. A record that anyone else posts, quotes or copies changes nothing,
and the weekly report says that it was ignored.

**Why this priority**: a single stray comment can hide a failed deploy while merges to production
continue unattended. That is the worst outcome in this feature, and the most likely way to reach it
is an innocent quote.

**Independent Test**: as an account other than the automatic-merge account, post on the ledger a
comment that carries a valid-looking record (for example, a successful deploy), then run the
automation and the weekly report and confirm both behave exactly as if the comment were not there,
and that the report lists it as ignored.

**Acceptance Scenarios**:

1. **Given** a ledger comment carrying a "merged" record posted by any account other than the
   automatic-merge account, **When** the automation next runs, **Then** it still treats that pull
   request as not merged.
2. **Given** a ledger comment carrying a "retried" record posted by another account, **When** a
   failure that qualifies for a retry occurs, **Then** the retry still happens.
3. **Given** a failed deploy after an automatic merge and a "deploy succeeded" record posted by
   another account, **When** the automation next runs, **Then** automatic merging is stopped as it
   would be without that comment.
4. **Given** a person quotes a genuine ledger comment in a reply, **When** the automation next runs,
   **Then** the quoted copy is ignored and the genuine record counts once.
5. **Given** ledger records posted by other accounts, **When** the weekly dependency report is
   produced, **Then** its automatic-merge section reflects only the automatic-merge account's records.
6. **Given** a CI failure digest on a pull request posted by any account other than the CI digest
   account, **When** the automation decides whether a failure was caused by the change, **Then** that
   digest earns the pull request no retry.
7. **Given** one or more ledger records or CI failure digests were ignored because of who posted
   them, **When** the weekly dependency report is produced, **Then** it shows how many were ignored
   and links each one.
8. **Given** nothing was ignored, **When** the weekly dependency report is produced, **Then** it says
   so explicitly rather than omitting the line.

---

### User Story 3 - A person's fix on a bot pull request survives and still merges (Priority: P2)

Some bot pull requests need a hand: a person, or a coding-agent session working for them, pushes a
fix to the bot's branch. That pull request is recognised as carrying non-bot work and is labelled so
anyone can see it. It is never rebased automatically, so the fix cannot be discarded, and it still
merges on its own once every check on the newest commit has passed, as feature 117 decided.

**Why this priority**: it protects work that is otherwise lost without notice, but it applies only to
the minority of bot pull requests that need a fix.

**Independent Test**: push a commit from a non-bot account to an eligible bot pull request and
confirm it gains the label; make the pull request conflict with main and confirm no automatic rebase
is requested and the commit is still there; resolve the conflict, let the checks pass, and confirm it
merges automatically.

**Acceptance Scenarios**:

1. **Given** an eligible bot pull request, **When** an account other than the bot pushes a commit to
   its branch, **Then** at the automation's next run the pull request carries a label marking it as
   carrying non-bot work.
2. **Given** a bot pull request carrying non-bot work that conflicts with main, **When** the
   automation runs, **Then** it requests no automatic rebase, the pushed commits remain, and the pull
   request is reported as needing a person.
3. **Given** a bot pull request carrying non-bot work, **When** every required check on its newest
   commit has passed, **Then** it merges automatically under the same rules as any eligible bot pull
   request.
4. **Given** a bot pull request carrying non-bot work, **When** its newest commit has a failed or
   missing required check, **Then** it does not merge.
5. **Given** a bot pull request with no non-bot commits that conflicts with main, **When** the
   automation runs, **Then** it is rebased automatically as today.
6. **Given** a labelled bot pull request whose branch no longer carries any non-bot commit (for
   example, a person asked for it to be rebuilt), **When** the automation next runs, **Then** the
   label is removed and the pull request is treated as an ordinary bot pull request again.
7. **Given** open bot pull requests carrying non-bot work, **When** the weekly dependency report is
   produced, **Then** it lists them.

---

### User Story 4 - One job per account, each a named setting (Priority: P3)

Three accounts each do one job: the dependency bot proposes, the automatic-merge account decides and
merges, and the CI digest account reports why CI failed. The owner handles what needs judgement. Each
account is named in one place as a setting, the roles are documented with how to rotate the bot's
credential, and no account can stand in for another.

**Why this priority**: it keeps the first three stories from being redone when accounts change, most
likely if BELAY later runs the dependency bot for this repository. It adds no protection of its own
today.

**Independent Test**: change the dependency bot account's name in its one setting and confirm, with
no other change, that the automation now treats only the newly named account's pull requests as the
bot's; set the bot and automatic-merge accounts to the same name and confirm the configuration is
rejected.

**Acceptance Scenarios**:

1. **Given** the three accounts, **When** someone looks for which account does which job, **Then**
   each is named in exactly one place as a setting.
2. **Given** one account's name is changed in its setting, **When** the automation next runs,
   **Then** it uses the new name with no change to its logic.
3. **Given** the dependency bot account and the automatic-merge account are set to the same account,
   **When** the configuration is checked, **Then** the check fails.
4. **Given** the operating guide for the dependency bot and its wiki summary, **When** this feature
   is delivered, **Then** both describe the three accounts, their jobs and how to rotate the bot's
   credential, updated in the same change.
5. **Given** the project's record of long-lived credentials, **When** this feature is delivered,
   **Then** it lists the bot's credential, which exists only as a CI secret and never in the
   development container.

---

### Edge Cases

- Bot pull requests already open under the owner's account at switchover: they are merged or closed
  before the switch. Any that is missed is no longer the bot's by author, so it does not merge
  automatically and a person deals with it.
- Ledger records written before this feature: records from the automatic-merge account keep counting;
  anything from another account stops counting from delivery and appears in the next weekly report as
  ignored.
- The bot's credential expires between runs: the next run fails loudly and names it.
- A person pushes a fix and the bot later has a newer version of the same update: the person's
  commits are not discarded automatically.
- A bot pull request carrying non-bot work stays conflicted: it is reported and left to a person.
- A commit made by a coding-agent session that signs as the owner: it counts as non-bot work.
- A person removes the non-bot-work label by hand while the commits are still there: the automation
  adds it back at its next run.
- The CI digest account or the automatic-merge account is renamed: only its setting changes.
- A dispatched (hand-started) bot run is a dry run by default: a green dry run is not evidence that
  the bot works under the new account.
- Someone sets two roles to the same account: the configuration check fails before any merge.

## Requirements *(mandatory)*

### Functional Requirements

**The dependency bot's own account**

- **FR-001**: The dependency bot MUST open its pull requests, push its update branches and maintain
  the Dependency Dashboard as a dedicated account that is not the repository owner's.
- **FR-002**: A pull request MUST be eligible for automatic merging only when it is authored by the
  dependency bot account named in the settings.
- **FR-003**: The bot's footer MUST remain required as a second check alongside the author.
- **FR-004**: A pull request authored by any other account, including the owner, MUST NOT merge
  automatically, whatever its footer, branch name or update table.
- **FR-005**: The dependency bot account MUST be a restricted account with write access to this
  repository only, and MUST hold only these permissions: read user, read organization, write
  repository and write issue.
- **FR-006**: The dependency bot account MUST NOT be allowed to push to the protected main branch.
- **FR-007**: The bot's credential MUST exist only as a CI secret, never in the development container
  or a committed file, and MUST be listed in the project's record of long-lived credentials.
- **FR-008**: A bot run whose credential is missing or refused MUST fail, name the credential as the
  cause, and never report that there was nothing to update.
- **FR-009**: The automatic-merge automation MUST still be able to request a retry or a rebase
  through the Dependency Dashboard once the dashboard belongs to the bot account.
- **FR-010**: Before the switch to the bot account, every bot pull request open under the owner's
  account MUST be merged or closed; the switch MUST be made with none open. No rule may treat the
  owner's account as the bot after the switch, even temporarily.

**Records trusted by author**

- **FR-011**: When rebuilding its state, the automatic-merge automation MUST use only ledger records
  posted by the automatic-merge account and MUST ignore every other comment, including one that
  quotes or copies a genuine record.
- **FR-012**: The weekly dependency report MUST apply the same rule when it reads the ledger.
- **FR-013**: When deciding whether a failure was caused by the change, the automation MUST use only
  CI failure digests posted by the CI digest account.
- **FR-014**: The weekly dependency report MUST show how many ledger records and CI failure digests
  were ignored because of who posted them, link each one, and say explicitly when there were none.

**A person's fix on a bot pull request**

- **FR-015**: The automation MUST recognise a bot pull request whose branch carries one or more
  commits not made by the dependency bot account, and MUST mark it with a label on the pull request.
- **FR-016**: The label MUST reflect the branch's current state: added when non-bot commits are
  present, removed when none remain, and restored if removed by hand while they are still present.
- **FR-017**: The automation MUST NOT request an automatic rebase, or any other rebuild of the branch
  (such as a retry), of a pull request carrying non-bot work; a conflict or failure on it MUST be
  reported and left to a person.
- **FR-018**: Such a pull request MUST still merge automatically once every required check on its
  newest commit has passed, under the same eligibility rules as any bot pull request.
- **FR-019**: A bot pull request with no non-bot commits MUST keep today's automatic rebase behaviour.
- **FR-020**: The weekly dependency report MUST list the open bot pull requests carrying non-bot
  work.

**Accounts as settings**

- **FR-021**: The dependency bot account, the automatic-merge account and the CI digest account MUST
  each be named in exactly one place as a setting; changing one MUST need no change to logic.
- **FR-022**: A configuration in which the dependency bot account and the automatic-merge account are
  the same MUST be rejected by an automated check.

**Evidence and documentation**

- **FR-023**: Each of FR-002, FR-004, FR-011, FR-012, FR-013, FR-014, FR-015, FR-016, FR-017, FR-018
  and FR-022 MUST be proven by an automated test.
- **FR-024**: Existing guard tests that assert the old premise (the bot is the owner) MUST be changed
  to assert the new one; none may be deleted.
- **FR-025**: The dependency bot's operating guide and its wiki summary MUST describe the three
  accounts, their jobs, the non-bot-work label and how to rotate the bot's credential, updated in the
  same change.
- **FR-026**: Everything else that assumes the dependency bot is the owner MUST be found and
  corrected, starting with the Dependency Dashboard (#29).
- **FR-027**: Creating the bot account, issuing its credential, storing the secret and clearing the
  open bot pull requests before the switch MUST be done by the owner; the engineering work MUST stop
  and ask at those steps.
- **FR-028**: Delivery MUST include a live bot run under the new account, confirmed by the bot's
  update branches actually moving and not by a green run alone.

### Key Entities

- **Dependency bot account**: the account that proposes updates. Restricted, write access to this
  repository only, cannot push to main.
- **Automatic-merge account**: the account that decides and merges, and the only author whose ledger
  records count.
- **CI digest account**: the account that reports why CI failed, and the only author whose digests
  count toward a retry.
- **Owner**: the person who handles what needs judgement, changes the automatic-merge rules, and can
  pause or switch off automatic merging.
- **Account settings**: the one place each of the three accounts is named.
- **Ledger record**: an entry on the automatic-merge ledger (#1253) describing one automated act; it
  counts only when the automatic-merge account posted it.
- **CI failure digest**: a comment on a pull request explaining a CI failure; it counts only when the
  CI digest account posted it.
- **Ignored record**: a ledger record or CI failure digest posted by an account other than the one
  whose job it is; it has no effect and is listed in the weekly dependency report.
- **Bot pull request carrying non-bot work**: a bot pull request whose branch has at least one commit
  not made by the dependency bot account; it carries the non-bot-work label.
- **Non-bot-work label**: the label on such a pull request, kept in step with the branch by the
  automation.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of dependency update pull requests opened after delivery are authored by the
  dedicated bot account; none is authored by the owner.
- **SC-002**: No pull request authored by an account other than the dependency bot ever merges
  automatically.
- **SC-003**: A comment posted on the ledger by any account other than the automatic-merge account
  changes nothing the automation does, in every tested case (merged, retried, deploy outcome, quoted
  record).
- **SC-004**: A CI failure digest from any account other than the CI digest account earns zero
  retries.
- **SC-005**: Every ignored ledger record and CI failure digest appears, linked, in the weekly
  dependency report covering the week it was ignored.
- **SC-006**: No commit a person pushes to a bot pull request is ever discarded by an automatic
  rebase.
- **SC-007**: A bot pull request carrying a person's fix shows the non-bot-work label by the
  automation's next run after the push, and merges without further human action once its checks pass.
- **SC-008**: Renaming any one of the three accounts takes a change to one setting and, where it
  applies, one secret.
- **SC-009**: The bot account holds exactly the four listed permissions on exactly one repository and
  cannot push to main, confirmed by inspection at delivery.
- **SC-010**: A bot run with a missing or refused credential is reported as a failure naming the
  credential within that same run.
- **SC-011**: At the moment of the switch, zero bot pull requests are open under the owner's account.
- **SC-012**: After delivery, a live scheduled bot run under the new account moves at least one
  update branch, and the automatic-merge automation completes one dashboard request against the
  bot-owned dashboard.
- **SC-013**: No existing guard test is deleted; each that held the old premise now asserts the new
  one.

## Assumptions

- Any commit not made by the dependency bot account counts as non-bot work. That includes a commit
  from a coding-agent session that signs as the owner, and a commit from any future automated fixing
  agent.
- A bot pull request carrying non-bot work that conflicts with main is reported and left to a person;
  nothing rebases it automatically.
- "The automation's next run" means the automatic-merge automation's existing schedule; this feature
  does not change how often it runs.
- Which updates may merge automatically (groups, paths, packages) stays exactly as feature 117 left
  it.
- The automatic-merge account and the CI digest account already exist with suitable access, including
  what is needed to add and remove a label; this feature names them as settings and does not change
  what they may do.
- The four permissions listed for the bot account are the ones BELAY's dependency bot uses, each
  measured as needed on this repository's forge.
- How the automation learns which account is its own, and how a non-bot commit is detected, are for
  planning.
- Whether this repository's dependency bot really discards other people's commits on a requested
  rebase is to be measured during planning, not assumed; FR-017 holds either way.
- The repository is private and only collaborators can comment. The feature removes accidents and the
  owner/bot ambiguity; it is not a defence against a collaborator acting in bad faith.
- If BELAY later runs the dependency bot for this repository, whether it uses one account per
  repository or one shared account is BELAY's decision; this feature only ensures the change is to
  settings.

## Out of Scope

- **Eligibility rules**: which updates may merge automatically is unchanged.
- **A malicious collaborator**: defending against someone with write access who deliberately imitates
  a bot.
- **Other bots' access**: the permissions of the automatic-merge and CI digest accounts are not
  revisited.
- **Other repositories**: BELAY and any other repository running a dependency bot are not changed
  here.
- **An automated fixing agent**: BELAY's planned self-healing dependency bot is not built or adopted
  here; its commits would simply count as non-bot work.
- **A transition period**: no window in which both the owner's account and the bot account count as
  the bot.

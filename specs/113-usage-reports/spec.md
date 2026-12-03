# Feature Specification: Feature and session usage reports

**Feature Branch**: `113-usage-reports`

**Created**: 2026-12-03

**Status**: Draft

**Input**: User description: "Feature and session usage reports for the Claude Code usage dashboard, cross-linked, with links from /usage (proposal docs/proposals/PRD-UsageReports.md)"

## Context

Feature 105 captures Claude Code token usage into a store and shows it on the "Claude Code usage"
dashboard. The dashboard's **Features and their outcomes** table says how much a feature cost, but
not where the tokens went or whether that was a lot. Today those answers come from asking a Claude
Code session to query the store and write them up by hand: the weighted total split by token type
and weight, the sessions that contributed, the activity mix and the outcomes. A feature's figure also
counts only the turns attributed to it, so the rest of those sessions' usage is invisible. And
nothing links from a usage answer in Claude Code to a report.

The developer will use these reports after a feature merges, for two things: to see where the tokens
went, and to judge whether the feature (or a session) was unusually expensive compared with typical
work of the same kind.

Terms used below:

- **Weighted tokens**: raw tokens of each type multiplied by that type's relative price (input = 1),
  from the dated weight table. A comparison measure, not a bill.
- **Bucket**: relative to a feature F, each model call of a session falls in exactly one of
  *this feature* (its turn is attributed to F), *other features* (attributed to another feature) or
  *no feature* (work on `main`, unattributed turns, calls with no turn).
- **Typical**: the median, with the 10th–90th percentile range and the sample size n, over comparable
  work (defined per report below).
- **Kind**: a feature is `spec` (has a spec folder) or `no-spec`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See where a feature's tokens went (Priority: P1)

After a feature merges, the developer clicks it in **Features and their outcomes** and a feature
report opens. It shows the feature's weighted total, split by token type (raw tokens, weight,
weighted tokens, share), by contributing session and by activity, plus the outcomes: commits, lines,
tasks, CI runs, backlog items closed, the pull request. It also shows the full usage of the sessions
that worked on the feature, in three buckets, so usage outside the feature is visible too.

**Why this priority**: This is the hand-written write-up the developer asks for today. Without it no other
story has a page to land on.

**Independent Test**: Seed a store with one feature worked on by two sessions, one of which also did
work on `main`. Open the feature report for it: the token-type rows sum to the main table's weighted
figure, the sessions table lists both sessions, and the buckets sum to the two sessions' totals.

**Acceptance Scenarios**:

1. **Given** the main dashboard, **When** the developer clicks a feature in **Features and their
   outcomes**, **Then** the feature report opens with that feature selected.
2. **Given** a feature report, **When** it loads, **Then** the feature's weighted total equals that
   feature's weighted figure in the main table, and its token-type rows (input, output, cache read,
   5-minute cache write, 1-hour cache write) show raw tokens, the weight, weighted tokens and share of
   weighted, summing to that total.
3. **Given** a feature worked on by sessions that also did other work, **When** the report loads,
   **Then** it shows those sessions' full usage as *this feature*, *other features* and *no feature*,
   and the three sum to the sessions' totals for every token type.
4. **Given** a feature report, **When** the developer picks one session in its session picker (or
   clicks its row), **Then** the token types, activities and buckets show that session's part only.
5. **Given** a feature report, **When** it loads, **Then** the weights' as-of date and source are
   shown, and weighted figures are labelled as a comparison measure, not a bill.

---

### User Story 2 - Judge whether a feature was unusually expensive (Priority: P1)

Beside each headline number and outcome ratio, the feature report shows the typical value for merged
features of the same kind: the median, the 10th–90th percentile range and n. The main table gets ratio
columns (per task, per commit, per 100 lines changed, rework share, CI-diagnosis share) so features can
be sorted against each other. The existing **Efficiency by kind** panel is replaced by the same
median-based typical, so the dashboard shows one definition.

**Why this priority**: Comparison is half the reason for the report. "11M weighted" means
nothing without "typical 7.4M".

**Independent Test**: Seed six merged spec features with known values within 90 days of one another
and one older feature. Open the report for the newest: the typical values equal the hand-computed
medians over the right features, and the older one is excluded.

**Acceptance Scenarios**:

1. **Given** at least 3 merged features of the same kind in the 90 days ending at this feature's merge
   date, **When** the report loads, **Then** each compared metric shows "typical X (p10–p90, n=N)".
2. **Given** fewer than 3 such features, **When** the report loads, **Then** it shows "too few to
   compare (n=N)" in place of the typical value.
3. **Given** a feature merged some time ago, **When** later features merge, **Then** its typical values
   do not change.
4. **Given** an unmerged feature, **When** the report loads, **Then** typical values use the 90 days
   ending now.
5. **Given** the main dashboard, **When** it loads, **Then** **Features and their outcomes** shows the
   five ratio columns and **Efficiency by kind** shows, per kind, the median (p10–p90, n) over the
   last 90 days in place of the old pooled, all-time figure.
6. **Given** a feature without a task list, **When** ratios are computed, **Then** its per-task value is
   empty and it is left out of the per-task typical, but a feature with no CI-diagnosis work has a
   CI-diagnosis share of 0 and counts.

---

### User Story 3 - See how one session went (Priority: P2)

A session report shows one session's whole usage: split by the features it worked on plus *no
feature* (each feature linking to its feature report with this session selected), by token type, by
activity, and turn by turn over time with context size. Session measures (context floor, cache-read
ratio, idle tax, context growth, compactions, tool output per turn, subagent share, rework share and
others the store already computes) each sit beside the typical value for sessions with the same
dominant activity.

**Why this priority**: Most sessions are part of a feature, and the feature report covers them.
The session report adds sessions spent on `main` and the session-level view.

**Independent Test**: Seed a session that split its work between a feature and `main`. Open its report:
the feature row and the no-feature row sum to the session's total, and the feature row links to the
feature report with the session selected.

**Acceptance Scenarios**:

1. **Given** a session, **When** its report opens, **Then** it shows one row per feature it worked on
   plus *no feature*, summing to its totals for every token type.
2. **Given** a feature row on the session report, **When** clicked, **Then** the feature report opens
   with that feature and this session selected.
3. **Given** a session row on the feature report, **When** its link is clicked, **Then** the session
   report opens for that session.
4. **Given** at least 5 sessions with the same dominant activity in the 28 days before this session
   started, **When** the report loads, **Then** each session measure shows its typical value;
   with fewer, it shows "too few to compare (n=N)".
5. **Given** a session whose capture was partial, **When** its report loads, **Then** the partial status
   is shown.

---

### User Story 4 - Get the report links from Claude Code (Priority: P2)

When the developer asks Claude Code about a session's usage, the answer includes the session report
link and, for each feature the session worked on, the feature report link with the session selected.
A session with no feature work gets the session report link only.

**Why this priority**: The developer is in Claude Code when the question comes up; the link removes
the hunt through Grafana.

**Independent Test**: With the Grafana address configured, ask for this session's usage: the output
lists a session report link and one feature report link per feature, largest first. Without it, the
output says the address is not configured and nothing else changes.

**Acceptance Scenarios**:

1. **Given** the Grafana address is configured and the session worked on two features, **When** the
   developer asks about the session's usage, **Then** the answer lists the session report link and two
   feature report links, largest share first, each with the session selected.
2. **Given** a session with no feature work, **When** asked, **Then** only the session report link is
   given.
3. **Given** the session has not yet been shipped to the store, **When** asked, **Then** the links are
   still given, with a note that the reports show the store as of the last sync (up to 15 minutes
   behind).
4. **Given** the Grafana address is not configured, **When** asked, **Then** the answer says so and
   points to the runbook, and the rest of the usage answer is unchanged.
5. **Given** the usage health check, **When** run, **Then** it reports whether the Grafana address is
   set.

### Edge Cases

- A feature with no sessions yet (collected from the forge but never worked on in a captured session):
  the report shows zeros and empty tables, not errors.
- A session with calls whose turn is unknown (a subagent call with no parent turn): those calls are
  in *no feature*, as feature 105 defines.
- A feature whose branch name was reused: each feature is its own entry, as feature 105 defines.
- The weight table is empty: everything is unweighted (all weights 1), the same as the main dashboard,
  and the weights line says so.
- A session picked on the feature report that did not work on that feature: it is not offered (the
  picker lists only that feature's sessions).
- On the feature report with one session picked, typical values are hidden, because they describe
  whole features.
- A feature that is open, closed or abandoned (not merged): it is reported, uses the 90 days ending
  now for its typical values, and is never part of any typical sample.

## Requirements *(mandatory)*

### Functional Requirements

**Feature report**

- **FR-001**: The dashboard MUST offer a feature report, opened from a link on each feature in
  **Features and their outcomes**, with that feature selected; the report MUST also let the developer
  pick any feature.
- **FR-002**: The feature report MUST show the feature's raw and weighted tokens per token type
  (input, output, cache read, 5-minute cache write, 1-hour cache write) with the weight applied and
  each type's share of the weighted total, summing exactly to the feature's figure in the main table.
- **FR-003**: The feature report MUST show the weights' as-of date and source, and MUST label weighted
  figures as a comparison measure, not a bill.
- **FR-004**: The feature report MUST list each session that worked on the feature with its start, its
  turns and model calls, and its tokens in each bucket, and its share of the feature's weighted total.
- **FR-005**: The feature report MUST show the full usage of the feature's sessions in the three buckets,
  and the buckets MUST sum to those sessions' totals for every token type.
- **FR-006**: The feature report MUST show the feature's activity mix (turns, weighted tokens, share per
  activity), with an activity the feature never did shown as 0.
- **FR-007**: The feature report MUST show outcomes: commits, lines added and removed, tasks done of
  total (or "n/a" without a task list), CI runs red and green, backlog items closed, the pull request
  number and state, and the merge date.
- **FR-008**: The feature report MUST let the developer narrow it to one of the feature's sessions; then
  the token types, activities and buckets MUST show that session's part, and typical values MUST be
  hidden.
- **FR-009**: The feature report MUST report a feature over its whole life, regardless of the
  dashboard's time range.

**Comparison**

- **FR-010**: For each compared feature metric, the feature report MUST show the typical value as the
  median, 10th and 90th percentile and n over **merged** features of the **same kind** merged in the
  **90 days ending at this feature's merge date** (ending now if it is not merged). The feature itself
  is included if merged.
- **FR-011**: When n is below 3, the feature report MUST show "too few to compare (n=N)" in place of
  a typical value.
- **FR-012**: The compared feature metrics MUST be: weighted tokens, raw tokens, sessions, turns, model
  calls, weighted per task done, weighted per commit, weighted per 100 lines changed, rework share,
  CI-diagnosis share, commits, lines changed, red CI runs, and each activity's share. Tasks, green CI
  runs and backlog items closed are shown but not compared.
- **FR-013**: A share MUST be 0, and counted, when the feature had none of it; a ratio MUST be empty, and
  left out of the sample, only when its denominator is zero or undefined (per task with no task list or
  no task done; per commit with no commits; per 100 lines with no lines changed).
- **FR-014**: The headline, typical values and ratios MUST use only the feature's own (this-feature)
  usage, so they match the main table.
- **FR-015**: **Features and their outcomes** MUST add columns for weighted per task done, per commit,
  per 100 lines changed, rework share and CI-diagnosis share.
- **FR-016**: **Efficiency by kind** MUST be replaced by a per-kind panel showing the median (p10–p90,
  n) of weighted tokens, weighted per task done, weighted per merged PR and rework share over merged
  features of that kind in the 90 days ending now, computed by the same definition as FR-010.

**Session report**

- **FR-017**: The dashboard MUST offer a session report for one session, with a picker listing recent
  sessions newest first.
- **FR-018**: The session report MUST show the session's usage per feature it worked on plus *no
  feature*, summing to its totals for every token type; each feature MUST link to that feature's report
  with this session selected.
- **FR-019**: The session report MUST show the session's tokens per token type (with weights), its
  activity mix, and its turns over time with each turn's weighted tokens, feature and context size at
  its start.
- **FR-020**: The session report MUST show the session's start and end, turns, model calls, compactions,
  dominant activity and capture status.
- **FR-021**: The session report MUST show each session measure the store already computes per session
  beside its typical value: the median, 10th and 90th percentile and n over sessions with the same
  dominant activity that started in the **28 days ending at this session's start**, or "too few to
  compare (n=N)" when n is below 5.
- **FR-022**: Each session on the feature report MUST link to that session's report.
- **FR-023**: The session report MUST report the whole session, regardless of the dashboard's time range.

**Links from Claude Code**

- **FR-024**: The usage command MUST accept a configured Grafana base address and, when asked about a
  session, print the session report link and one feature report link (with the session selected) per
  feature the session worked on, largest weighted share first.
- **FR-025**: A session with no feature work MUST get the session report link only.
- **FR-026**: The links MUST be printed even when the session has not yet been shipped to the store, with
  a note that the reports show the store as of the last sync.
- **FR-027**: Without a configured Grafana address, the usage command MUST say the address is not
  configured and point to the runbook, and the rest of its output MUST be unchanged.
- **FR-028**: The usage health check MUST report whether the Grafana address is configured.
- **FR-029**: The `usage` skill MUST tell the session to pass the report links on whenever it answers
  about a session's usage.

**Integrity**

- **FR-030**: Every calculation behind the reports and the new columns (weights, buckets, breakdowns,
  ratios, typical values) MUST be defined once in the store and read by the dashboards and the usage
  command; none may exist only in a dashboard.
- **FR-031**: The dashboards MUST keep reading the store only through its read-only views, with the
  existing read-only login, and MUST NOT become the default data source.
- **FR-032**: The store changes MUST apply to a running store without dropping or reordering anything
  existing.
- **FR-033**: The runbook and the knowledge pages citing the changed files MUST be updated in the same
  change.

### Key Entities

- **Feature report**: one feature over its whole life, optionally narrowed to one of its sessions.
- **Session report**: one session over its whole life.
- **Bucket**: a session's usage relative to a feature: this feature / other features / no feature.
- **Typical value**: median, p10, p90 and n of one metric over a comparison sample; for a feature, the
  merged features of the same kind in its 90-day window; for a session, the sessions of the same dominant
  activity in its 28-day window.
- **Feature ratios**: per feature, weighted per task done / per commit / per 100 lines changed, rework
  share and CI-diagnosis share.
- **Report link**: an address of a report with its feature and/or session selected.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For every feature, the feature report's weighted total equals the main table's figure
  for that feature, exactly.
- **SC-002**: For every session, the buckets sum to the session's totals for every token type, exactly.
- **SC-003**: From the main dashboard, the developer reaches a feature's report in one click, and from
  there any of its sessions' reports in one more click, and back.
- **SC-004**: From a usage answer in Claude Code, the developer reaches the session report and each
  relevant feature report in one click.
- **SC-005**: The developer can answer "where did this feature's tokens go?" (by token type, session,
  activity and bucket) and "was it unusual for its kind?" from the feature report alone, without asking
  a Claude Code session to query the store.
- **SC-006**: Every typical value shown can be reproduced by hand from the features (or sessions) in
  its window, and no typical value is shown from fewer than 3 features or 5 sessions.
- **SC-007**: A merged feature's typical values are the same a month later as on the day it merged.

## Assumptions

- The reports live on the existing production Grafana in `prod-observability`, reached over the
  tailnet, beside the existing dashboard; access is as today.
- The 90-day window for features and the 28-day window for sessions (the window the store's session
  baseline already uses) are long enough to hold a meaningful sample; the n shown makes a thin sample
  visible.
- The session picker lists recent sessions; older sessions are reached through links or by id.
- The Grafana base address is not a secret and is configured the same way as the other usage settings
  in the dev container.
- Weighted figures use the latest weights, as the existing dashboard does; a weight change re-weights
  history.
- Side-by-side comparison of two chosen features or sessions, narrative interpretation of the numbers,
  and changes to how usage is captured, attributed or weighted are out of scope.

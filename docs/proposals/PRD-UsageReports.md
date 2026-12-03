# PRD — Feature and session usage reports

**Status**: Draft for review · **Date**: 2026-12-03 · **Author**: Steven Watson (with Claude)
**Repository**: `jumbleknot/mcm`
**Input to**: a numbered spec (`specs/NNN-usage-reports/`).
**Builds on**: feature 105 (`specs/105-cc-token-usage-capture/`): the usage store, its views, the
"Claude Code usage" Grafana dashboard, `scripts/cc-usage.mjs` and the `usage` skill.

---

## 1. Problem

The "Claude Code usage" dashboard ends with a **Features and their outcomes** table: one row per
feature with sessions, turns, weighted tokens and outcome counts. It answers "how much", not "where
did it go" or "is that a lot". Today both answers come from asking a Claude Code session to query the
store and write them up by hand: the weighted total split by token type and weight, the sessions that
contributed, the activity mix and the outcomes. That write-up is the model for these reports.

That write-up also exposed a gap. A feature's figure covers only the turns attributed to it, so a
session that spent 90% on the feature and 10% on something else shows only the 90%. The
developer cannot see the whole of what those sessions used, or open a report for a session from
inside Claude Code.

## 2. Why

After a feature merges, the developer wants to:

1. **See where the tokens went.** Which token types, sessions and activities produced the feature's
   total, and what else those sessions spent tokens on.
2. **Judge whether it was unusually expensive.** Compare the feature with a typical feature of the
   same kind, rank features against each other, and compare a session with typical sessions of
   the same activity.
3. **Get there from Claude Code.** Asking `/usage` about a session gives links to the reports.

## 3. Goals, non-goals, anti-goals

**Goals**

- G1: **Feature report.** Clicking a feature in **Features and their outcomes** opens a report for
  it: token types, sessions, activities and outcomes, with typical values for the same kind.
- G2: **All of the sessions' usage.** The feature report covers every token of every session that
  worked on the feature, in three buckets: *this feature*, *other features* and *no feature*.
- G3: **Session report.** A second report for one session: its usage in the same three buckets
  (by feature), token types, activities, turns over time and session health metrics, with
  typical values for sessions of the same activity.
- G4: **Cross-linked.** Each session on the feature report links to its session report. Each
  feature on the session report links to that feature's report with the session selected.
- G5: **`/usage` links.** When asked about a session, the `usage` skill gives the session report
  link and, for each feature the session worked on, the feature report link with that session
  selected.
- G6: **Ratio columns** in **Features and their outcomes**, so features can be sorted against each
  other; **Efficiency by kind** is replaced by the median-based typical.
- G7: Every calculation (weights, buckets, ratios, typical values) is defined once, in tested store
  views, and read by the dashboards and the CLI. No calculation lives only in dashboard JSON.

**Non-goals**

- Picking a second feature or session to compare side by side.
- Narrative interpretation ("this looks like the planning session"). The reports show numbers.
- Changing how usage is captured, attributed or weighted.

**Anti-goals** (failures even if it technically works)

- A "typical" figure from too few features or sessions, shown as if it were meaningful.
- A report whose feature total disagrees with the main table's row, or whose buckets do not add up to
  the sessions' totals.
- Comparing a 39-task spec feature with a one-line no-spec fix, or a planning session with an
  implementation session.
- A feature's comparison mixed up with a session's comparison on one page.

## 4. Constraints

- **Grafana reads views only.** Its login, `usage_reader`, has SELECT on `usage.v_*` views and no
  table rights (`030-roles.sql`). The guard `scripts/__tests__/dev-usage-grafana.guard.test.mjs`
  fails any panel that reads anything but `usage.v_*`. `usage.token_weights` and `usage.features` are
  tables, so the weights need a view.
- **Views change append-only.** `CREATE OR REPLACE VIEW` on a running store can only add columns at
  the end. New logic goes in new views in a new schema file (`080-…sql`), not by reordering earlier
  files.
- **Dashboards are mounted one file at a time.** `compose.prod.yaml` mounts each dashboard file into
  `/otel-lgtm/dev-usage-dashboards/` individually (a directory mount would hide the image's own
  provisioning). Each new dashboard needs its own read-only mount. The guard asserts the exact mount
  list and is updated to assert the new ones, not loosened.
- **Conservation.** Feature 105 guarantees that per-feature and no-feature totals sum to the session
  totals (SC-010). The new views must agree with `v_feature_totals` and `v_session_totals` for every
  token type.
- **The CLI does not know Grafana's address.** It reaches only the store (`MCM_USAGE_*` in
  `.devcontainer/devcontainer.json` and `.devcontainer/sandbox/devcontainer.json`). A new value
  `MCM_USAGE_GRAFANA_URL` carries it. Not a secret.
- **The store lags.** A session ships every 15 minutes, so a link to the current session may show
  data up to 15 minutes old.
- **Same-PR wiki refresh.** `openwiki/runbooks/dev-usage.md`, `openwiki/runbooks/devcontainer.md`
  and any page citing the changed files are refreshed in the same PR (V17).

## 5. Approaches considered

**How to build the feature report**

1. **Separate dashboards and new store views (chosen).** Panels are short SELECTs over views covered
   by `store-contract.test.mjs`. Defined once and tested; the CLI uses the same views.
2. **Same dashboard, SQL inside panels.** Medians and ratios would live untested in JSON and be
   duplicated. Rejected.
3. **Collapsible section in the existing dashboard.** Longer dashboard; a table click cannot open a
   section. Rejected.

**How to compare** — the developer chose **typical-of-same-kind beside each number** plus **ratio
columns in the main table** over a side-by-side two-feature picker.

**How sessions are reported** — the developer chose **two cross-linked reports** (feature and
session) over one report with both pickers. One report would show two kinds of "typical" (feature
vs. features, session vs. sessions) side by side. Its pickers would also interact badly: a feature plus
a session that never touched it gives an empty page, and reaching a session spent on `main` means
listing every `main` session.

## 6. Design

### 6.1 Buckets

Every model call of a session falls in exactly one bucket relative to a feature F:

- **this feature**: the call's turn is attributed to F;
- **other features**: attributed to another feature (named; each links to that feature's report);
- **no feature**: no feature (work on `main`, unattributed turns, calls with no turn row), as
  `v_no_feature_totals` defines it.

For one session, the three buckets sum to `v_session_totals` for every token type. For a feature,
"all sessions" means every session with at least one turn attributed to F.

### 6.2 New store views (`infrastructure-as-code/docker/dev-usage/schema/080-…sql`)

All granted SELECT to `usage_writer, usage_reader`.

- **`usage.v_token_weights`**: the latest `usage.token_weights` row (as_of, the five ratios,
  source); unweighted (all 1) if none, matching `v_call_weighted`.
- **`usage.v_session_buckets`**: one row per session × feature it touched (feature NULL for the no
  feature bucket): turns, model calls, raw tokens per type, weighted tokens, share of the session's
  weighted total. The basis for the buckets on both reports.
- **`usage.v_feature_token_breakdown`** / **`usage.v_session_token_breakdown`**: one row per
  feature (resp. session) × token type (`input`, `output`, `cache_read`, `cache_write_5m`,
  `cache_write_1h`): raw tokens, weight, weighted tokens, share of raw, share of weighted. Every row
  present, including zeros. The feature version counts only *this feature* calls, so its weighted
  column sums to `v_feature_totals.weighted_tokens`.
- **`usage.v_feature_session_breakdown`**: one row per feature × contributing session: session
  started/ended, and per bucket (this feature / other features / no feature) turns, model calls,
  raw and weighted tokens; plus share of the feature's weighted total.
- **`usage.v_feature_activity_breakdown`** / **`usage.v_session_activity_breakdown`**: per feature
  (this-feature calls) resp. per session × activity: turns, weighted tokens, share. Absent activities
  are emitted as 0.
- **`usage.v_session_turns`**: per session × turn: started_at, activity, feature, context at start,
  weighted tokens, model calls. For "turns over time".
- **`usage.v_feature_ratios`**: one row per feature: the ratios in 6.5, plus `kind`, `pr_state`,
  `merged_at`.
- **`usage.v_feature_typical`**: per feature × metric: the feature's value and the median, p10, p90
  and n over **merged** features of the **same kind** merged in the **90 days ending at this
  feature's merge date** (ending now if unmerged). So a feature's comparison does not change after it
  merges, and an old feature is compared with the work done around it.
- **`usage.v_kind_typical`**: per kind × metric over the 90 days ending **now**: the main
  dashboard's kind-level panel.
- **`usage.v_session_typical`**: per session × metric (the `v_session_metrics` metrics): the
  session's value and the median, p10, p90 and n over sessions with the **same dominant activity**
  that started in the **28 days ending at this session's start** (the window `v_baseline` uses).
- One SQL function per subject computes "typical" (`usage.feature_typical_for(kind, window_end)`,
  `usage.session_typical_for(activity, window_end)`, `STABLE`, `SECURITY INVOKER`, reading only views),
  so each definition exists once. `usage_reader` gets EXECUTE; panels still read only views.

### 6.3 Feature report — `claude-code-usage-feature.json`

"Claude Code usage — feature", uid `claude-code-usage-feature`, datasource `dev-usage-store`.
Variables: `feature` (from `v_feature_totals`, newest first, label id + branch) and `session`
(sessions that worked on the feature, default **All**, chained to `feature`). The report ignores the
time picker.

1. **Headline** (feature-only figures, matching the main table): weighted, raw, sessions, turns,
   model calls, per task done, rework share, each with "typical X (p10–p90, n=N)" or "too few to
   compare (n=N)" when n < 3; kind, PR, merge date. Beside them, **the sessions' full usage**:
   total weighted split into this feature / other features / no feature, with no typical.
2. **Token types** for this feature (raw, × weight, weighted, share), with the weights' as-of date
   and source; labelled a comparison measure, not a bill.
3. **Sessions**: one row per session, per bucket, share of the feature; each session id links to
   the session report; clicking a row sets `session`.
4. **Activities** (this feature): bar + table, with the typical share for each activity.
5. **Outcomes**: commits, lines, tasks, CI red/green, backlog closed, PR, and the ratios in 6.5, each
   with its typical value.

With `session` set, panels 1–4 show that session's part of the feature, and the typical
values are hidden: they describe whole features.

### 6.4 Session report — `claude-code-usage-session.json`

"Claude Code usage — session", uid `claude-code-usage-session`. Variable `session` (recent sessions
from `v_session_totals`, newest first, label short id + start + starting branch). Ignores the time
picker.

1. **Headline**: weighted, raw, turns, model calls, compactions, dominant activity, start/end,
   capture status (a partial capture is shown as such). Each `v_session_metrics` metric (floor
   tokens, cache-read ratio, idle tax, context growth, tool output per turn, subagent share,
   rework share…) is shown with its typical value from `v_session_typical`, hidden below **n = 5**.
2. **Buckets**: one row per feature the session worked on, plus "no feature"; turns, weighted,
   share; each feature links to its feature report with `var-session` set to this session.
3. **Token types** for the whole session.
4. **Activities** for the whole session.
5. **Turns over time**: weighted tokens per turn, coloured by feature, with context size at each
   turn's start.

### 6.5 Ratios (in `v_feature_ratios`, shown in the feature report and the main table)

- weighted per task done (NULL when no task list or none done)
- weighted per commit (NULL when 0 commits)
- weighted per 100 lines changed, added + removed (NULL when 0)
- rework share (as `v_feature_efficiency`)
- CI-diagnosis share (0 when there was no `ci-diagnosis` work)

### 6.6 Main dashboard

- **Features and their outcomes** joins `v_feature_ratios`, adds the five ratio columns, and the
  feature column links to `/d/claude-code-usage-feature?var-feature=${__value.raw}`.
- **Efficiency by kind (like with like)** is replaced: it reads `v_kind_typical` and shows, per
  kind, the median (p10–p90, n) of weighted tokens, per task done, per merged PR and rework share.
  `usage.v_feature_efficiency` stays in the store (no panel or CLI command reads it; only its
  contract test does) and its data-model entry is marked superseded.

### 6.7 `/usage` links (`scripts/cc-usage.mjs`, the `usage` skill)

- New setting `MCM_USAGE_GRAFANA_URL` (Grafana's base URL), added to both devcontainer files beside
  the other `MCM_USAGE_*` values; `doctor` reports whether it is set.
- `now --session <id>` and `sessions` (per row with `--json`) print a **Reports** block: the session
  report URL and one feature report URL per feature the session worked on (from
  `v_session_buckets`, largest first), each with `var-session=<id>`. A session with no feature work
  gets the session report link only. The links are printed even before the session's first sync,
  with a note that the report shows the store as of the last sync (up to 15 minutes behind).
- Without `MCM_USAGE_GRAFANA_URL`, the block says the URL is not configured and points to the
  runbook; the rest of the output is unchanged.
- The `usage` skill tells the session to pass the links on whenever it answers about a session.

### 6.8 Wiring and tests

- `compose.prod.yaml`: two more read-only single-file mounts.
- `dev-usage-grafana.guard.test.mjs`: assert the new mounts; apply the views-only and datasource
  rules to all three dashboards; assert the cross-links (table → feature report, feature report →
  session report, session report → feature report with `var-session`) target the right uids and
  variables; assert each report's panel coverage.
- `store-contract.test.mjs`: the new views exist and are readable by `usage_reader`; buckets conserve
  to `v_session_totals` per token type; feature-only breakdowns conserve to `v_feature_totals`;
  per-session turns sum to the feature's turns; typical values exclude non-merged features, out-of-
  window features or sessions and NULL metrics; a feature merged long ago keeps its values when
  later features merge; `v_kind_typical` and `v_feature_typical` agree for a feature merged now;
  n below the threshold is reported as such. Tests seed dates relative to a fixed clock.
- `scripts/__tests__`: the Reports block, with and without the URL, for a session with features and
  one without.

## 7. Calls made by Claude (developer to confirm)

- **Feature "typical"**: median with p10–p90 over merged features of the same kind, 90-day window
  ending at the feature's merge date (developer's decision), hidden below n = 3.
- **Session "typical"**: same dominant activity, the 28 days ending at the session's start (the
  `v_baseline` window, anchored like the feature window), hidden below n = 5 (the `usage` skill
  already treats fewer than 5 sessions as no trend).
- The feature being viewed counts in its own kind's sample if merged.
- The feature report's headline, typical values and ratios use **this-feature** figures only, so
  they match the main table; the sessions' full usage is shown beside them with no typical.
- **Zero vs missing**: a share is a real 0 when the feature or session had none of it, and it
  counts. A metric is missing (NULL, left out of the sample) only when its denominator is undefined.
- **Metrics compared for a feature**: the headline seven, the five ratios, commits, lines changed,
  red CI runs, and each activity share (`metric = 'activity:<name>'`). Tasks, green CI runs and
  backlog items closed are shown but not compared.
- **Turns** always means rows of `usage.turns`.
- Reports ignore the dashboard time range.

## 8. Left to the builder

Panel types and sizes, colours, unit formatting, variable label wording, how the "no feature"
bucket is styled, and how many recent sessions the session picker lists.

# Research: Feature and session usage reports (113)

Every decision below resolves an unknown from the plan's Technical Context. The developer's
decisions from the proposal (`docs/proposals/PRD-UsageReports.md`) are restated as such; the rest
are this plan's calls.

## R1. Where "typical" is computed: one SQL function per subject, read through views

- **Decision**: Two `STABLE`, `SECURITY INVOKER` SQL functions in schema `usage`:
  `usage.feature_typical_for(kind usage.feature_kind, window_end timestamptz)` and
  `usage.session_typical_for(activity text, window_end timestamptz)`, each returning
  `(metric text, median numeric, p10 numeric, p90 numeric, n bigint)`. They read only views
  (`v_feature_metric_values`, `v_session_metric_values`). The views `v_feature_typical`,
  `v_kind_typical` and `v_session_typical` call them with `LATERAL`. `usage_reader` and `usage_writer`
  get `EXECUTE`.
- **Rationale**: FR-030 requires one definition. Two windows use the feature definition, one ending at
  the feature's merge date and one ending now, so the definition has to be parameterised by
  window end. A view cannot take a parameter; a function can. `SECURITY INVOKER` keeps
  `usage_reader`'s rights unchanged: it can still read only views.
- **Alternatives**: (a) The same `percentile_cont` SQL copied into the three views: three definitions,
  rejected (FR-030). (b) A materialised table of typical values refreshed on a schedule: stale, adds a
  writer and a scheduler. Rejected.

## R2. The metric sample: a long-format view per subject

- **Decision**: `v_feature_metric_values (feature_id, kind, pr_state, merged_at, metric, value)` has one
  row per feature × compared metric (FR-012), with activity shares as `activity:<name>` over **every
  activity seen in the store**, 0 where the feature had none (FR-013). `v_session_metric_values
  (session_id, activity, started_at, metric, value)` unpivots `v_session_metrics` exactly as
  `v_baseline`'s `vals` CTE does. NULL values stay in the view, and the functions drop them
  (`WHERE value IS NOT NULL`).
- **Rationale**: A long format makes the function a single `GROUP BY metric`. The report's "this feature"
  column and the sample come from the same rows, so they cannot drift apart.
- **Alternatives**: wide rows with one `percentile_cont` per column: about 20 columns, each needing its
  own percentile call. Rejected: verbose, and activity shares are open-ended.

## R3. Windows and thresholds (developer decisions, restated)

- Feature sample: `pr_state = 'merged'`, same kind, `merged_at` in `(window_end − 90 days, window_end]`,
  where `window_end = COALESCE(merged_at, now())` of the viewed feature. Inclusive at the end, so a
  merged feature is in its own sample. Shown when n ≥ 3.
- Kind panel: the same function with `window_end = now()`.
- Session sample: dominant activity equal, `started_at` in `(window_end − 28 days, window_end]` with
  `window_end` = the viewed session's `started_at` (inclusive, so it is in its own sample, consistent
  with features). Shown when n ≥ 5.
- Thresholds live in the views as columns (`enough boolean`), so the dashboards and the CLI read the same
  decision rather than repeating the 3 and the 5.

## R4. Buckets

- **Decision**: `v_session_buckets (session_id, feature_id NULL = no feature, turns, model_calls, five
  token columns, total_tokens, weighted_tokens, share)` over `v_call_attributed` (which already sends a
  call with no turn row to `feature_id IS NULL`), with `turns` counted from `usage.turns`
  (`(session_id, turn_seq)`, FR "Turns" call). The feature report derives *this / other / no feature*
  per session by comparing `feature_id` with the viewed feature: `v_feature_session_breakdown`
  does that once, in the store.
- **Rationale**: Conservation per session is then a property of one view (SC-002) and is tested directly.

## R5. Contract-test isolation on a shared store

- **Decision**: `store-contract.test.mjs` shares one store across tests, so the typical-value tests seed
  features merged in **2031** (no other test data within 90 days) and sessions with a **unique
  activity** string. They call `feature_typical_for('spec', '2031-…')` and read
  `v_feature_typical?feature_id=eq.<seeded>`, and they compute the expected medians by hand from the
  seeded values. `v_kind_typical` (ending now) is checked for equality with
  `feature_typical_for(kind, now())` run as `usage_reader`, not against fixed numbers.
- **Rationale**: Dates relative to `now()` would be polluted by the US3 seeds (merged 2026-11-19) and
  would change from day to day. A far-future window is stable, and every assertion holds whatever the
  date the suite runs on.

## R6. Dashboard mechanics (Grafana in `grafana/otel-lgtm:0.41.1`)

- **Variables**: `feature`, a query variable over `v_feature_totals` (`__value` = feature_id, `__text` = id ·
  branch, newest first). `session` on the feature report, a query variable over
  `v_feature_session_breakdown` for `$feature`, `includeAll` with `allValue = 'all'`; panels filter
  with `('$session' = 'all' OR session_id::text = '$session')`. `session` on the session report: the
  latest 200 sessions from `v_session_totals`.
- **Links**: table field overrides with `links`:
  - main table feature → `/d/claude-code-usage-feature/feature?var-feature=${__value.raw}`;
  - feature report session id → `/d/claude-code-usage-session/session?var-session=${__value.raw}`,
    plus a second link "this feature only" → the same feature report with `var-session` set;
  - session report feature → `/d/claude-code-usage-feature/feature?var-feature=${__value.raw}&var-session=${session}`.

  Relative links keep the host out of the repository.
- **Time range**: report panels never use `$__timeFilter`, and the reports set `timepicker.hidden: true`
  (FR-009, FR-023).
- **Typical display**: a "Compared with typical" table (metric, this feature, typical, p10, p90, n, note
  "too few to compare (n=N)" when not enough). It is hidden when `$session` ≠ all, through the panel
  query returning no rows (`WHERE '$session' = 'all'`), plus a text panel explaining why.
- **Rationale**: Stat panels with a typical subtitle would need per-panel transforms for each metric.
  One table carries every comparison, is greppable by the guard, and its query runs as-is in the
  contract test.

## R7. Panel SQL runs as `usage_reader` in the contract test, for all three dashboards

- **Decision**: Extend the existing test (`every Grafana panel query runs as usage_reader`) to all three
  dashboard files. It substitutes `$feature`, `$session` and `${…}` with seeded ids, `$__timeFilter(...)`
  with `true`, and runs each query, variable queries included.
- **Rationale**: That test is the only thing that catches a panel naming a column that does not exist.

## R8. Links from the CLI, and the redaction exception (developer decision)

- **Decision**: New env `MCM_USAGE_GRAFANA_URL` (Grafana base URL). A pure module
  `scripts/lib/cc-usage/report-links.mjs` builds `{ session: url, features: [{ feature_id, share, url }] }`.
  `now` appends a **Reports** block, and `sessions --json` adds `session_report_url` per row.
  **The link lines are printed unredacted**: the developer ruled that a host in the chat is fine and
  only the repository must never hold it. Every other line stays redacted (feature 105 FR-021). Doctor
  prints `grafana url: set` or `grafana url: not set` without the value.
- Feature links come from `v_session_buckets` (largest weighted share first). If the store is
  unreachable or has not seen the session, only the session link is printed, with the note
  `reports show the store as of the last sync (≤ 15 min behind)`.
- Tests use `http://grafana.example.test:3000`, never a tailnet name. The leak gate and
  `check-topology-scrub.mjs` stay green.
- **Alternatives**: path-only links (not clickable) and a short MagicDNS name. Both were offered and
  rejected by the developer.

## R9. Dev container wiring

- **Decision**: `"MCM_USAGE_GRAFANA_URL": "${localEnv:MCM_USAGE_GRAFANA_URL}"` beside the other two
  `MCM_USAGE_*` URLs in both `.devcontainer/devcontainer.json` and `.devcontainer/sandbox/devcontainer.json`.
  On the sandbox path, the "eight since feature 105" count becomes nine. It is not a secret, so it does
  not go in `--env-file`. Runbook step: add it to `~/.mcm-sandbox-env` and the host env.
- **Rationale**: It is the same kind of value (tailnet topology, from the host env, never committed) as
  `MCM_USAGE_INGEST_URL`.

## R10. "Efficiency by kind" replacement (developer decision)

- **Decision**: The panel reads `v_kind_typical` for `weighted_tokens`, `weighted_per_task_done`,
  `rework_share`. "Per merged PR" is the median of `weighted_tokens` over merged features, the same
  sample, and is labelled so. `v_feature_efficiency` stays (append-only store, FR-032); nothing on a
  dashboard reads it; its 105 data-model entry is marked superseded by 113.

## R11. Dashboard mounts and the guard

- **Decision**: Two more single-file `:ro` mounts in `compose.prod.yaml`
  (`/otel-lgtm/dev-usage-dashboards/claude-code-usage-{feature,session}.json`). The provider already
  loads the whole directory. `dev-usage-grafana.guard.test.mjs` asserts the five-file mount list and
  extends its views-only, datasource, coverage and link assertions to all three dashboards
  (AGENTS.md: update a guard at the cause, never loosen it).

## R12. Docs and wiki in the same PR

- `docs/runbooks/dev-usage.md`: the reports, the new env value, the apply log line for `080`.
- `specs/105-cc-token-usage-capture/data-model.md`: `v_feature_efficiency` marked superseded.
- Wiki pages whose `resource` changes, found by `node scripts/wiki-refresh.mjs --stale` after the
  edits (expected: `openwiki/runbooks/dev-usage.md`, `openwiki/runbooks/devcontainer.md`).

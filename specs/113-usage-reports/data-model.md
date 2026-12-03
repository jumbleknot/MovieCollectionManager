# Data model: Feature and session usage reports (113)

No new tables. Everything is views and two functions in a new schema file,
`infrastructure-as-code/docker/dev-usage/schema/080-usage-reports.sql`, applied after `070` by the
existing schema-init (every `*.sql` in name order, idempotent, `CREATE OR REPLACE`). All views are
granted `SELECT` to `usage_writer, usage_reader`, and the functions `EXECUTE` to both.

Token types throughout: `input`, `output`, `cache_read`, `cache_write_5m`, `cache_write_1h`.
"Weighted" uses the latest `token_weights` row, as `v_call_weighted` does.

## Views

### `usage.v_token_weights`

The weights the dashboards show. One row.

| column | type | notes |
| --- | --- | --- |
| as_of | date | NULL when no weight row exists |
| input, output, cache_read, cache_write_5m, cache_write_1h | numeric | 1 when no weight row exists |
| source | text | `'unweighted (no weight row)'` when none |

### `usage.v_session_buckets`

One row per session × feature it touched, plus one with `feature_id IS NULL` (no feature) when any
of its calls are unattributed.

| column | type | notes |
| --- | --- | --- |
| session_id | uuid | |
| feature_id | text NULL | NULL = no feature |
| turns | bigint | rows of `usage.turns` with this session and feature (no-feature: `feature_id IS NULL`) |
| model_calls | bigint | |
| input_tokens … cache_write_1h_tokens | bigint | |
| total_tokens | bigint | |
| weighted_tokens | numeric | |
| share | numeric(4dp) | of the session's weighted total |

**Invariant (SC-002)**: per session, Σ over rows = `v_session_totals` for each token column and
`weighted_tokens`.

### `usage.v_feature_session_breakdown`

One row per feature × session that has ≥ 1 turn attributed to the feature.

| column | type | notes |
| --- | --- | --- |
| feature_id, session_id | | |
| started_at, ended_at, starting_branch | | from `v_session_totals` |
| this_turns, this_model_calls, this_total_tokens, this_weighted | | the feature's bucket |
| other_turns, other_total_tokens, other_weighted | | other features |
| none_turns, none_total_tokens, none_weighted | | no feature |
| session_total_tokens, session_weighted, session_model_calls, session_turns | | from `v_session_totals` |
| share_of_feature | numeric(4dp) | this_weighted / the feature's weighted |

**Invariants**: this + other + none = session totals; Σ this_weighted over sessions =
`v_feature_totals.weighted_tokens`; Σ this_turns = `v_feature_totals.turns`.

### `usage.v_feature_session_token_breakdown` / `usage.v_feature_session_activity`

One session's part of a feature (FR-008), for the feature report when `$session` is set. The same
columns as `v_feature_token_breakdown` (resp. `v_feature_activity_breakdown`), plus `session_id`,
over that session's this-feature calls only. **Invariants**: Σ over token types of weighted =
`v_feature_session_breakdown.this_weighted`; Σ over sessions per type = `v_feature_token_breakdown`;
activity turns sum to `this_turns`.

### `usage.v_feature_token_breakdown` / `usage.v_session_token_breakdown`

One row per feature (resp. session) × token type; all five rows are always present.

| column | type | notes |
| --- | --- | --- |
| feature_id (resp. session_id) | | |
| token_type | text | one of the five, with `ord` 1–5 for ordering |
| raw_tokens | bigint | feature: this-feature calls only |
| weight | numeric | |
| weighted_tokens | numeric | raw × weight |
| share_of_raw, share_of_weighted | numeric(4dp) | 0 when the total is 0 |

**Invariant**: feature Σ weighted = `v_feature_totals.weighted_tokens`; session Σ weighted =
`v_session_totals.weighted_tokens`.

### `usage.v_feature_activity_breakdown` / `usage.v_session_activity_breakdown`

One row per feature (resp. session) × **every activity seen in the store** (plus `unclassified`); 0
where it did none.

| column | type |
| --- | --- |
| feature_id (resp. session_id), activity | |
| turns | bigint (rows of `usage.turns`) |
| weighted_tokens | numeric |
| share | numeric(4dp) |

### `usage.v_session_turns`

One row per turn of a session, for "turns over time".

| column | notes |
| --- | --- |
| session_id, turn_seq, started_at | |
| activity, feature_id | NULL feature = no feature |
| context_tokens_at_start, model_calls, total_tokens, weighted_tokens | from `v_turn_totals` |

### `usage.v_feature_ratios`

One row per feature.

| column | NULL when |
| --- | --- |
| feature_id, kind, pr_state, merged_at | |
| weighted_tokens | never (0) |
| weighted_per_task_done | `tasks_total` NULL or `tasks_done` = 0 |
| weighted_per_commit | `commits` = 0 |
| weighted_per_100_lines | `lines_added + lines_removed` = 0 |
| rework_share | never; 0 without a red run (weighted at/after `first_red_at` ÷ weighted; 0 when weighted = 0) |
| ci_diagnosis_share | never; 0 without `ci-diagnosis` work |

### `usage.v_feature_metric_values`

The sample source and the "this feature" values. One row per feature × metric.

Metrics (FR-012): `weighted_tokens`, `raw_tokens`, `sessions`, `turns`, `model_calls`,
`weighted_per_task_done`, `weighted_per_commit`, `weighted_per_100_lines`, `rework_share`,
`ci_diagnosis_share`, `commits`, `lines_changed`, `ci_runs_red`, and `activity:<name>` for every
activity. Columns: `feature_id, kind, pr_state, merged_at, metric, value (numeric NULL)`.

### `usage.v_session_metric_values`

`session_id, activity (dominant), started_at, metric, value`: `v_session_metrics` unpivoted, with the
same metric list as `v_baseline`.

### `usage.v_feature_typical`

One row per feature × metric.

| column | notes |
| --- | --- |
| feature_id, kind, metric, value | the feature's own value |
| window_end | `COALESCE(merged_at, now())` |
| median, p10, p90 | NULL when n = 0 |
| n | sample size |
| enough | `n >= 3` |

### `usage.v_kind_typical`

`kind, metric, median, p10, p90, n, enough`: `feature_typical_for(kind, now())` for both kinds.

### `usage.v_session_typical`

`session_id, activity, metric, value, window_end (= started_at), median, p10, p90, n, enough (n >= 5)`.

## Functions

| function | returns | sample |
| --- | --- | --- |
| `usage.feature_typical_for(kind usage.feature_kind, window_end timestamptz)` | `TABLE(metric text, median numeric, p10 numeric, p90 numeric, n bigint)` | `v_feature_metric_values` where `kind` matches, `pr_state = 'merged'`, `merged_at > window_end - 90 days AND merged_at <= window_end`, `value IS NOT NULL` |
| `usage.session_typical_for(activity text, window_end timestamptz)` | same shape | `v_session_metric_values` where the dominant activity matches, `started_at > window_end - 28 days AND started_at <= window_end`, `value IS NOT NULL` |

Percentiles use `percentile_cont` (as `v_baseline`). Both functions are `LANGUAGE sql STABLE SECURITY INVOKER`.

## Existing objects

- `v_feature_efficiency`: unchanged and kept, no longer read by any panel; superseded by
  `v_kind_typical` (marked in feature 105's data-model).
- Nothing existing is dropped, renamed or reordered (FR-032).

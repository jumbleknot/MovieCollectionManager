# Contract: the three dashboards and their links

All three are provisioned files in `infrastructure-as-code/docker/observability/grafana/dashboards/`,
datasource uid `dev-usage-store` on every panel and variable, never the default datasource. Every
query reads only `usage.v_*` views (functions are reached only through views). Links are relative,
so no host appears in the repository.

## Main: `claude-code-usage.json` (uid `claude-code-usage`, changed)

- **Features and their outcomes**: unchanged columns, plus `per_task`, `per_commit`, `per_100_lines`,
  `rework_share`, `ci_diagnosis_share` (from `v_feature_ratios`). The `feature` column links to
  `/d/claude-code-usage-feature/feature?var-feature=${__value.raw}`.
- **Efficiency by kind (like with like)**: replaced. Rows from `v_kind_typical` for `weighted_tokens`
  (labelled "per merged PR"), `weighted_per_task_done`, `rework_share`: kind, metric, median, p10, p90,
  n, with a note when not `enough`. Title keeps "Efficiency by kind" and adds "typical, last 90 days".

## Feature report: `claude-code-usage-feature.json` (uid `claude-code-usage-feature`, new)

Variables: `feature` (required), `session` (`All` = `'all'`, options are the feature's sessions).
Time picker hidden; no panel uses `$__timeFilter`.

| panel (title contains) | reads | notes |
| --- | --- | --- |
| headline stats: weighted, raw, sessions, turns, model calls | `v_feature_totals` / `v_feature_session_breakdown` | session-filtered when `$session` ≠ all |
| "sessions' full usage" | `v_feature_session_breakdown` | this / other / no feature sums |
| "compared with typical" | `v_feature_typical` | rows only when `$session` = all; note "too few to compare (n=N)" when not `enough` |
| "token types" | `v_feature_token_breakdown` (all) or `v_feature_session_token_breakdown` (one session's part) | raw, weight, weighted, share |
| "weights" | `v_token_weights` | as-of, source, "comparison measure, not a bill" |
| "sessions" | `v_feature_session_breakdown` | session id → session report; second link sets `var-session` here |
| "activities" | `v_feature_activity_breakdown` (all) or `v_feature_session_activity` (one) | with typical share column from `v_feature_typical` (`activity:*`) when all |
| "outcomes" | `v_feature_totals` + `v_feature_ratios` | tasks "n/a" without a task list |

## Session report: `claude-code-usage-session.json` (uid `claude-code-usage-session`, new)

Variable: `session` (latest 200 sessions, label `short id · started · branch`). Time picker hidden.

| panel (title contains) | reads | notes |
| --- | --- | --- |
| headline: weighted, raw, turns, model calls, compactions, dominant activity, start/end, capture | `v_session_totals`, `v_session_metrics` | partial capture visible |
| "by feature" | `v_session_buckets` | feature → feature report with `var-session=${session}`; NULL shown as "no feature" |
| "compared with typical" | `v_session_typical` | note when not `enough` (n < 5) |
| "token types" | `v_session_token_breakdown` | |
| "activities" | `v_session_activity_breakdown` | |
| "turns over time" | `v_session_turns` | weighted per turn by feature; context at start |

## URL shapes (also printed by the CLI)

```text
<base>/d/claude-code-usage-feature/feature?var-feature=<feature_id>[&var-session=<session_uuid>]
<base>/d/claude-code-usage-session/session?var-session=<session_uuid>
```

`<feature_id>` is URL-encoded (it contains `@`).

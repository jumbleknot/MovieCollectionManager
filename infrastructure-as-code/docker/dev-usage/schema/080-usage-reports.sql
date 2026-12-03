-- Feature 113: the feature and session usage reports (specs/113-usage-reports/data-model.md).
-- Views and two functions only, no tables. CREATE OR REPLACE, so a re-apply changes nothing; applied
-- after 070 because schema-init applies every *.sql in name order. Grafana's usage_reader reads views
-- only; the functions are SECURITY INVOKER and read only views, so usage_reader's reach is unchanged.

-- ── Foundational ─────────────────────────────────────────────────────────────────────────────────

-- The weights the reports show: the latest token_weights row, or all 1 when there is none (the same
-- fallback v_call_weighted applies).
CREATE OR REPLACE VIEW usage.v_token_weights AS
WITH w AS (SELECT * FROM usage.token_weights ORDER BY as_of DESC LIMIT 1)
SELECT
  w.as_of,
  COALESCE(w.input, 1)::numeric          AS input,
  COALESCE(w.output, 1)::numeric         AS output,
  COALESCE(w.cache_read, 1)::numeric     AS cache_read,
  COALESCE(w.cache_write_5m, 1)::numeric AS cache_write_5m,
  COALESCE(w.cache_write_1h, 1)::numeric AS cache_write_1h,
  CASE WHEN w.as_of IS NULL THEN 'unweighted (no weight row)' ELSE COALESCE(w.source, '') END AS source
FROM (SELECT 1) AS one
LEFT JOIN w ON true;

-- One row per session × feature it touched; feature_id NULL is the no-feature bucket (main-branch
-- turns, unattributed turns, calls with no turn row — as v_no_feature_totals). Turns are rows of
-- usage.turns; tokens come from v_call_attributed. Per session the rows sum to v_session_totals.
CREATE OR REPLACE VIEW usage.v_session_buckets AS
WITH c AS (
  SELECT session_id, feature_id,
    COUNT(*)::bigint AS model_calls,
    SUM(input_tokens)::bigint AS input_tokens, SUM(output_tokens)::bigint AS output_tokens,
    SUM(cache_read_tokens)::bigint AS cache_read_tokens, SUM(cache_write_5m_tokens)::bigint AS cache_write_5m_tokens,
    SUM(cache_write_1h_tokens)::bigint AS cache_write_1h_tokens, SUM(total_tokens)::bigint AS total_tokens,
    SUM(weighted_tokens)::numeric AS weighted_tokens
  FROM usage.v_call_attributed
  GROUP BY session_id, feature_id
), t AS (
  SELECT session_id, feature_id, COUNT(*)::bigint AS turns FROM usage.turns GROUP BY session_id, feature_id
), k AS (
  SELECT session_id, feature_id FROM c UNION SELECT session_id, feature_id FROM t
), b AS (
  SELECT k.session_id, k.feature_id,
    COALESCE(t.turns, 0)::bigint AS turns, COALESCE(c.model_calls, 0)::bigint AS model_calls,
    COALESCE(c.input_tokens, 0)::bigint AS input_tokens, COALESCE(c.output_tokens, 0)::bigint AS output_tokens,
    COALESCE(c.cache_read_tokens, 0)::bigint AS cache_read_tokens, COALESCE(c.cache_write_5m_tokens, 0)::bigint AS cache_write_5m_tokens,
    COALESCE(c.cache_write_1h_tokens, 0)::bigint AS cache_write_1h_tokens, COALESCE(c.total_tokens, 0)::bigint AS total_tokens,
    COALESCE(c.weighted_tokens, 0)::numeric AS weighted_tokens
  FROM k
  LEFT JOIN c ON c.session_id = k.session_id AND c.feature_id IS NOT DISTINCT FROM k.feature_id
  LEFT JOIN t ON t.session_id = k.session_id AND t.feature_id IS NOT DISTINCT FROM k.feature_id
)
SELECT b.*,
  CASE WHEN SUM(b.weighted_tokens) OVER w > 0 THEN b.weighted_tokens / SUM(b.weighted_tokens) OVER w ELSE 0 END AS share
FROM b
WINDOW w AS (PARTITION BY b.session_id);

-- Every activity seen in the store, plus 'unclassified': the rows of the activity breakdowns, so an
-- activity a feature or session never did shows as 0 (FR-006, FR-013).
CREATE OR REPLACE VIEW usage.v_activities AS
SELECT DISTINCT COALESCE(activity, 'unclassified') AS activity FROM usage.turns
UNION
SELECT 'unclassified';

-- ── US1: the feature report ──────────────────────────────────────────────────────────────────────

-- Feature × session: the session's usage in the three buckets relative to that feature.
CREATE OR REPLACE VIEW usage.v_feature_session_breakdown AS
WITH fs AS (
  SELECT DISTINCT feature_id, session_id FROM usage.turns WHERE feature_id IS NOT NULL
), agg AS (
  SELECT fs.feature_id, fs.session_id,
    COALESCE(SUM(b.turns) FILTER (WHERE b.feature_id = fs.feature_id), 0)::bigint AS this_turns,
    COALESCE(SUM(b.model_calls) FILTER (WHERE b.feature_id = fs.feature_id), 0)::bigint AS this_model_calls,
    COALESCE(SUM(b.total_tokens) FILTER (WHERE b.feature_id = fs.feature_id), 0)::bigint AS this_total_tokens,
    COALESCE(SUM(b.weighted_tokens) FILTER (WHERE b.feature_id = fs.feature_id), 0)::numeric AS this_weighted,
    COALESCE(SUM(b.turns) FILTER (WHERE b.feature_id <> fs.feature_id), 0)::bigint AS other_turns,
    COALESCE(SUM(b.total_tokens) FILTER (WHERE b.feature_id <> fs.feature_id), 0)::bigint AS other_total_tokens,
    COALESCE(SUM(b.weighted_tokens) FILTER (WHERE b.feature_id <> fs.feature_id), 0)::numeric AS other_weighted,
    COALESCE(SUM(b.turns) FILTER (WHERE b.feature_id IS NULL), 0)::bigint AS none_turns,
    COALESCE(SUM(b.total_tokens) FILTER (WHERE b.feature_id IS NULL), 0)::bigint AS none_total_tokens,
    COALESCE(SUM(b.weighted_tokens) FILTER (WHERE b.feature_id IS NULL), 0)::numeric AS none_weighted
  FROM fs
  LEFT JOIN usage.v_session_buckets b ON b.session_id = fs.session_id
  GROUP BY fs.feature_id, fs.session_id
)
SELECT a.feature_id, a.session_id, s.started_at, s.ended_at, s.starting_branch,
  a.this_turns, a.this_model_calls, a.this_total_tokens, a.this_weighted,
  a.other_turns, a.other_total_tokens, a.other_weighted,
  a.none_turns, a.none_total_tokens, a.none_weighted,
  (s.input_tokens + s.output_tokens + s.cache_read_tokens + s.cache_write_5m_tokens + s.cache_write_1h_tokens)::bigint AS session_total_tokens,
  s.weighted_tokens AS session_weighted, s.model_calls AS session_model_calls, s.turns AS session_turns,
  CASE WHEN SUM(a.this_weighted) OVER w > 0 THEN a.this_weighted / SUM(a.this_weighted) OVER w ELSE 0 END AS share_of_feature
FROM agg a
JOIN usage.v_session_totals s ON s.session_id = a.session_id
WINDOW w AS (PARTITION BY a.feature_id);

-- Feature × token type (this-feature calls only): raw, weight, weighted, shares. Sums to v_feature_totals.
CREATE OR REPLACE VIEW usage.v_feature_token_breakdown AS
WITH x AS (
  SELECT f.feature_id, v.ord, v.token_type, v.raw, v.weight, v.raw * v.weight AS weighted
  FROM usage.v_feature_totals f
  CROSS JOIN usage.v_token_weights w
  CROSS JOIN LATERAL (VALUES
    (1, 'input', f.input_tokens::numeric, w.input),
    (2, 'output', f.output_tokens::numeric, w.output),
    (3, 'cache_read', f.cache_read_tokens::numeric, w.cache_read),
    (4, 'cache_write_5m', f.cache_write_5m_tokens::numeric, w.cache_write_5m),
    (5, 'cache_write_1h', f.cache_write_1h_tokens::numeric, w.cache_write_1h)
  ) AS v(ord, token_type, raw, weight)
)
SELECT x.feature_id, x.ord, x.token_type, x.raw::bigint AS raw_tokens, x.weight, x.weighted AS weighted_tokens,
  CASE WHEN SUM(x.raw) OVER w > 0 THEN x.raw / SUM(x.raw) OVER w ELSE 0 END AS share_of_raw,
  CASE WHEN SUM(x.weighted) OVER w > 0 THEN x.weighted / SUM(x.weighted) OVER w ELSE 0 END AS share_of_weighted
FROM x
WINDOW w AS (PARTITION BY x.feature_id);

-- One session's part of a feature, by token type (FR-008).
CREATE OR REPLACE VIEW usage.v_feature_session_token_breakdown AS
WITH x AS (
  SELECT b.feature_id, b.session_id, v.ord, v.token_type, v.raw, v.weight, v.raw * v.weight AS weighted
  FROM usage.v_session_buckets b
  CROSS JOIN usage.v_token_weights w
  CROSS JOIN LATERAL (VALUES
    (1, 'input', b.input_tokens::numeric, w.input),
    (2, 'output', b.output_tokens::numeric, w.output),
    (3, 'cache_read', b.cache_read_tokens::numeric, w.cache_read),
    (4, 'cache_write_5m', b.cache_write_5m_tokens::numeric, w.cache_write_5m),
    (5, 'cache_write_1h', b.cache_write_1h_tokens::numeric, w.cache_write_1h)
  ) AS v(ord, token_type, raw, weight)
  WHERE b.feature_id IS NOT NULL
)
SELECT x.feature_id, x.session_id, x.ord, x.token_type, x.raw::bigint AS raw_tokens, x.weight, x.weighted AS weighted_tokens,
  CASE WHEN SUM(x.raw) OVER w > 0 THEN x.raw / SUM(x.raw) OVER w ELSE 0 END AS share_of_raw,
  CASE WHEN SUM(x.weighted) OVER w > 0 THEN x.weighted / SUM(x.weighted) OVER w ELSE 0 END AS share_of_weighted
FROM x
WINDOW w AS (PARTITION BY x.feature_id, x.session_id);

-- Feature × every activity (this-feature work): turns, weighted, share; 0 for activities it never did.
CREATE OR REPLACE VIEW usage.v_feature_activity_breakdown AS
WITH t AS (
  SELECT feature_id, COALESCE(activity, 'unclassified') AS activity, COUNT(*)::bigint AS turns
  FROM usage.turns WHERE feature_id IS NOT NULL GROUP BY 1, 2
), c AS (
  SELECT feature_id, activity, SUM(weighted_tokens)::numeric AS weighted_tokens
  FROM usage.v_call_attributed WHERE feature_id IS NOT NULL GROUP BY 1, 2
), x AS (
  SELECT f.feature_id, a.activity, COALESCE(t.turns, 0)::bigint AS turns, COALESCE(c.weighted_tokens, 0)::numeric AS weighted_tokens
  FROM usage.features f
  CROSS JOIN usage.v_activities a
  LEFT JOIN t ON t.feature_id = f.feature_id AND t.activity = a.activity
  LEFT JOIN c ON c.feature_id = f.feature_id AND c.activity = a.activity
)
SELECT x.*, CASE WHEN SUM(x.weighted_tokens) OVER w > 0 THEN x.weighted_tokens / SUM(x.weighted_tokens) OVER w ELSE 0 END AS share
FROM x
WINDOW w AS (PARTITION BY x.feature_id);

-- One session's part of a feature, by activity (FR-008).
CREATE OR REPLACE VIEW usage.v_feature_session_activity AS
WITH fs AS (
  SELECT DISTINCT feature_id, session_id FROM usage.turns WHERE feature_id IS NOT NULL
), t AS (
  SELECT feature_id, session_id, COALESCE(activity, 'unclassified') AS activity, COUNT(*)::bigint AS turns
  FROM usage.turns WHERE feature_id IS NOT NULL GROUP BY 1, 2, 3
), c AS (
  SELECT feature_id, session_id, activity, SUM(weighted_tokens)::numeric AS weighted_tokens
  FROM usage.v_call_attributed WHERE feature_id IS NOT NULL GROUP BY 1, 2, 3
), x AS (
  SELECT fs.feature_id, fs.session_id, a.activity, COALESCE(t.turns, 0)::bigint AS turns, COALESCE(c.weighted_tokens, 0)::numeric AS weighted_tokens
  FROM fs
  CROSS JOIN usage.v_activities a
  LEFT JOIN t ON t.feature_id = fs.feature_id AND t.session_id = fs.session_id AND t.activity = a.activity
  LEFT JOIN c ON c.feature_id = fs.feature_id AND c.session_id = fs.session_id AND c.activity = a.activity
)
SELECT x.*, CASE WHEN SUM(x.weighted_tokens) OVER w > 0 THEN x.weighted_tokens / SUM(x.weighted_tokens) OVER w ELSE 0 END AS share
FROM x
WINDOW w AS (PARTITION BY x.feature_id, x.session_id);

-- ── US2: ratios and typical values for features ──────────────────────────────────────────────────

-- Per feature: the ratios (FR-013: NULL only when the denominator is zero or undefined; shares are 0).
CREATE OR REPLACE VIEW usage.v_feature_ratios AS
WITH r AS (
  SELECT c.feature_id,
    SUM(c.weighted_tokens) FILTER (WHERE f.first_red_at IS NOT NULL AND c.ts >= f.first_red_at) AS rework,
    SUM(c.weighted_tokens) FILTER (WHERE c.activity = 'ci-diagnosis') AS ci,
    COUNT(*)::bigint AS model_calls
  FROM usage.v_call_attributed c
  JOIN usage.features f ON f.feature_id = c.feature_id
  GROUP BY c.feature_id
)
SELECT t.feature_id, t.kind, t.pr_state, t.merged_at, t.weighted_tokens,
  CASE WHEN t.tasks_total IS NOT NULL AND t.tasks_done > 0 THEN t.weighted_tokens / t.tasks_done END AS weighted_per_task_done,
  CASE WHEN t.commits > 0 THEN t.weighted_tokens / t.commits END AS weighted_per_commit,
  CASE WHEN t.lines_added + t.lines_removed > 0 THEN t.weighted_tokens * 100 / (t.lines_added + t.lines_removed) END AS weighted_per_100_lines,
  CASE WHEN t.weighted_tokens > 0 THEN COALESCE(r.rework, 0) / t.weighted_tokens ELSE 0 END AS rework_share,
  CASE WHEN t.weighted_tokens > 0 THEN COALESCE(r.ci, 0) / t.weighted_tokens ELSE 0 END AS ci_diagnosis_share,
  COALESCE(r.model_calls, 0)::bigint AS model_calls
FROM usage.v_feature_totals t
LEFT JOIN r ON r.feature_id = t.feature_id;

-- Feature × compared metric (FR-012): the feature's own value and the sample the typical values use.
CREATE OR REPLACE VIEW usage.v_feature_metric_values AS
SELECT t.feature_id, t.kind, t.pr_state, t.merged_at, v.metric, v.value
FROM usage.v_feature_totals t
JOIN usage.v_feature_ratios r ON r.feature_id = t.feature_id
CROSS JOIN LATERAL (VALUES
  ('weighted_tokens', t.weighted_tokens),
  ('raw_tokens', (t.input_tokens + t.output_tokens + t.cache_read_tokens + t.cache_write_5m_tokens + t.cache_write_1h_tokens)::numeric),
  ('sessions', t.sessions::numeric),
  ('turns', t.turns::numeric),
  ('model_calls', r.model_calls::numeric),
  ('weighted_per_task_done', r.weighted_per_task_done),
  ('weighted_per_commit', r.weighted_per_commit),
  ('weighted_per_100_lines', r.weighted_per_100_lines),
  ('rework_share', r.rework_share),
  ('ci_diagnosis_share', r.ci_diagnosis_share),
  ('commits', t.commits::numeric),
  ('lines_changed', (t.lines_added + t.lines_removed)::numeric),
  ('ci_runs_red', t.ci_runs_red::numeric)
) AS v(metric, value)
UNION ALL
SELECT t.feature_id, t.kind, t.pr_state, t.merged_at, 'activity:' || a.activity, a.share
FROM usage.v_feature_totals t
JOIN usage.v_feature_activity_breakdown a ON a.feature_id = t.feature_id;

-- THE definition of a typical feature (FR-010, FR-030): per metric, median / p10 / p90 / n over merged
-- features of `p_kind` merged in the 90 days ending at `p_window_end`, NULL values left out.
CREATE OR REPLACE FUNCTION usage.feature_typical_for(p_kind usage.feature_kind, p_window_end timestamptz)
RETURNS TABLE (metric text, median numeric, p10 numeric, p90 numeric, n bigint)
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT v.metric,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY v.value)::numeric,
    percentile_cont(0.1) WITHIN GROUP (ORDER BY v.value)::numeric,
    percentile_cont(0.9) WITHIN GROUP (ORDER BY v.value)::numeric,
    COUNT(*)::bigint
  FROM usage.v_feature_metric_values v
  WHERE v.kind = p_kind AND v.pr_state = 'merged'
    AND v.merged_at > p_window_end - interval '90 days' AND v.merged_at <= p_window_end
    AND v.value IS NOT NULL
  GROUP BY v.metric
$$;

-- Feature × metric: its value beside the typical value for its own window (ending at its merge, or
-- now when unmerged). Shown only when n >= 3 (`enough`).
CREATE OR REPLACE VIEW usage.v_feature_typical AS
WITH f AS (
  SELECT feature_id, kind, COALESCE(merged_at, now()) AS window_end FROM usage.features
), typ AS (
  SELECT f.feature_id, ft.metric, ft.median, ft.p10, ft.p90, ft.n
  FROM f CROSS JOIN LATERAL usage.feature_typical_for(f.kind, f.window_end) ft
)
SELECT m.feature_id, m.kind, m.metric, m.value, f.window_end,
  typ.median, typ.p10, typ.p90, COALESCE(typ.n, 0)::bigint AS n, COALESCE(typ.n, 0) >= 3 AS enough
FROM usage.v_feature_metric_values m
JOIN f ON f.feature_id = m.feature_id
LEFT JOIN typ ON typ.feature_id = m.feature_id AND typ.metric = m.metric;

-- Kind × metric over the 90 days ending now: the main dashboard's "Efficiency by kind" (FR-016).
CREATE OR REPLACE VIEW usage.v_kind_typical AS
SELECT k.kind, ft.metric, ft.median, ft.p10, ft.p90, ft.n, ft.n >= 3 AS enough
FROM unnest(enum_range(NULL::usage.feature_kind)) AS k(kind)
CROSS JOIN LATERAL usage.feature_typical_for(k.kind, now()) ft;

-- ── US3: the session report ──────────────────────────────────────────────────────────────────────

CREATE OR REPLACE VIEW usage.v_session_token_breakdown AS
WITH x AS (
  SELECT s.session_id, v.ord, v.token_type, v.raw, v.weight, v.raw * v.weight AS weighted
  FROM usage.v_session_totals s
  CROSS JOIN usage.v_token_weights w
  CROSS JOIN LATERAL (VALUES
    (1, 'input', s.input_tokens::numeric, w.input),
    (2, 'output', s.output_tokens::numeric, w.output),
    (3, 'cache_read', s.cache_read_tokens::numeric, w.cache_read),
    (4, 'cache_write_5m', s.cache_write_5m_tokens::numeric, w.cache_write_5m),
    (5, 'cache_write_1h', s.cache_write_1h_tokens::numeric, w.cache_write_1h)
  ) AS v(ord, token_type, raw, weight)
)
SELECT x.session_id, x.ord, x.token_type, x.raw::bigint AS raw_tokens, x.weight, x.weighted AS weighted_tokens,
  CASE WHEN SUM(x.raw) OVER w > 0 THEN x.raw / SUM(x.raw) OVER w ELSE 0 END AS share_of_raw,
  CASE WHEN SUM(x.weighted) OVER w > 0 THEN x.weighted / SUM(x.weighted) OVER w ELSE 0 END AS share_of_weighted
FROM x
WINDOW w AS (PARTITION BY x.session_id);

CREATE OR REPLACE VIEW usage.v_session_activity_breakdown AS
WITH t AS (
  SELECT session_id, COALESCE(activity, 'unclassified') AS activity, COUNT(*)::bigint AS turns
  FROM usage.turns GROUP BY 1, 2
), c AS (
  SELECT session_id, activity, SUM(weighted_tokens)::numeric AS weighted_tokens
  FROM usage.v_call_attributed GROUP BY 1, 2
), x AS (
  SELECT s.session_id, a.activity, COALESCE(t.turns, 0)::bigint AS turns, COALESCE(c.weighted_tokens, 0)::numeric AS weighted_tokens
  FROM usage.sessions s
  CROSS JOIN usage.v_activities a
  LEFT JOIN t ON t.session_id = s.session_id AND t.activity = a.activity
  LEFT JOIN c ON c.session_id = s.session_id AND c.activity = a.activity
)
SELECT x.*, CASE WHEN SUM(x.weighted_tokens) OVER w > 0 THEN x.weighted_tokens / SUM(x.weighted_tokens) OVER w ELSE 0 END AS share
FROM x
WINDOW w AS (PARTITION BY x.session_id);

-- One row per turn, for "turns over time".
CREATE OR REPLACE VIEW usage.v_session_turns AS
SELECT session_id, turn_seq, started_at, COALESCE(activity, 'unclassified') AS activity, feature_id,
  context_tokens_at_start, model_calls,
  (input_tokens + output_tokens + cache_read_tokens + cache_write_5m_tokens + cache_write_1h_tokens)::bigint AS total_tokens,
  weighted_tokens
FROM usage.v_turn_totals;

-- Session × metric: v_session_metrics unpivoted (the same metric list as v_baseline).
CREATE OR REPLACE VIEW usage.v_session_metric_values AS
SELECT m.session_id, m.activity, m.started_at, v.metric, v.value
FROM usage.v_session_metrics m
CROSS JOIN LATERAL (VALUES
  ('weighted_tokens', m.weighted_tokens), ('floor_tokens', m.floor_tokens), ('cache_read_ratio', m.cache_read_ratio),
  ('idle_tax', m.idle_tax), ('context_growth', m.context_growth), ('compactions', m.compactions),
  ('tool_output_bytes', m.tool_output_bytes), ('rtk_share', m.rtk_share), ('reread_rate', m.reread_rate),
  ('subagent_share', m.subagent_share), ('premium_share', m.premium_share), ('rework_share', m.rework_share),
  ('ci_first_pass_rate', m.ci_first_pass_rate)
) AS v(metric, value);

-- THE definition of a typical session (FR-021): per metric, over sessions with the same dominant
-- activity that started in the 28 days ending at `p_window_end`, NULL values left out.
CREATE OR REPLACE FUNCTION usage.session_typical_for(p_activity text, p_window_end timestamptz)
RETURNS TABLE (metric text, median numeric, p10 numeric, p90 numeric, n bigint)
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT v.metric,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY v.value)::numeric,
    percentile_cont(0.1) WITHIN GROUP (ORDER BY v.value)::numeric,
    percentile_cont(0.9) WITHIN GROUP (ORDER BY v.value)::numeric,
    COUNT(*)::bigint
  FROM usage.v_session_metric_values v
  WHERE v.activity = p_activity
    AND v.started_at > p_window_end - interval '28 days' AND v.started_at <= p_window_end
    AND v.value IS NOT NULL
  GROUP BY v.metric
$$;

-- Session × metric: its value beside the typical value for sessions of its dominant activity in the
-- 28 days ending at its start. Shown only when n >= 5 (`enough`).
CREATE OR REPLACE VIEW usage.v_session_typical AS
WITH s AS (
  SELECT session_id, activity, started_at FROM usage.v_session_metrics WHERE started_at IS NOT NULL
), typ AS (
  SELECT s.session_id, st.metric, st.median, st.p10, st.p90, st.n
  FROM s CROSS JOIN LATERAL usage.session_typical_for(s.activity, s.started_at) st
)
SELECT m.session_id, m.activity, m.metric, m.value, m.started_at AS window_end,
  typ.median, typ.p10, typ.p90, COALESCE(typ.n, 0)::bigint AS n, COALESCE(typ.n, 0) >= 5 AS enough
FROM usage.v_session_metric_values m
LEFT JOIN typ ON typ.session_id = m.session_id AND typ.metric = m.metric;

GRANT SELECT ON
  usage.v_token_weights, usage.v_session_buckets, usage.v_activities,
  usage.v_feature_session_breakdown, usage.v_feature_token_breakdown, usage.v_feature_session_token_breakdown,
  usage.v_feature_activity_breakdown, usage.v_feature_session_activity,
  usage.v_feature_ratios, usage.v_feature_metric_values, usage.v_feature_typical, usage.v_kind_typical,
  usage.v_session_token_breakdown, usage.v_session_activity_breakdown, usage.v_session_turns,
  usage.v_session_metric_values, usage.v_session_typical
  TO usage_writer, usage_reader;
GRANT EXECUTE ON FUNCTION usage.feature_typical_for(usage.feature_kind, timestamptz),
  usage.session_typical_for(text, timestamptz) TO usage_writer, usage_reader;

# Quickstart: validating feature 113

## 1. Unit and guard tests (no Docker)

```bash
node --test scripts/__tests__/dev-usage-grafana.guard.test.mjs scripts/__tests__/cc-usage-report-links.test.mjs
```

Expected:

- Every panel and variable in all three dashboards reads only `usage.v_*` and uses `dev-usage-store`.
- The five mounts are present.
- The cross-links target the right uids and variables.
- The report-link builder gives the URL shapes in [contracts/cli.md](contracts/cli.md), with and
  without the setting, for a session with features and one without.

## 2. Store contract (real Postgres + PostgREST + Keycloak)

```bash
MCM_REQUIRE_LIVE_STACK=1 pnpm nx dev-usage-integration infrastructure-as-code --output-style=static
```

Expected: the 113 tests pass, and the skip count is 0. Specifically:

- the buckets conserve to `v_session_totals`;
- the feature breakdowns conserve to `v_feature_totals`;
- the typical medians, p10, p90 and n match the hand-computed values for the 2031 seeds;
- an older merged feature is excluded, and a NULL per-task value is left out of the sample;
- `v_kind_typical` equals `feature_typical_for(kind, now())`;
- every panel query of the three dashboards runs as `usage_reader`;
- re-applying the schema changes nothing.

## 3. CLI by hand (dev container, store configured)

```bash
MCM_USAGE_GRAFANA_URL=http://grafana.example.test:3000 node scripts/cc-usage.mjs now --session "$CLAUDE_SESSION_ID"
node scripts/cc-usage.mjs doctor | grep 'grafana url'
```

Expected: a `reports` block with the session link and one line per feature, and `grafana url: set`.
Without the variable: the "not configured" line.

## 4. In Grafana after deploy (operator)

Redeploy `prod-dev-usage` (schema `080` applies) and `prod-observability` (new mounts). Then:

1. Open **Claude Code usage** and click a feature in **Features and their outcomes**. The feature
   report opens with that feature selected, and its weighted figure equals the table's.
2. Click a session id in **Sessions**. The session report opens. Click its feature row. The feature
   report opens with that session selected and the typical table hidden.
3. Paste a link printed by `now`. It opens the same report.

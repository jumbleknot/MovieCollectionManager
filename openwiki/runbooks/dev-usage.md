---
type: Runbook
title: Claude Code token usage capture (prod-dev-usage)
description: How every dev-container Claude Code session ships per-session, per-turn and per-tool token counts — never content — through committed lifecycle hooks and scripts/cc-usage.mjs to the tailnet-only prod-dev-usage store (Postgres + PostgREST on 19040, Keycloak client-credentials tokens), the operator setup that turns it on, what doctor reports, and the traps — best-effort SessionEnd, the per-session lock and spool order, the JWKS fetched only at deploy, and not-configured meaning do nothing.
resource: docs/runbooks/dev-usage.md
resource-sha256: 0dcd74186dd84e5a00387e77643585f04d5ad4501c40ef1d2634ecd6785682be
tags: [claude-code, usage, tokens, postgrest, keycloak, devcontainer, runbook]
timestamp: 2026-12-20T17:21:45.965Z
---

# Claude Code token usage capture (prod-dev-usage)

Feature 105. Three hooks committed in `.claude/settings.json` (`SessionStart`, `Stop`, `SessionEnd`) run
`node scripts/cc-usage.mjs hook`. The script reads only the new bytes of the session's JSONL transcripts,
reduces them to names, counts and sizes, and upserts them over HTTP to the `prod-dev-usage` Komodo stack:
Postgres (schema `usage`) behind PostgREST, published on **19040**, tailnet-only. Every request carries a
short-lived Keycloak token for the service-account client `dev-usage-capture`, cached in the container
until 60 s before it expires. Each turn also carries an activity label and the feature it worked on,
both decided in the container. The `usage` skill and `cc-usage.mjs` answer questions per session,
feature, spec and activity (`now` works offline). Findings compare recent sessions with the developer's
own 28-day baseline. Grafana dashboards in `prod-observability` read the views: the overview, plus (feature
113) a feature report and a session report, cross-linked, that compare each figure with the typical value
for the same kind of feature or session. `now` prints links to both when `MCM_USAGE_GRAFANA_URL` is set.
The runbook covers:
- the one-time operator setup, ending with a reinstall of the host backup copies, which do not dump the
  store until then;
- the smaller rounds after the US2–US4 merge and the feature 113 merge;
- the `doctor` reference;
- key rotation;
- restore and its drill;
- the opt-in statusline for plan-limit burn;
- the format-drift procedure;
- the one-time move of the store from PostgreSQL 18 to 19 (feature 120, §10).

## Load-bearing gotchas

- **No content ever ships.** A per-table allowlist (`privacy-shape.mjs`) drops every field not in the
  data model, and a guard test plants sentinels in every content field of the fixtures. A Bash
  command ships only its sanitized first word, never a `VAR=value` assignment, which can hold a URL.
  A file path ships only as its top-level area.
- **Not configured means do nothing.** With any of `MCM_USAGE_INGEST_URL`, `MCM_USAGE_TOKEN_URL`,
  `MCM_USAGE_CLIENT_SECRET` unset, the hooks parse nothing and spool nothing. The first configured
  sweep backfills from the transcripts still on the volume. The URLs are tailnet topology and never
  committed; the secret rides the `--env-file` path.
- **A hook never disturbs the session.** Every path exits 0 with empty stdout (`SessionStart` stdout
  would enter the model's context) and empty stderr. A `Stop` inside the 15-minute ship interval does
  no parse and no network.
- **`SessionEnd` is best effort.** A killed process, and so a VM idle-stop, fires none. The
  `SessionStart` sweep over **every** `projects/*/` directory recovers what was missed, and marks a
  session silent for over 24 h `inferred-stale`.
- **Ships are ordered per session.** Turn and tool rows are cumulative upserts, so every ship (Stop,
  SessionEnd, sweep, spool replay) runs under that session's lock and replays its spool oldest first.
  Otherwise an old batch could regress newer rows.
- **Model calls are deduped per SESSION, not per file.** A forked subagent's transcript repeats its
  parent's calls under the same message id. A batch holding both copies is a Postgres `21000` (`store
  500`), and its spooled copy then blocks the session at every retry. So the first occurrence (main)
  claims the call, and `sendBatches` also sends one row per conflict key (T077).
- **Features are per TURN, not per session.** A main-checkout session that drives two worktrees splits
  between their features. A turn whose calls name no path inherits the previous turn's feature, and
  `gitBranch` is used only for a session's first turn (it says `main` in the shared checkout). Calls
  with no attributed turn count as "no feature", so all features + no feature = all sessions.
- **Schema files re-apply in name order, so view columns are only ever appended.** The US3 turn columns
  are in `035`, before `040` defines `v_turn_totals`. Columns added after `040` would make its next
  re-apply fail with `cannot drop columns from view`.
- **PostgREST bulk inserts need one key set per request** (PGRST102). `sendBatches` groups rows by keys
  and never fills a gap with null. Minimal `features` rows ship with every batch, and outcome rows go in
  their own upsert, so neither overwrites the other.
- **The store learns Keycloak's keys only when PostgREST starts.** PostgREST cannot fetch a JWKS URL, so
  an init container fetches it into a volume. Like every prod init, it then idles under
  `restart: always` behind a ready marker, because Komodo counts an exited container as unhealthy. After a signing-key rotation, `doctor` says `store rejects token`
  until the stack is redeployed.
- **Production's realm is hand-configured.** The client in `prod-realm.json` applies only to a fresh
  realm. The running realm needs the console steps.
- **The integration tier is its own stack.** `pnpm nx dev-usage-integration infrastructure-as-code`
  brings up compose project `dev-usage-it`, with its own Keycloak importing `ci-realm.json`, and
  removes it afterwards. It never touches the auth stack's fixed volume names. In the Docker Sandbox a
  worktree bind mount arrives empty, so it seeds the schema and realm with `docker cp`.
- **The store's data volume is PostgreSQL 19's, `dev-usage-postgres-v19-data`** (feature 120). 19 will not
  start on an 18 data directory, so the move is a dump and restore into that new volume, pre-seeded BEFORE
  the merge (merging is the deploy; an empty new volume would start an empty store). The 18 volume
  `dev-usage-postgres-data` stayed unreferenced as the rollback until it was deleted on 2026-12-20. While PostgREST is down for the move,
  capture spools and ships afterwards.

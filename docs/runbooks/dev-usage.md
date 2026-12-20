# Runbook — Claude Code token usage capture (`prod-dev-usage`)

Feature 105 ([spec](../../specs/105-cc-token-usage-capture/spec.md); the stack's files: [infrastructure-as-code/docker/dev-usage/](../../infrastructure-as-code/docker/dev-usage/README.md)). Every Claude Code session in the
dev container ships per-session, per-turn and per-tool **counts** to a small store on the homelab, so
usage can be compared over time. This page is the operator's half: one-time setup, checks,
troubleshooting, restore. Nothing here is needed to merge the code. Until the setup is done, capture is
**not configured**: the hooks do nothing, and the transcripts on the volume stay the source. The first
configured session's sweep catches up on everything still on the volume.

## 1. What is captured, and what never is

**Shipped** (data-model.md): session ids, the `projects/` directory name, the starting worktree's last
path segment and branch, model names, token counts by type (input, output, cache read, 5-minute and
1-hour cache writes, thinking), timestamps, turn boundaries and origin, compaction counts, tool **names**
with call counts and result **sizes**, the first word of each Bash command (`pnpm`, `git` — sanitized,
never an argument), skill names, the top-level repository areas a turn touched (`docs`, `scripts`), and
a re-read count. Since US3, per turn also: one **activity label** and the id of the rule that fired, and
the **feature** it worked on (`<branch>@<date>`) with the attribution rule. Per feature: the branch name,
the spec directory, commit and line counts, task checkbox counts, the PR number and state, CI run
counts, and how many backlog items the PR closed. Since US4: **findings**, which are rule ids, numbers
and session ids only.

**Never shipped**: prompt or assistant text, tool input or output, file contents, file paths, command
arguments, subagent descriptions, host names, the token or the client secret. Labels and feature
attribution are computed **in the container** from command text and paths, which are then dropped. A per-table allowlist
(`scripts/lib/cc-usage/privacy-shape.mjs`) drops anything else, and a guard test plants sentinel strings
in every content field of the fixtures and fails if one reaches a shipped batch.

**Classification: internal.** The store is tailnet-only, and every request carries a Keycloak token.

## 2. How it fits together

```text
dev container                                       homelab (prod daemon)
  .claude/settings.json hooks ─► scripts/cc-usage.mjs ──POST, Bearer──►  dev-usage-postgrest :19040
   SessionStart / Stop / SessionEnd   │                                     │ verifies the token against the
                                      └─ client-credentials ─► Keycloak     │ realm JWKS (fetched at deploy)
                                         (:19099, tailnet)                  ▼
                                                                          dev-usage-postgres (schema usage)
```

- Local state, spool and log: `$CLAUDE_CONFIG_DIR/usage/` on the persistent volume.
- At most one ship per session per 15 minutes, plus one at `SessionEnd`; at most one sweep of every
  project directory per container per 15 minutes. `SessionEnd` is best effort: a killed process fires
  none, and the sweep marks a session that has been silent for over 24 hours `inferred-stale`.
- Offline: a failed ship spools its batch (capped at 50 MB, oldest dropped first) and backs off for 5
  minutes. Nothing ever fails a session or prints into it.

## 3. One-time setup (operator)

Do the steps in order. Each says what you should see.

### 3.1 Keycloak: the `dev-usage-capture` client in the production realm

Production's realm is configured by hand: a realm file applies only when the realm is first created
(`infrastructure-as-code/docker/keycloak/README.md`). `prod-realm.json` carries the same client, for a
fresh realm. In the admin console (tailnet, `http://<tailnet-host>:19099/admin`), realm **grumpyrobot**:

1. **Clients → Create client.** Client type *OpenID Connect*, Client ID `dev-usage-capture`, name
   `Claude Code usage capture (feature 105)`. Next.
2. **Capability config.** Client authentication **On**. Under Authentication flow, tick **only**
   *Service accounts roles*: untick *Standard flow* and *Direct access grants*. Save.
3. **Advanced → Advanced settings → Access Token Lifespan: 60 minutes.** Save.
4. **Client scopes → `dev-usage-capture-dedicated` → Configure a new mapper → Hardcoded claim.**
   Name `role-usage-writer`, Token Claim Name `role`, Claim value `usage_writer`, Claim JSON Type
   *String*, *Add to access token* **On**, *Add to ID token* and *Add to userinfo* **Off**. Save.
5. Same screen: **Add mapper → By configuration → Audience.** Name `aud-dev-usage`, Included Custom
   Audience `dev-usage`, *Add to access token* **On**, *Add to ID token* **Off**. Save.
6. **Credentials** tab: copy the **Client Secret**. You need it in 3.5. Do not paste it anywhere else.

Expected: the client is listed, *Service accounts* enabled, two mappers on its dedicated scope.

### 3.2 Komodo Variables

Create three **secret** Variables (Komodo → Settings → Variables), each a long random string (for
example `openssl rand -hex 24` on the prod host, pasted into the UI and not into a chat):

| Variable | Used by |
| --- | --- |
| `DEV_USAGE_PG_PASSWORD` | the Postgres superuser (`dev_usage`); also what the nightly backup's `pg_dump` uses |
| `DEV_USAGE_AUTHENTICATOR_PASSWORD` | PostgREST's `authenticator` login |
| `DEV_USAGE_READER_PASSWORD` | Grafana's read-only `usage_reader` login (the dashboard arrives with US3) |

The `prod-dev-usage` block in `infrastructure-as-code/komodo/stacks.toml` already references them.

### 3.3 The two volumes, and a firewall check (prod host, `sudo machinectl shell prod@`)

```bash
docker volume create dev-usage-postgres-v19-data
docker volume create dev-usage-jwks-data
docker volume ls --format '{{.Name}}' | grep -c '^dev-usage-'
```

Expected: the two names echoed by `create`, then `2`. Both volumes are `external`: a production stack
never creates its own, so a deploy without them aborts before changing any container. (This is a first
install. A store that already holds data on PostgreSQL 18, in `dev-usage-postgres-data`, moves by §10,
never by creating an empty volume: a deploy would then start on an empty store.)

**No port rule is needed for 19040.** The host firewall is default-deny inbound with one blanket
allow on the tailnet interface ([Server-Setup-Runbook.md](Server-Setup-Runbook.md), "Open the firewall
to the tailnet"), which is how 19002, 19030 and 19099 are reachable too. Confirm that is still the
shape, from your admin login (not inside the `prod@` shell; ufw needs sudo):

```bash
sudo ufw status | grep -E 'Status|tailscale0'
```

Expected: `Status: active`, then `Anywhere on tailscale0 ALLOW Anywhere` (and its `(v6)` twin), with
no public allow for 19040. A per-port `ufw allow 19040` would expose it publicly; do not add one.

### 3.4 Deploy

Komodo → ResourceSync → refresh, review the diff (one new stack, `prod-dev-usage`), apply, then deploy
the stack. Then, from the dev container, a request **without** a token must be refused. The store
runs on the forge's host, so take the host name from the forge remote rather than typing it (a
`<tailnet-host>` pasted as written makes curl print `000`, which reads exactly like "unreachable"):

```bash
H=$(git -C /workspaces/mcm remote get-url origin | sed -E 's#^[a-z]+://([^@/]*@)?([^:/]+).*#\2#')
curl -s -o /dev/null -w '%{http_code}\n' "http://$H:19040/sessions?limit=1"
```

Expected: `401` (PostgREST's `PGRST302`, "Anonymous access is disabled"). A `000` means the stack is
not up, the host name is wrong (`echo "$H"`), or the dev container cannot reach the host (§3.5,
network policy). A `200` would mean an anonymous role exists, which it must not; stop and investigate.

### 3.5 The dev container's three values

In the Sandbox VM (`ssh mcm.sbx`), add to `~/.mcm-sandbox-env`. First the two URLs. They are topology,
not secrets, but are never committed. First bring the VM's checkout up to the merge (the VM has no
pager, so `git log` needs `--no-pager`), and take the host name from the forge remote as in 3.4:

```bash
git -C /workspaces/mcm pull -q --ff-only && git --no-pager -C /workspaces/mcm log --oneline -1
H=$(git -C /workspaces/mcm remote get-url origin | sed -E 's#^[a-z]+://([^@/]*@)?([^:/]+).*#\2#')
cp ~/.mcm-sandbox-env ~/.mcm-sandbox-env.bak
printf 'MCM_USAGE_INGEST_URL=http://%s:19040\nMCM_USAGE_TOKEN_URL=http://%s:19099/realms/grumpyrobot/protocol/openid-connect/token\n' \
  "$H" "$H" >> ~/.mcm-sandbox-env
grep -c '^MCM_USAGE_' ~/.mcm-sandbox-env; grep -c '<tailnet-host>' ~/.mcm-sandbox-env
```

Expected: the merge commit (or later), then `2`, then `0`. Then the secret, as **one line on its own** (not part of a pasted block). Paste the
secret, press Enter. Nothing echoes:

```bash
{ printf 'MCM_USAGE_CLIENT_SECRET='; stty -echo; head -1; stty echo; } >> ~/.mcm-sandbox-env
```

Check without printing it:

```bash
grep -c '^MCM_USAGE_' ~/.mcm-sandbox-env; sed -n 's/^MCM_USAGE_CLIENT_SECRET=//p' ~/.mcm-sandbox-env | tr -d '\n' | wc -c
```

Expected: `3`, then the secret's length: non-zero (86 for a secret Keycloak 26 generated, measured
2026-11-22; `0` means the paste did not land). Recreate the container as
in [devcontainer-sandbox.md §2](devcontainer-sandbox.md) ("Recreating the DEV CONTAINER", with
`set -a; . ~/.mcm-sandbox-env; set +a` first). `gen-container-secrets-env.sh` carries the secret into
the `--env-file`, and the two URLs arrive through `containerEnv`.

**Sandbox network policy.** Both egress layers allow per **host**, not per port (research, spike
result (h)). If the two URLs use the forge host, nothing more is needed: it is already allowed. A
different host needs `sbx policy allow network <host> --sandbox mcm` on the Windows host **and** an
in-VM allowlist entry ([devcontainer-sandbox.md §4](devcontainer-sandbox.md)).

### 3.6 Confirm capture

In the new container, start any Claude Code session, then:

```bash
node scripts/cc-usage.mjs doctor
```

Expected after the first `SessionStart`: `configured: yes`, a `last ship` time, `token: valid until …`,
and `unshipped:` shrinking to `none` as the first sweep backfills the volume (about 170 MB, file by
file). Deploying this is what starts the two-week baseline the findings in US4 need.

### 3.7 Reinstall the host backup (prod host, after 3.4)

The host runs **copies** of the backup scripts, so the new dump step (`[6/9]`) does nothing until
they are reinstalled from the merged `main`: follow
[infrastructure-as-code/backup/README.md](../../infrastructure-as-code/backup/README.md) "Install or
update", step 3, exactly as written. Do it **after** the stack is up: the step dumps
`dev-usage-postgres`, and with that container missing it fails the whole run and raises a backup
alert. Then run one backup by hand rather than waiting for the timer. A whole run takes 8-10
minutes, so start it without blocking and poll for at most 20:

```bash
systemctl --user start --no-block homelab-backup.service
sleep 2; for i in $(seq 1 120); do [ "$(systemctl --user show -p ActiveState --value homelab-backup.service)" = activating ] || break; sleep 10; done
systemctl --user show -p Result homelab-backup.service
journalctl --user -u homelab-backup --since '-30min' --no-pager | grep -E 'dev-usage: [0-9]+ bytes'
```

Expected: `Result=success`, then one `dev-usage: N bytes` line. A oneshot unit is `activating`, not
`active`, while it runs, so the loop waits on that state (`is-active` would end it at once and the
`Result` shown would be the previous run's). No `dev-usage:` line means the run you see is not the new
one: re-run the last two commands after a few minutes. A `Result=` other than `success`
also opens a backup alert in the backlog; the journal says which step failed.

### 3.8 After the US2–US4 merge (a second, smaller round)

The merge adds schema files (`035`, `060`, `070`), extends `040`'s views in place, and adds a Grafana
datasource and dashboard to `prod-observability`. No new Variable: Grafana reads as `usage_reader`
with the existing `DEV_USAGE_READER_PASSWORD`.

1. Komodo → ResourceSync → refresh. The diff shows one change: `prod-observability`'s environment gains
   `DEV_USAGE_READER_PASSWORD=[[DEV_USAGE_READER_PASSWORD]]`. Apply it.
2. Redeploy **`prod-dev-usage`**. `dev-usage-schema-init` applies the new files. Its log ends with
   `applying 070-us4-findings.sql`, then `schema applied`, and the container stays healthy.
3. Redeploy **`prod-observability`**. Then open Grafana (`http://<tailnet-host>:19002`) → Dashboards →
   **Claude Code usage**. The panels fill as attributed turns arrive. Explore's default datasource is
   unchanged.
4. From the dev container: `node scripts/cc-usage.mjs features`. Expected: a table that ends with a
   `no feature` row.

**Relabelling history (optional, done once on 2026-11-22).** Turns shipped before the merge carry no
activity or feature, because their offsets have already moved past them. To re-parse every transcript
still on the volume, in the dev container once the merged code is in the main checkout (every write
is an upsert, so this only fills in the new columns):

```bash
U=$CLAUDE_CONFIG_DIR/usage; cp -a $U/state $U/state.bak-$(date -u +%Y%m%dT%H%M%S)
find $U/state -maxdepth 1 -name '*.json' -delete; rm -f $U/sweep.json
echo '{"hook_event_name":"SessionStart","cwd":"/workspaces/mcm"}' | node scripts/cc-usage.mjs hook
node scripts/cc-usage.mjs doctor
```

Expected: `unshipped: none` and `spool: 0 files`. Activity labels come back for all history.
Features come back only where the turn's worktree still exists, because a removed worktree's branch
can no longer be resolved. Those turns count as `no feature`.

### 3.9 After the feature 113 merge (the usage reports)

The merge adds one schema file (`080-usage-reports.sql`: views and two functions, no tables), two
dashboards (the feature and session reports) mounted into `prod-observability`, and one optional dev
container value. No new Komodo Variable.

1. Redeploy **`prod-dev-usage`**. The `dev-usage-schema-init` log ends with
   `applying 080-usage-reports.sql`, then `schema applied`, and the container stays healthy.
2. Redeploy **`prod-observability`**. In Grafana → **Claude Code usage**, click a feature in
   **Features and their outcomes**: **Claude Code usage — feature** opens with it selected, and its
   headline weighted figure equals the table's. Click a session id in its **Sessions** table:
   **Claude Code usage — session** opens. **Efficiency by kind** now shows the median (p10–p90, n) over
   the last 90 days, the same definition the feature report compares against.
3. For the links that `/usage` prints, add Grafana's base URL to `~/.mcm-sandbox-env` in the Sandbox VM
   (topology like the two store URLs in 3.5, never committed), then recreate the container:

   ```bash
   H=$(git -C /workspaces/mcm remote get-url origin | sed -E 's#^[a-z]+://([^@/]*@)?([^:/]+).*#\2#')
   printf 'MCM_USAGE_GRAFANA_URL=http://%s:19002\n' "$H" >> ~/.mcm-sandbox-env
   grep -c '^MCM_USAGE_GRAFANA_URL=' ~/.mcm-sandbox-env
   ```

   Expected: `1`. On the DinD path, set `MCM_USAGE_GRAFANA_URL` in the host env instead. After the
   recreate, `node scripts/cc-usage.mjs doctor` shows `grafana url: set`, and
   `node scripts/cc-usage.mjs now --session <id>` ends with a `reports` block. The links in that block
   carry the host into the chat on purpose (feature 113's decision: a host in the chat is fine, the
   repository must never hold one). Every other line of output stays redacted.

## 4. `doctor`, line by line

| Line | Meaning | If wrong |
| --- | --- | --- |
| `configured: no (missing …)` | One of the three values is not in the container env | 3.5; recreate the container |
| `last ship: never` | Nothing has reached the store yet | Check the lines below |
| `spool: N files, K KB; drops: D` | Batches waiting for the store; `drops` were deleted at the 50 MB cap | Spool drains on the next ship once the store answers; the next sweep re-derives dropped ranges from transcripts still on the volume |
| `back-off: active until …` | The last network call failed; the hooks skip the network until then | Usually the store or Keycloak was unreachable; wait, or fix reachability |
| `token: valid until …` | A cached Keycloak token | — |
| `token: client credential rejected` | Keycloak refused the secret (400/401) | Secret wrong or rotated: redo 3.1 step 6 and 3.5 |
| `token: store rejects token` | Keycloak issued a token, but PostgREST refused it (401) | Almost always a signing-key rotation, see §5 |
| `unshipped: N transcripts — …` | Transcripts with bytes not yet shipped | Normal right after a session; persistent means the hooks are not running or are in back-off |
| `grafana url: not set` | `MCM_USAGE_GRAFANA_URL` is not in the container env; `now` prints no report links | 3.9 step 3 (optional; capture is unaffected) |

A `ship failed` line in the log with `reason: store 500` means the database refused a batch. The
spooled copy is replayed first on that session's every ship, so the same 500 restarts the back-off
each time and no session ships until it is fixed. Replay the spool file by hand to read PostgREST's
error. The first such case (2026-11-22, SQLSTATE `21000`) was a forked subagent repeating its
parent's model calls under the same message id, fixed by session-wide dedup (tasks.md T077).

The structured log is `$CLAUDE_CONFIG_DIR/usage/cc-usage.log` (JSON lines, session id as correlation
id, capped at 1 MB and rotated once). It never holds a token or a host name.

## 5. Keycloak signing-key rotation

PostgREST reads the realm's public keys once, when it starts, from the file `dev-usage-jwks-init` fetched
(that init refetches on every deploy and every restart, then idles). After a rotation in Keycloak, new
tokens are refused until PostgREST restarts on fresh keys: **redeploy `prod-dev-usage`** in Komodo.
Meanwhile `doctor` shows `store rejects token` and capture spools. Nothing is lost while the spool and
the transcripts last.

## 6. CI

The `app-ci / dev-usage-integration` job runs `pnpm nx dev-usage-integration infrastructure-as-code` on
the `kvm` runner whenever a PR touches the store, the capture script or the realm files. It brings up
real Postgres, PostgREST and a throwaway Keycloak, runs the contract tests, and removes everything.
**Required check: not decided.** This feature does not change branch protection. After the job has
run green on a few PRs, decide whether to require it, and record the decision here.
(`node scripts/ci-status.mjs` reads the live required-check set.)

Run it locally the same way (needs Docker; about 3 minutes; leaves nothing behind):

```bash
MCM_REQUIRE_LIVE_STACK=1 pnpm nx dev-usage-integration infrastructure-as-code
```

## 7. Backup and restore

The nightly host backup dumps the database (`backup.sh` step 6, `dev-usage.dump`, `pg_dump -Fc`). To
restore into a running stack, on the prod host:

```bash
docker cp dev-usage.dump dev-usage-postgres:/tmp/dev-usage.dump
docker exec dev-usage-postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists /tmp/dev-usage.dump'
docker exec dev-usage-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select count(*) from usage.sessions"'
```

Expected: no errors from `pg_restore`, then a session count. Then redeploy the stack, so the schema
re-applies over the restored data (every schema file is idempotent).

**Restore drill** (with the host's restore drill, [Server-Setup-Runbook.md](Server-Setup-Runbook.md)
"Restore drill"): prove a dump restores **without touching the live store**. As the prod user, with
a `dev-usage.dump` from the newest snapshot (restored as in that drill) in the current directory:

```bash
IMG=$(docker inspect -f '{{.Config.Image}}' dev-usage-postgres)
docker run -d --name drill-usage --network none -e POSTGRES_HOST_AUTH_METHOD=trust "$IMG" >/dev/null
for i in $(seq 60); do docker exec drill-usage pg_isready -h 127.0.0.1 -U postgres -q 2>/dev/null && break; sleep 2; done
docker cp dev-usage.dump drill-usage:/tmp/d.dump
docker exec drill-usage sh -c 'createdb -U postgres dev_usage && pg_restore -U postgres -d dev_usage --no-owner --no-acl /tmp/d.dump; psql -U postgres -d dev_usage -Atc "select count(*) from usage.sessions; select count(*) from usage.model_calls"'
docker rm -f drill-usage >/dev/null
```

Expected: two non-zero counts, close to the live store's. `pg_restore` may warn about the roles
(`--no-owner --no-acl` skips them). Any other error means the dump is unusable, so check backup
step 6.

## 8. Asking about usage, and the dashboard

In a session, the `usage` skill (`.claude/skills/usage/SKILL.md`) picks the command. Directly:
`now --session <id>` (offline-capable), `sessions`, `trend --by week|area|activity|feature|spec`,
`compare`, `feature <branch|spec:NNN|id>`, `features`, `findings`, `accept`/`reject`, `sync`, `tag`
(`node scripts/cc-usage.mjs --help`). Grafana's **Claude Code usage** dashboard (`prod-observability`)
shows the weekly trend by activity, area, spec and feature, the features table with outcomes and ratios
(per task, per commit, per 100 lines, rework share, CI-diagnosis share), and the no-feature and
unclassified shares. It reads only the views, as `usage_reader`.

**The reports (feature 113).** A feature in the features table opens **Claude Code usage — feature**.
It shows where the feature's weighted tokens went (token types with their weights, sessions, activities),
its outcomes, and every figure beside the typical value for merged features of the same kind (median,
p10–p90 and n over the 90 days ending at its merge; "too few to compare" below 3). It also shows its
sessions' full usage in three buckets: this feature, other features, no feature. Picking one session
narrows the report to that session's part and hides the typical values. A session id opens
**Claude Code usage — session**: its usage by feature (each linking back with the session selected),
token types, activities, turns over time and its measures against sessions of the same dominant activity
(28 days before it; "too few to compare" below 5). Both reports cover the whole life of the feature or
session and ignore the time picker. `now --session <id>` prints links to both (3.9 step 3).

Findings need a baseline: under 14 days of data, or below a rule's minimum sample, the answer is
`not enough data`. That is expected, not a fault.

**Plan-limit burn (opt-in statusline).** To record the share of the plan limit each activity uses
(FR-033), wrap your statusline. In `~/.claude/settings.json` (user settings, never the committed
ones), with your current statusline command in `CC_USAGE_STATUSLINE_NEXT`:

```json
{ "statusLine": { "type": "command",
  "command": "CC_USAGE_STATUSLINE_NEXT='<your current statusline command>' node /workspaces/mcm/scripts/cc-usage.mjs statusline" } }
```

It prints exactly what your command prints, or nothing when `CC_USAGE_STATUSLINE_NEXT` is unset, and
never fails. It keeps the latest `rate_limits` and the burn per activity in
`$CLAUDE_CONFIG_DIR/usage/ratelimits.json`, locally only. To turn it off, restore your old
`statusLine`.

## 9. When the transcript format drifts

A Claude Code upgrade can change transcript lines. The parser then marks sessions `partial` with reason
`format-drift` rather than storing zeros. To check:

1. `node scripts/cc-usage.mjs oracle-check`: the parser against the committed reference totals.
2. Query recent `partial` sessions and their `partial_reasons` (`GET /v_session_totals?capture_status=eq.partial`).
3. If the format changed: update the fixture generator
   (`scripts/__tests__/fixtures/cc-usage/generate-fixtures.mjs`) to the new shape, regenerate, run
   `pnpm nx cc-usage-oracle infrastructure-as-code` (it runs the pinned reference tool on demand, never
   in CI), fix the parser until `oracle-check` and the parser tests pass, and bump `PARSER_VERSION`.

## 10. Moving the store from PostgreSQL 18 to 19 (feature 120, once)

The store moved to PostgreSQL 19 in feature 120 (proposal #1269), as the first of the five databases, one
stack per pull request. PostgreSQL 19 does **not** start on a data directory written by 18, so the merge
mounts a **new** external volume, `dev-usage-postgres-v19-data`, and the 18 volume, `dev-usage-postgres-data`,
stays untouched as the rollback. Shape and reasons: [specs/120-postgres-19-upgrade/contracts/stack-move.md](../../specs/120-postgres-19-upgrade/contracts/stack-move.md).
The same corrected steps moved Unleash from 16 to 18 ([prod-control-tower.md](prod-control-tower.md), feature 081 US8b).

**Merging the PR is the deploy, so the 19 volume is seeded BEFORE the merge.**

- Merge before step 3: the deploy fails up front with `external volume "dev-usage-postgres-v19-data" not
  found`, and the 18 stack keeps running unchanged. Safe: do steps 1-4, then redeploy.
- Merge after step 3 but before step 4 finishes: the store comes up healthy and **empty**, schema-init
  recreates the tables, and nothing reports it. Steps 3 and 4 are therefore one block; read its
  `COUNTS-EQUAL` before step 5.

**What the outage costs.** From step 1 to step 5 PostgREST is down, so every dev container's capture
**spools** its batches (§2, §4: `spool: N files`) and ships them when the store answers again; nothing is
lost. The Grafana usage dashboard shows no data for the same minutes.

**The image for the throwaway container.** The pre-seed runs the official `postgres:19` image that
`infrastructure-as-code/docker/postgres-19/Dockerfile` is built `FROM`, pinned by the same digest, because the
host has no `mcm-postgres:19` until Komodo builds it at step 5. The two differ only in the `gosu` binary,
which is never used here (`--network none`, removed after step 4), and they read the same data directory. If
Renovate has since moved that `FROM` line, use its new value: any 19.x reads the directory.

Paste each block on its own and check its stated output before the next. If a block opens a new shell, set
`IMG`, `DIR` and `Q` again first (an empty `$DIR` writes to `/`). Until step 5, `docker start
dev-usage-postgrest` returns you to 18 unchanged.

```sh
# Run on the prod host (`sudo machinectl shell prod@`) against the PROD rootless daemon. The containers
# are Komodo-managed: use their names, never a hand-run `docker compose`.
IMG='postgres:19.0-alpine3.25@sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89'
DIR=$HOME/120-dev-usage-v19; mkdir -p "$DIR" && chmod 700 "$DIR"
# Every base table of the `usage` schema with its row count, so a table added later is counted too.
Q="select table_name, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from usage.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'usage' and table_type = 'BASE TABLE' order by 1"

# ── 0. PRE-FLIGHT (read-only) ─────────────────────────────────────────────────────────────────────
docker ps --filter name=dev-usage --format '{{.Names}}\t{{.Image}}\t{{.Status}}'   # postgres, both inits on mcm-postgres:18
docker volume ls --format '{{.Name}}' | grep '^dev-usage-postgres'                 # ONLY dev-usage-postgres-data
docker exec dev-usage-postgres psql -U dev_usage -d dev_usage -Atc "$Q" | tee "$DIR/counts-18.txt"   # 8+ rows, sessions > 0
docker pull -q "$IMG"                     # pull now, not mid-outage

# ── 1. FREEZE: stop the only writer (the database keeps running for the dump) ──────────────────────
docker stop dev-usage-postgrest

# ── 2. DUMP the 18 instance ───────────────────────────────────────────────────────────────────────
docker exec dev-usage-postgres pg_dumpall -U dev_usage > "$DIR/dev-usage-18.sql"
grep -c 'PostgreSQL database cluster dump complete' "$DIR/dev-usage-18.sql"        # 1
grep -c '^COPY' "$DIR/dev-usage-18.sql"                                             # non-zero
```

```sh
# ── 3 + 4. CREATE the 19 volume and PRE-SEED it in a throwaway container (one block, see above) ────
#  The password, from the RUNNING 18 container — never typed, never a `read` inside a pasted block.
DEV_USAGE_PG_PASSWORD=$(docker exec dev-usage-postgres printenv POSTGRES_PASSWORD)
echo "password length: ${#DEV_USAGE_PG_PASSWORD}"                                    # non-zero
docker volume create dev-usage-postgres-v19-data
docker run -d --name dev-usage-seed19 --network none \
  -e POSTGRES_USER=dev_usage -e POSTGRES_PASSWORD="$DEV_USAGE_PG_PASSWORD" -e POSTGRES_DB=dev_usage \
  -v dev-usage-postgres-v19-data:/var/lib/postgresql "$IMG"
# Bounded wait on TCP (a socket check can pass against the entrypoint's temporary init server). Expect READY.
for i in $(seq 1 60); do
  docker exec dev-usage-seed19 pg_isready -h 127.0.0.1 -U dev_usage -d dev_usage -q 2>/dev/null && { echo READY; break; }
  [ "$(docker inspect -f '{{.State.Running}}' dev-usage-seed19)" = true ] || { echo EXITED; docker logs dev-usage-seed19 2>&1 | tail -30; break; }
  sleep 2
done
docker exec dev-usage-seed19 psql -U dev_usage -d dev_usage -Atc 'show server_version_num; show data_directory'   # 19xxxx, /var/lib/postgresql/19/docker
docker exec -i dev-usage-seed19 psql -U dev_usage -d postgres -q < "$DIR/dev-usage-18.sql" > /dev/null 2> "$DIR/restore.err"
cat "$DIR/restore.err"     # EXACTLY: role "dev_usage" already exists / database "dev_usage" already exists
docker exec dev-usage-seed19 psql -U dev_usage -d dev_usage -Atc "$Q" > "$DIR/counts-19.txt"
diff "$DIR/counts-18.txt" "$DIR/counts-19.txt" && echo COUNTS-EQUAL                  # MUST print COUNTS-EQUAL
```

```sh
# Only after COUNTS-EQUAL: free the volume for the stack.
docker stop dev-usage-seed19 && docker rm dev-usage-seed19

# ── 5. MERGE the PR, then redeploy `prod-dev-usage` in Komodo EXPLICITLY ──────────────────────────
#    Do not wait on a webhook. The deploy builds mcm-postgres:19, recreates the store on the new volume,
#    re-applies the schema (idempotent) and starts PostgREST again.

# ── 6. VERIFY (usually a new shell: set DIR and Q again) ────────────────────────────────────────────
docker ps --filter name=dev-usage --format '{{.Names}}\t{{.Image}}\t{{.Status}}'   # all on mcm-postgres:19 / postgrest, healthy
docker inspect dev-usage-postgres --format '{{range .Mounts}}{{.Name}} -> {{.Destination}} {{end}}'
#                                     dev-usage-postgres-v19-data -> /var/lib/postgresql  (nothing else)
docker exec dev-usage-postgres psql -U dev_usage -d dev_usage -Atc 'show server_version'   # 19.x
docker exec dev-usage-postgres psql -U dev_usage -d dev_usage -Atc "$Q" > "$DIR/counts-live19.txt"
diff "$DIR/counts-18.txt" "$DIR/counts-live19.txt" && echo LIVE-COUNTS-EQUAL       # MUST print LIVE-COUNTS-EQUAL
```

Then the app-level check, from the dev container (§4): after the next ship, `node scripts/cc-usage.mjs doctor`
shows a recent `last ship:`, `spool: 0 files` and no `back-off:` line. Counts may then **exceed** the 18 ones:
that is the spooled capture arriving. The §3.4 `curl` still answers `401`.

**Rollback** (any time after step 5): *Closed 2026-12-20: the 18 volume was deleted after the soak (Afterwards
below), so this rollback is no longer possible; a restore now means a dump into a new 19 volume.* Revert the
merge in a pull request (`main` is protected), merge it, and redeploy `prod-dev-usage`. 18 restarts on
`dev-usage-postgres-data`, which holds the store as it was at step 1. Capture shipped to 19 after the cutover
is **not** carried back. `"$DIR/dev-usage-18.sql"` is a second way back.

**Afterwards**: once 19 has run for a while, delete `dev-usage-postgres-data` and `$DIR`. Neither deletion
is part of this procedure. **Done 2026-12-20** ([infra-image-scanning.md](infra-image-scanning.md)).

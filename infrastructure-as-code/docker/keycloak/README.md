# Keycloak Docker Compose Setup

## Setup Instructions

The compose file is configured to pull a postgres image and create a container for keycloak-store-postgres, and pull a keycloak image and create a container for keycloak-service, and pull a mailpit image and create a container for keycloak-mailpit.

### Prerequisites

- Docker Desktop installed and running.
- Docker Compose (included with Docker Desktop).

### Network

Docker Compose file expects two external docker networks, `backend-network` and `keycloak-network`, to have already been created.  If either does not exist in your docker environment, you must run the below commands:

```bash
docker network create backend-network
docker network create keycloak-network
```

Other compose files that have services running on the same docker network (`backend-network`) can connect to this keycloak container by referencing `keycloak-service:8080` (feature 020 unified the service key and container_name to `keycloak-service`; the old bare `keycloak` name no longer resolves).

### Database

This setup uses a separate Postgres container for Keycloak's database with a docker volume to persist data across container instances.

### Creating Required Secrets

Credentials are externalized to the per-stack env file `infrastructure-as-code/docker/stacks/auth.env`
(gitignored), interpolated as fail-fast `${VAR:?}` refs. Feature 022 made the DB password a **single
source of truth**: both `keycloak-store-postgres` (`POSTGRES_PASSWORD`) and `keycloak-service`
(`KC_DB_PASSWORD`) interpolate the SAME `${KC_DB_PASSWORD}` — no `secrets/*.txt` file-secret, no
`.env.local`.

Mint the dev values once (creates `stacks/auth.env` from
`infrastructure-as-code/docker/stacks/auth.env.example`, including a random
`KC_DB_PASSWORD`):

```bash
node scripts/gen-dev-secrets.mjs
```

> On an EXISTING Postgres volume, the DB keeps its original password — set `KC_DB_PASSWORD` in
> `stacks/auth.env` to that value (or wipe `keycloak-store-postgres-v19-data` to re-init with a fresh one).

### Running Keycloak

Preferred (resolves `${KC_DB_PASSWORD}` etc. from `stacks/auth.env` via the Nx target):

```bash
pnpm nx up-auth infrastructure-as-code
```

Or directly — you MUST pass the env file so the `${VAR:?}` refs interpolate:

```bash
docker compose -f compose.yaml --env-file ../stacks/auth.env up -d
```

### Accessing Keycloak

Once the container is running, access the Keycloak admin console at:

- **URL:** <http://localhost:8099>
- **Username:** admin
- **Password:** the `KC_BOOTSTRAP_ADMIN_PASSWORD` value in `stacks/auth.env` (it creates the `admin` user only on a database that has no admin yet; after that, use whatever password that user now has)

### Cleaning Up

To remove the containers and clean up:

```bash
# Stop and remove containers
docker compose down
```

## Notes

- Keycloak is started in development mode (`start-dev`) which is suitable for local development only.
- Keycloak will be accessible from the host on `http://localhost:8099`.  
- For the admin console and API access, port 8099 is exposed externally, but containers running on the same docker network should use port 8080.
- The test mail client for use with keycloak will be accessible from the host on `http://localhost:8025/`.
- Other compose files that have services running on the same docker network (`backend-network`) can connect to this keycloak container by referencing `keycloak-service:8080` (feature 020 unified the service key and container_name to `keycloak-service`; the old bare `keycloak` name no longer resolves).
- For more information on running Keycloak in a container, please see <https://www.keycloak.org/server/containers>
- For more information on configuring Keycloak, please see <https://www.keycloak.org/server/configuration>
- For more information on Keycloak health checks, please see <https://www.keycloak.org/observability/health>
- To track progress of Keycloak being able to accept docker secrets via _FILE, please see <https://github.com/keycloak/keycloak/issues/43958>

## Keycloak 26.8.2 needs `kc-admin-api` on `mcm-bff-service` (feature 090)

From 26.8.2, an Admin API token without the `kc-admin-api` scope gets 401, logged as `Expected audience
not available in the token`. The migration creates the scope and gives it to `admin-cli` and
`security-admin-console`, but not to our clients. So every BFF admin call fails after an upgrade: user
lookup, registration, verification email, forced logout and the last-administrator check.

- **A fresh realm** gets it from the realm files. They must define the scope as well as assign it,
  because import ignores a reference to a scope the file does not define.
- **An existing realm**, including production and a local stack with an existing volume, needs the
  script. Run it **before** moving to 26.8.2 and there is no outage. It also repairs a realm already
  upgraded.

```bash
# Reports what is missing and changes nothing. Then run again with --apply.
KC_URL=<admin URL> KC_ADMIN_PASSWORD=<bootstrap admin password> \
  node infrastructure-as-code/docker/keycloak/scripts/ensure-admin-api-scope.mjs
```

**The script cannot sign in as an admin with two-factor**, because it sends only a password. Production's
admin uses two-factor and its bootstrap `admin` no longer exists, so production takes the console route
instead: move to 26.8.2, whose migration creates the scope, then go to **Clients → mcm-bff-service → Client
scopes → Add client scope → `kc-admin-api` → Add → Default**. BFF admin calls answer 401 until that is done,
so merge the bump only when someone is ready at the console.

## Production's realm was configured by hand (feature 092)

A realm file applies only when a realm is first created, so a change to `prod-realm.json` does not reach the
running production realm. Make the same change in the console. CI cannot see a difference, because it imports
its own realm file. Two differences have already caused failures that only production showed:

- **`mcm-bff-service` needs `view-users`, `view-clients` and `manage-users`.** Without `view-clients`, account
  deletion by an administrator and self-registration both fail. `query-clients` is not enough: the lookup
  answers 200 with an empty list.
- **`movie-collection-manager` must list every address `/bff-api/auth/init` registers.** That route needs
  `manage-clients`, which production deliberately does not grant, so it cannot add them there. Keycloak
  refuses anything unlisted with `Invalid parameter: redirect_uri`.

## ⚠️ Realm JSON takes NO comments — not even a `_comment` key

Keycloak's import deserializes these files into `RealmRepresentation` with unknown fields **rejected**.
An extra key does not get ignored; the import fails, the server refuses to start, the container goes
`unhealthy`, and every job that depends on it dies at bring-up:

```text
ERROR: Unrecognized field "_comment_accessTokenLifespan" (class org.keycloak.representations.idm.RealmRepresentation)
ERROR: Failed to run import
```

Measured on app-ci run 1611 (feature 052), where a one-line explanatory key cost a full CI run. Note
that `python -c "import json"` says the file is **valid** — JSON syntax is not the constraint here, the
Keycloak schema is. So a local parse check proves nothing about whether the realm will import.

Document a realm setting **here**, not in the JSON. `scripts/__tests__/keycloak-realm-schema.test.mjs`
fails on any `_`-prefixed key at any depth.

### Why `ci-realm.json` and `dev-realm.json` set `accessTokenLifespan: 5400` while `prod-realm.json` keeps `300`

Feature 052. Playwright creates a fresh `BrowserContext` per test, each reloading the `storageState`
snapshot global setup froze at the start of the run. With a 300 s token that snapshot is expired five
minutes in, so **every later test had to refresh before it could do anything** — a measured 1.9 s
median interval against the BFF's per-session refresh limit of 2 per 30 s, which rejected 35 of 115
attempts and bounced those tests to the login screen. A token that outlives the job's 75-minute
timeout removes the driver.

Feature 054 (3f30c456, item #168) extended it to `dev-realm.json`, because a local full-suite E2E run
hit the same refresh-limit bounce: dev and CI both use 5400 s, and only `prod-realm.json` keeps 300 s.
Production is untouched — no security control is relaxed. Local development therefore does **not** see
realistic expiry; exercise it deliberately. The refresh path keeps deliberate coverage:
`agent-session-refresh.spec.ts` ages the session's server-held access token rather than waiting for expiry.

### Proving a realm edit actually imports (one minute, no CI)

The guard catches `_`-prefixed keys; only Keycloak can tell you the realm truly deserializes. Run the
importer against the real image before pushing a realm change:

```bash
mkdir -p /tmp/kcimport && cp ci-realm.json /tmp/kcimport/grumpyrobot-realm.json   # name must match the realm
docker run --rm \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
  -e KEYCLOAK_CLIENT_SECRET=x -e KEYCLOAK_SERVICE_CLIENT_SECRET=x \
  -e AGENT_SUBJECT_TOKEN_CLIENT_SECRET=x -e AGENT_GATEWAY_CLIENT_SECRET=x -e MC_SERVICE_CLIENT_SECRET=x \
  -e E2E_TEST_PASSWORD=x -e E2E_ROPC_CLIENT_SECRET=x \
  -v /tmp/kcimport:/opt/keycloak/data/import:ro \
  quay.io/keycloak/keycloak:26.8.2 import --dir /opt/keycloak/data/import
# want: "Realm 'grumpyrobot' imported"
```

The `${VAR}` placeholders are resolved from container env at import time, so any non-empty values do
for a syntax/schema proof.

## Moving the store to PostgreSQL 19 (feature 120 US5, once)

`keycloak-store-postgres` moved to PostgreSQL 19 in feature 120 (proposal #1269). It was the last of the five
databases, moved after the method had run three times in production. 19 does **not** start on an 18 data
directory, so the merge mounts a **new** external volume, `keycloak-store-postgres-v19-data`. The 18 volume,
`keycloak-store-postgres-data`, stays untouched as the rollback. Shape and reasons:
[specs/120-postgres-19-upgrade/contracts/stack-move.md](../../../specs/120-postgres-19-upgrade/contracts/stack-move.md).
The same steps moved the usage store, the assistant's checkpoint store and the two observability databases.

**This database holds the production realm, which was configured by hand (feature 092 above), so the dump and
restore are the whole point.** That means users, their credentials, clients and their secrets, roles,
and persisted sessions. Nothing re-creates them: the realm import on start skips a realm that already
exists, so an empty volume does **not** come back as the production realm.

**Merging the PR is the deploy, so the 19 volume is created and seeded BEFORE the merge.**

- **Merge before the volume exists**: the deploy fails up front (`external volume
  "keycloak-store-postgres-v19-data" not found`), and 18 keeps running. That outcome is safe.
- **Merge after creating the volume but before step 5**: Keycloak starts on an empty database and imports
  the committed `prod-realm.json` *template*, without the hand-made configuration. Sign-in breaks for
  everyone. This is the outcome to avoid, so backing out before the merge also removes the 19 volume.

The pre-seed runs the official `postgres:19` image that `infrastructure-as-code/docker/postgres-19/Dockerfile`
is built `FROM`, by the same digest, because the host has no `mcm-postgres:19` until Komodo builds it.
**Steps 1-6 are a sign-in outage of a few minutes.** While `keycloak-service` is down, nobody can sign in
and tokens cannot be refreshed. Services that already hold the signing keys (JWKS) go on validating the
access tokens already issued.

Paste each block on its own and check its stated output before the next one. If a block opens a new shell,
set `IMG`, `DIR`, `Q` and `QK` again first (the first block). Until step 6 (the merge), `docker start
keycloak-service` returns you to 18 unchanged; after that start, also run
`docker volume rm keycloak-store-postgres-v19-data`.

```sh
# Run on the prod host (`sudo machinectl shell prod@`) against the PROD rootless daemon; containers are
# Komodo-managed, so use their names, never a hand-run `docker compose`.
IMG='postgres:19.0-alpine3.25@sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89'
DIR=$HOME/120-keycloak-v19; mkdir -p "$DIR" && chmod 700 "$DIR"
# Q: every base table with its row count, for the seed comparison (Keycloak stopped, so nothing moves).
Q="select table_schema||'.'||table_name, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type = 'BASE TABLE' order by 1"
# QK: the rows that must survive the redeploy. A running Keycloak adds sessions and events, so the live
# check uses this set instead of Q.
QK="select 'realm',count(*) from realm union all select 'client',count(*) from client union all select 'user_entity',count(*) from user_entity union all select 'credential',count(*) from credential union all select 'keycloak_role',count(*) from keycloak_role union all select 'user_role_mapping',count(*) from user_role_mapping union all select 'keycloak_group',count(*) from keycloak_group union all select 'user_group_membership',count(*) from user_group_membership union all select 'component',count(*) from component union all select 'databasechangelog',count(*) from databasechangelog order by 1"
echo "DIR=$DIR"
```

Expected: `DIR=/home/prod/120-keycloak-v19`.

```sh
# ── 0. PRE-FLIGHT (read-only) ─────────────────────────────────────────────────────────────────────
docker ps --filter name=keycloak --format '{{.Names}}\t{{.Image}}\t{{.Status}}'   # both healthy; the store on mcm-postgres:18
docker exec keycloak-store-postgres psql -U keycloak -d keycloak -Atc 'show server_version'    # 18.x
docker volume ls --format '{{.Name}}' | grep '^keycloak-store-postgres'           # ONLY keycloak-store-postgres-data
docker exec keycloak-store-postgres psql -U keycloak -d keycloak -Atc "select pg_size_pretty(pg_database_size('keycloak'))"
df -h "$HOME" | tail -1                                     # Avail far above the size above
docker pull -q "$IMG"                                       # pull now, not mid-outage
```

```sh
# ── 1. FREEZE: stop Keycloak (its database keeps running for the dump) ────────────────────────────
docker stop keycloak-service                                # keycloak-service
# ── 2. COUNT the 18 state, now that nothing writes ────────────────────────────────────────────────
docker exec keycloak-store-postgres psql -U keycloak -d keycloak -Atc "$Q"  > "$DIR/keycloak-18.txt"
docker exec keycloak-store-postgres psql -U keycloak -d keycloak -Atc "$QK" > "$DIR/keycloak-keep-18.txt"
cat "$DIR/keycloak-keep-18.txt"
#   10 lines; realm 2 (master + grumpyrobot), user_entity = your users + service accounts, credential >= 1
```

```sh
# ── 3. DUMP the 18 instance ───────────────────────────────────────────────────────────────────────
docker exec keycloak-store-postgres pg_dumpall -U keycloak > "$DIR/keycloak-18.sql"
grep -c 'PostgreSQL database cluster dump complete' "$DIR/keycloak-18.sql"         # 1
```

```sh
# ── 4. CREATE the 19 volume, start a throwaway 19 container on it (no network), wait ──────────────
KC_DB_PASSWORD=$(docker exec keycloak-store-postgres printenv POSTGRES_PASSWORD)
echo "password length: ${#KC_DB_PASSWORD}"                                         # non-zero; STOP on a 0
docker volume create keycloak-store-postgres-v19-data
docker run -d --name keycloak-seed19 --network none \
  -e POSTGRES_USER=keycloak -e POSTGRES_PASSWORD="$KC_DB_PASSWORD" -e POSTGRES_DB=keycloak \
  -v keycloak-store-postgres-v19-data:/var/lib/postgresql "$IMG"
for i in $(seq 1 60); do
  docker exec keycloak-seed19 pg_isready -h 127.0.0.1 -U keycloak -d keycloak -q 2>/dev/null && { echo READY; break; }
  [ "$(docker inspect -f '{{.State.Running}}' keycloak-seed19)" = true ] || { echo EXITED; docker logs keycloak-seed19 2>&1 | tail -30; break; }
  sleep 2
done
#   READY. On EXITED: stop here and read the logs.
```

```sh
# ── 5. RESTORE, compare every table, then free the volume ─────────────────────────────────────────
docker exec keycloak-seed19 psql -U keycloak -d keycloak -Atc 'show server_version_num; show data_directory'
#   190000 / /var/lib/postgresql/19/docker
docker exec -i keycloak-seed19 psql -U keycloak -d postgres -q < "$DIR/keycloak-18.sql" > /dev/null 2> "$DIR/restore.err"
cat "$DIR/restore.err"
#   EXACTLY: ERROR:  role "keycloak" already exists / ERROR:  database "keycloak" already exists
docker exec keycloak-seed19 psql -U keycloak -d keycloak -Atc "$Q" > "$DIR/keycloak-19.txt"
diff "$DIR/keycloak-18.txt" "$DIR/keycloak-19.txt" && echo COUNTS-EQUAL            # MUST print COUNTS-EQUAL
docker stop keycloak-seed19 && docker rm keycloak-seed19                         # only after COUNTS-EQUAL
```

**6. Merge the PR, then redeploy `prod-auth` in Komodo explicitly** (Stacks → `prod-auth` → Deploy). The
deploy builds `mcm-postgres:19`, recreates the store on the new volume and starts Keycloak, which finds its
realm and skips the import.

```sh
# ── 7. VERIFY (a new shell? run the first block again) ────────────────────────────────────────────
docker ps --filter name=keycloak --format '{{.Names}}\t{{.Image}}\t{{.Status}}'   # store on mcm-postgres:19; both healthy
docker inspect keycloak-store-postgres --format '{{range .Mounts}}{{.Name}} -> {{.Destination}} {{end}}'
#   keycloak-store-postgres-v19-data -> /var/lib/postgresql  (nothing else)
docker exec keycloak-store-postgres psql -U keycloak -d keycloak -Atc 'show server_version'    # 19.x
docker exec keycloak-store-postgres psql -U keycloak -d keycloak -Atc "$QK" > "$DIR/keycloak-keep-19.txt"
diff "$DIR/keycloak-keep-18.txt" "$DIR/keycloak-keep-19.txt" && echo LIVE-COUNTS-EQUAL   # MUST print
docker logs --since 10m keycloak-service 2>&1 | grep -c -E 'ERROR|Liquibase.*(fail|error)'   # 0
```

Then sign out of the app and sign in again with your own account. The sign-in must work with your existing
password, which proves the credentials came across. Open the admin console on the tailnet (`:19099`), sign in
as before, and check that the `grumpyrobot` realm shows your users and clients.

**Rehearsed** in the dev container (feature 120 T035): these blocks, run as written against a stand-in 18
store that holds a real Keycloak 26.8.2 schema with the dev realm imported, print every expected line, and a
realm user signs in with the same password against the restored 19 store (FR-009).

### Rollback (feature 120 US5)

*Closed 2026-12-20: the 18 volume was deleted after the soak (Afterwards), so this rollback is no longer
possible; a restore now means a dump into a new 19 volume.*

Revert the merge through a pull request, merge it, and redeploy `prod-auth`. 18 starts again on the untouched
`keycloak-store-postgres-data`, in the state of step 1. Users, passwords and settings changed on 19 after the
cutover are **not** carried back. The dump in `$DIR` is a second way back.

### Afterwards

Once 19 has run for a while: delete `keycloak-store-postgres-data` and `$DIR`. **Neither deletion is part of
this procedure.** **Done 2026-12-20** ([infra-image-scanning.md](../../../docs/runbooks/infra-image-scanning.md)).

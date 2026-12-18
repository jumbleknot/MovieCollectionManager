# Runbook: Local Dev Infrastructure & Environment Variables

> Setup and operational reference, loaded on demand — indexed from AGENTS.md. The load-bearing gotchas (Redis-or-500, replica-set MongoDB, Keycloak-before-app) are stated below, with the replica-set rule also in [openwiki/gotchas/cascade-delete-and-replica-set.md](../../openwiki/gotchas/cascade-delete-and-replica-set.md); of the config *rules*, `.env` no-inline-comments is [openwiki/gotchas/env-file-inline-comments.md](../../openwiki/gotchas/env-file-inline-comments.md), `TRUSTED_PROXY` is under *Environment Variables* below, and the `@/*` alias is `frontend/mcm-app/tsconfig.json`'s `paths` (`@/*` → `src/*`). This runbook holds the full procedures and the env-var tables.

## Local Dev Infrastructure

All dev/test infrastructure is split (feature 020) into **four independently operable named Compose stacks** under `infrastructure-as-code/docker/stacks/` — `auth`, `mcm`, `audit`, `observability`. Each is its own Compose project (`-p <stack>`) defined by a thin `include:`-only aggregator that pulls in only that stack's per-service files. The single root `compose.yaml` aggregator is **retired** (now a pointer). Stacks share the pre-created external networks for cross-stack traffic.

**First-time setup** (run once per machine):

```bash
docker network create backend-network
docker network create keycloak-network
docker network create movie-assistant-mcp-network
docker volume create mc-service-store-mongo-data
docker volume create keycloak-store-postgres-v19-data       # auth (PostgreSQL 19 since feature 120): a NEW, empty volume,
                                                            # so up-auth re-imports the dev realm; your old
                                                            # keycloak-store-postgres-data is unused from then on
docker volume create mcm-bff-cache-redis-data
docker volume create mcm-bff-store-mongo-data
docker volume create movie-assistant-store-postgres-v19-data   # agents (PostgreSQL 19 since feature 120; an old
                                                            # movie-assistant-store-postgres-data is unused and can be removed)
docker volume create agent-audit-opensearch-v3-data     # audit (OpenSearch 3)
docker volume create agent-audit-opensearch-snapshots   # audit snapshot repo — chown to the node uid before first use
pnpm nx build mc-service                                # builds mc-service:latest — up-mcm and up-all need it
```

> **`pull access denied for mc-service` is a missing build, not a registry login problem.** `mc-service:latest` is built locally and published to no registry, and `up-mcm` / `up-all` do not build it, so on a fresh engine they fail with `pull access denied for mc-service, repository does not exist or may require 'docker login'`. Compose stops during the pull stage, so no `mcm` container is created. Do not `docker login`: run `pnpm nx build mc-service` (3m 43s on a fresh dev container, 2026-11-04) and re-run the target. Compose also does not rebuild an image that already exists, so re-run the build to pick up `mc-service` code changes.

The Keycloak DB password (`KC_DB_PASSWORD`) is no longer a separate `.env.local` / file-secret
(feature 022) — it is one of the per-stack credentials minted into `stacks/auth.env` below and
interpolated by both Postgres and Keycloak.

**Generate local stack credentials (feature 021 — run once, before any `up-*`):**

```bash
node scripts/gen-dev-secrets.mjs
```

Every credential in the four stacks is externalized to a `${VAR:?…}` interpolation reference — no clear-text secret lives in a tracked compose file. The generator mints real per-machine values from the committed `infrastructure-as-code/docker/stacks/<stack>.env.example` templates into gitignored `<stack>.env` files, which Compose reads via each stack's `include` `env_file:` (and the Nx target's `--env-file`).

- **Idempotent**: a second run leaves every existing value in a stack's `.env` exactly as it is (your running stacks keep their values), and adds only the keys its `.env.example` has gained since the file was written. `--force` rotates; `--stack=<auth|mcm|audit|observability>` scopes to one.
- **Fail-fast**: if a required value is missing/blank, `docker compose up`/`config` aborts naming the var (e.g. `required variable KC_BOOTSTRAP_ADMIN_PASSWORD is missing a value: set in stacks/auth.env`). Run the generator and retry.
- **Boundary**: `<stack>.env` is gitignored; `<stack>.env.example` is tracked (a `!*.env.example` carve-out in `.gitignore`). **Never commit a `<stack>.env`.** A CI gate (`scripts/check-no-inline-secrets.mjs`, run by `guardrails.yml`) fails the build if any literal credential is re-inlined into a compose file.
- See `infrastructure-as-code/docker/stacks/README.md` and `specs/021-externalize-compose-secrets/` for the full model.

**Project the realm's client secrets into the BFF env files (feature 039 — run once after gen-dev-secrets). This does NOT import the realm — `up-auth` does:**

```bash
node scripts/gen-dev-env.mjs
```

`up-auth` now imports the committed `grumpyrobot` realm on a **fresh** `keycloak-store-postgres-v19-data` volume automatically (the `keycloak/compose.dev.yaml` overlay adds `--import-realm` + the placeholder-only `keycloak/dev-realm.json`; Keycloak resolves the `${…}` secret placeholders from `stacks/auth.env`). So a from-scratch box gets the realm, its app clients, and `e2e-test-user` with **no manual import**. `gen-dev-env.mjs` then projects the realm's client secrets from `auth.env` into `frontend/mcm-app/.env.docker` (and syncs `.env.local`), so the imported realm's client secrets == the dev BFF's client secrets by construction — a login works on first boot. Verify a fresh seed end-to-end with `node verify/verify-fresh-realm-seed.mjs`. The import is **non-destructive** (`IGNORE_EXISTING`): an established volume whose realm already exists is left untouched.

> **Rotating a password-on-first-init credential** (postgres / OpenSearch): these images bake the password into their data volume on first init and ignore later env changes. To actually rotate one, regenerate the `.env` (`--force`) **and** recreate the service with a fresh volume (`docker volume rm <name>` then re-create) — otherwise the container keeps the volume's original password and auth fails. Redis/Unleash-token/app-secret values have no such persistence and rotate on a plain restart. **RustFS is in this second group** (feature 080): it does not bake its access/secret key into the drive — measured by starting it on a migrated drive with a different pair, which the new pair could read and the old pair could not (`specs/080-minio-to-rustfs/research.md` R6 step 5). Rotating `LANGFUSE_RUSTFS_SECRET_KEY` or `BACKUP_TEST_S3_SECRET_KEY` is an `.env` change plus recreating the RustFS service **and its init** (the init passes the same pair to `curl`); no volume is touched.
>
> **Keycloak stale-password recovery now auto-reseeds the realm (feature 039).** The documented fix for a `password authentication failed for user "keycloak"` crash is still to wipe `keycloak-store-postgres-v19-data` — but that no longer drops you into an empty Keycloak: the next `pnpm nx up-auth` re-imports the `grumpyrobot` realm automatically. Full recovery from scratch: `docker rm -f keycloak-service keycloak-store-postgres keycloak-mailpit` → `docker volume rm keycloak-store-postgres-v19-data` → `docker volume create keycloak-store-postgres-v19-data` → `node scripts/gen-dev-secrets.mjs && node scripts/gen-dev-env.mjs` → `pnpm nx up-auth infrastructure-as-code`. (Force-remove the containers first, or the external volume stays attached and the wipe silently no-ops.)
>
> **Historical-credential scrub (`git filter-repo`)**: purging the pre-feature-021 literals from git *history* is a separate, coordinated post-merge step (see `specs/021-externalize-compose-secrets/` US3). It needs `git-filter-repo` (a dev-machine tool, **not** a repo dependency): install via `pipx install git-filter-repo` (or `pip install git-filter-repo`). Run only on a fresh mirror clone, never on your working branch.

**Stacks & profiles:**

| Stack (project) | Default services | Profiles |
| --- | --- | --- |
| `auth` | `keycloak-service` + `keycloak-store-postgres` + `keycloak-mailpit` | `vault` → + `vault-service` (prod) |
| `mcm` | test infra: `mc-service-store-mongo` (+ rs-init) + `mcm-bff-cache-redis` + `mcm-bff-store-mongo` | `app` → + `mc-service`; `bff-nonsecure` → + `mcm-bff-service-nonsecure` (:8082); `bff-secure` → + `mcm-bff-service-secure` (:8081) + `mcm-bff-tls-proxy` (:8443); `agents` → gateway + 3 MCP + `movie-assistant-store-postgres`; `agents-metro` → `movie-assistant-gateway-metro` |
| `audit` | — | `audit` → `agent-audit-opensearch` |
| `observability` | — | `observability` → LangFuse + otel-lgtm + `opa-service` + `unleash-service` |

> **Bring `auth` up BEFORE the `mcm` `app` profile** — there is no cross-project `depends_on` (feature 020); the ordering is manual. mc-service does **not** wait for Keycloak: `axum-keycloak-auth` runs OIDC discovery (and the JWKS fetch) in a background task at startup, and the service binds and serves immediately. If discovery fails — Keycloak down or unreachable — mc-service still starts and `/health` answers, but **every protected request is rejected with 401**, so the symptom is a working-looking backend that refuses every login, not a crash or a hang (pinned by `unauthenticated_401_is_returned_even_when_keycloak_is_unreachable` in `backend/mc-service/tests/integration/health_test.rs`).

Via Nx (from repo root):

```bash
pnpm nx up-auth infrastructure-as-code           # keycloak trio (add --args=--profile=vault for vault-service)
pnpm nx up-mcm infrastructure-as-code            # mcm test infra + mc-service (--profile app)
pnpm nx up-audit infrastructure-as-code          # agent-audit-opensearch
pnpm nx up-observability infrastructure-as-code  # LangFuse + otel + opa + unleash
pnpm nx up-all infrastructure-as-code            # auth then mcm app, in order
pnpm nx down-mcm / down-auth / down-audit / down-observability / down-all
pnpm nx ps infrastructure-as-code                # status
```

Direct compose (e.g. to add the BFF or agents profile to the mcm stack):

```bash
docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml --profile app --profile bff-nonsecure up -d
docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml --profile agents up -d
docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml down   # tears down ONLY the mcm stack
```

> **Note:** `--profile` flags must come BEFORE `up`/`down` with Docker Compose v2.
>
> **Note:** Each stack is its own project, so `down` on one stack no longer tears down the others (the old single-project footgun is gone).

**Agents under the mcm stack (`--profile agents`) — the heavy variant (postgres checkpointer):** this is distinct from `scripts/agent-stack.mjs`, which is the *light* E2E variant (`docker run` + in-memory checkpointer, no postgres). The `--profile agents` gateway needs its Keycloak client secret for tool calls (token exchange) — there is no committed source, so supply it from the running Keycloak:

```bash
# fetch the agent-gateway client secret (Keycloak must be up)
SECRET=$(cd agents/movie-assistant && uv run python -c "import sys;sys.path.insert(0,'tests/integration');import kc_admin;print(kc_admin.gateway_secret(kc_admin.admin_token()))")
AGENT_GATEWAY_CLIENT_SECRET="$SECRET" docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml --profile agents up -d
```

Without the secret the gateway runs but tool calls fail-closed (chat works, add/query/organize don't). Host Ollama must be serving `qwen2.5`/`qwen2.5:32b` (the gateway's compose file pins `MODEL_PROVIDER=ollama`). `spreadsheet-mcp` reaches Redis over `mcm-bff-network` (wired into its compose).

**Endpoints when running:**

| Service | URL |
| --- | --- |
| MongoDB | `mongodb://localhost:27017` |
| Redis | `redis://localhost:6379` |
| mc-service | `http://localhost:3001` |
| Keycloak Admin UI | `http://localhost:8099` (`admin` / `KC_BOOTSTRAP_ADMIN_PASSWORD` from `stacks/auth.env`) |
| Mailpit | `http://localhost:8025` |

**Volume architecture**: Each stack aggregator uses `include:` to incorporate individual service compose files. Persistent data volumes are declared `external: true` with explicit names in each service's compose file so they keep their names after `include:` merges them (Docker Compose would otherwise prefix them with the project name):

| Volume name | Declared in | Owned by |
| --- | --- | --- |
| `mc-service-store-mongo-data` | `infrastructure-as-code/docker/mc-service/compose.yaml` | mc-service compose |
| `keycloak-store-postgres-v19-data` | `infrastructure-as-code/docker/keycloak/compose.yaml` | keycloak compose |
| `mcm-bff-cache-redis-data` | `infrastructure-as-code/docker/bff/compose.yaml` | bff compose |
| `mcm-bff-store-mongo-data` | `infrastructure-as-code/docker/bff/compose.yaml` | bff compose |

The transient volume `keycloak-mailpit-data` (stores emails) is not external, but carries an explicit `name:` so it gets no project prefix — it is wiped by `down --volumes`, which is acceptable since emails are ephemeral.

`docker compose down --volumes` only wipes transient volumes (`keycloak-mailpit-data`); the persistent external volumes are untouched. To wipe persistent data, remove the external volumes manually after `docker compose down`.

**Without Redis, the BFF /login endpoint returns 500 "Authentication failed"** because the rate-limiter's first Redis call fails before returning a typed error.

**Integration tests require a replica-set-enabled MongoDB** — `MongoCollectionRepository::delete()` uses a multi-document transaction. Standalone MongoDB does not support transactions. The mcm stack starts `mc-service-store-mongo` with `--replSet rs0` and runs `mc-service-store-mongo-rs-init` automatically. For CI environments not using compose, start MongoDB manually:

```bash
# Start (or replace an existing standalone container)
docker run -d --name mc-db-test -p 27017:27017 \
  mongodb/mongodb-community-server:9.0-ubi9 mongod --replSet rs0 --bind_ip_all
# Initiate the replica set (once after first start)
docker exec mc-db-test mongosh --quiet \
  --eval "try { rs.status() } catch(e) { rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}) }"
```

**MongoDB 9.0 runs mongod as uid 1000, not 998 (feature 081 US8a)** — a volume first written by the
old `8.0.8-ubi9` image is owned by uid 998, and 9.0 refuses it at start with `Unable to read the storage
engine metadata file ... storage.bson` (`FileNotOpen`). The compose files handle this: both Mongo
services start as root only to re-own `/data/db` once (log line `mongo-data-owner: re-owning /data/db`)
and then drop to `mongod` with `setpriv`. A bare `docker run` like the one above does not — on an old
volume, re-own it first: `docker run --rm -u 0 -v <volume>:/data/db --entrypoint chown
mongodb/mongodb-community-server:9.0-ubi9 -R mongod:mongod /data/db`. Going back to 8.0.8 on a volume 9.0
has run on is **not** supported (binary downgrade is only to the latest 8.0 patch); restore a dump onto a
fresh volume instead — [prod-data-tier-auth.md](prod-data-tier-auth.md) §6.

**MongoDB replica set hostname — always bring the mcm stack up**: The `mc-service-store-mongo-rs-init` service initialises the replica set with `host: 'localhost:27017'`. This hostname works from the host (via Docker port binding) and from mc-service in Docker (which uses `directConnection=true` to bypass rs-member discovery). Never start `mc-service-store-mongo` with a bare `docker run` command — doing so can result in the rs being initialised with `mc-service-store-mongo:27017` (Docker-internal only), causing host-side integration tests to fail with "No such host is known".

**Fixing a bad replica set hostname** (if `cargo test` fails with "No such host is known" or "mc-service-store-mongo:27017" in the error):

```bash
docker exec mc-service-store-mongo mongosh --quiet --eval "rs.reconfig({ _id: 'rs0', members: [{ _id: 0, host: 'localhost:27017' }] }, { force: true })"
```

**mc-service needs Keycloak to authenticate anything** — bring up the `auth` stack before the `mcm` stack's `app` profile. mc-service does **not** wait for Keycloak: `axum-keycloak-auth` runs OIDC discovery (and the JWKS fetch) in a background task at startup, and the service binds and serves immediately. If discovery fails — Keycloak down or unreachable — mc-service still starts and `/health` answers, but **every protected request is rejected with 401**, so the symptom is a working-looking backend that refuses every login, not a crash or a hang (pinned by `unauthenticated_401_is_returned_even_when_keycloak_is_unreachable` in `backend/mc-service/tests/integration/health_test.rs`).

Typical dev loop: `pnpm nx up-auth infrastructure-as-code` → `pnpm start` in `frontend/mcm-app` → test in browser. For mc-service development, also run `pnpm nx up-mcm infrastructure-as-code`.

## A credential-driven skip is a missing file, not an unrunnable box (feature 048)

**Symptom.** An integration suite reports skips — or, under `MCM_REQUIRE_LIVE_STACK=1`, a wall of
errors — whose reason mentions credentials: `missing credential(s): KEYCLOAK_SERVICE_CLIENT_SECRET`,
or the older wording `ROPC / service-account creds not set — needs the live stack`.

**The wrong conclusion, and why it is tempting.** On 2026-08-07 this produced 38 errors and the
conclusion *"this leg cannot be run in this dev container; CI is where it gets proven."* Every
individual signal supported it — the stack was up, the tests were untouched, the message said "needs
the live stack". It was still wrong. The cause was **one absent gitignored file**, and one command
fixed it: the suite went from 13 passed / 38 errors to **51 passed, 0 failed**.

**The mechanism.** `scripts/gen-dev-env.mjs` writes five env files — `frontend/mcm-app/.env.docker`,
`frontend/mcm-app/.env.local`, `frontend/mcm-app/.env.e2e.local`, `mcp-servers/web-api-mcp/.env.local`
and `backend/mc-service/.env.local`. `frontend/mcm-app/.env.local` is
*surgically synced* so a developer's own Metro keys survive — and, before feature 048, `syncEnvFile`
returned early when that file did not exist. So the three realm client secrets landed in `.env.docker`
but never in `.env.local`, which is the file `kc_admin.cfg()` actually reads. The generator then
advised copying `.env.example`, **which does not exist in this repository**, sending the reader after
a missing file rather than at the real cause.

**Detect → resolve.**

| Check | Command | Meaning |
|---|---|---|
| 1. Does the file exist? | `ls -la frontend/mcm-app/.env.local` | Absent ⇒ this is your problem |
| 2. Does it carry the secret? | `cut -d= -f1 frontend/mcm-app/.env.local` | `KEYCLOAK_SERVICE_CLIENT_SECRET` must appear |
| 3. Fix | `node scripts/gen-dev-env.mjs` | Now **creates** the file when absent and reports `CREATED .env.local (was absent)` |
| 4. If step 3 errors | `node scripts/gen-dev-secrets.mjs` then re-run step 3 | `stacks/auth.env` had not been minted yet |
| 5. Confirm | `MCM_REQUIRE_LIVE_STACK=1 pnpm nx test:integration movie-assistant -- -m "not golden"` | Expect **0 failed** |

Never print a secret's value to check it — compare **key names** (`cut -d= -f1`) only.

**The general rule this is an instance of.** Before concluding *"this cannot run in this environment"*,
identify the specific missing input and check whether a generator, a `.env` file, or a documented
command supplies it. "Cannot run here" retires a whole test tier on the strength of one unread error
message, and it is indistinguishable from a genuine environment limit until someone checks. In this
repo the credential skips now name the variable, the file they are read from, and the command that
fixes them — if you meet one that does not, that message is itself the bug (048 FR-024).

**Which absences are still legitimate.** `--profile observability` (LangFuse, otel-lgtm, Unleash,
OPA), `--profile audit` (OpenSearch) and `--profile vault` (Vault, in the `auth` stack) are not brought
up by `app-e2e` either; those skips
are expected and allow-listed. A healthy local run of the agent integration suite is **51 passed,
11 skipped, 0 failed**.

## A projected credential can be STALE, not merely absent (item #395)

**Symptom.** The same credential wording as the section above — a 401 on the ROPC token request, or
`ROPC token request failed (401): {"error":"unauthorized_client"}` — but
`frontend/mcm-app/.env.e2e.local` **exists** and carries a plausible 64-char secret, and
`node scripts/gen-dev-env.mjs` reports success.

**Why the section above does not apply.** Its heuristic — *"a credential-driven skip is almost always
a missing FILE"* — sends you looking for something absent. Here nothing is absent. Measured
2026-09-08: `mcp-servers/movie-mcp`'s integration suite skipped every test (20 **errors** under
`MCM_REQUIRE_LIVE_STACK=1`) while every file was in place. `gen-dev-env.mjs` projects the secrets out
of `stacks/auth.env` and, before item #395, never asked the realm — so a realm re-seeded from a
different `auth.env`, or a client secret regenerated in the admin console, was invisible, and the
run's own success line asserted the opposite:

```
… — realm-secret == BFF-secret == E2E-cred from stacks/auth.env.
```

**Detect.** `gen-dev-env.mjs` now asks the realm for a token with each projected credential —
`client_credentials` for `mcm-bff-service`, ROPC for `mcm-bff-test` — **before it writes anything**,
and reports one of four outcomes. Read the outcome, not the fact that it ran:

| Ending | Meaning | Files | Exit |
|---|---|---|---|
| `VERIFIED against the realm at …` | both grants returned a token; the equality is **checked**, not asserted | written | 0 |
| `NOT verified: … ECONNREFUSED` (or HTTP 404/5xx) | the realm is not up or not seeded — nothing is claimed either way | written | 0 |
| `NOT verified (MCM_SKIP_REALM_VERIFY is set)` | you turned the check off; unset it | written | 0 |
| `REFUSING TO WRITE: the realm … rejects credential(s)` | **this section** — the refused credential is named, and so are the ones that passed | **untouched** | **2** |

**The ordering is the fix, not a detail.** Measured on the operator's box 2026-09-09: `auth.env`'s
`E2E_ROPC_CLIENT_SECRET` was the **stale** side, while a hand-corrected `.env.e2e.local` held the
value the realm actually accepts (`mcm-bff-service` passed in the same run — the drift was one
client, not all of them). A generator that wrote first and checked afterwards would have destroyed
the only working credential on the machine before announcing the problem. Nothing is written unless
every checkable credential authenticates.

**Resolve — measure the drift before choosing the remedy.** `stacks/auth.env` is the source of truth
(it is what seeds the realm), so the fix belongs at the **realm**, never by copying the realm's secret
back into an env file: that repairs the suite in front of you and leaves `realm-secret == BFF-secret`
broken for every other client. But *how much* of the realm to fix depends on how much actually
drifted, and that is easy to over-read.

Measured 2026-09-09 on this repository: **five of six** client secrets matched `auth.env` and only
`mcm-bff-test` had been regenerated. "The realm was seeded from a different `auth.env`" was therefore
the wrong reading, and the wipe below would have destroyed the whole Keycloak database — users,
sessions, any hand-made realm state — to correct one field.

Compare every client first (prints no secret values):

```bash
node --input-type=module -e '
import { readFileSync } from "node:fs";
const env = (p) => Object.fromEntries(readFileSync(p, "utf8").split(/\r?\n/)
  .filter((l) => /^[A-Za-z_]\w*=/.test(l.trim()))
  .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1)]; }));
const auth = env("infrastructure-as-code/docker/stacks/auth.env");
const KC = "http://localhost:8099", REALM = "grumpyrobot";
const MAP = { "movie-collection-manager": "KEYCLOAK_CLIENT_SECRET",
  "mcm-bff-service": "KEYCLOAK_SERVICE_CLIENT_SECRET",
  "agent-subject-token": "AGENT_SUBJECT_TOKEN_CLIENT_SECRET",
  "agent-gateway": "AGENT_GATEWAY_CLIENT_SECRET",
  "mc-service": "MC_SERVICE_CLIENT_SECRET",
  "mcm-bff-test": "E2E_ROPC_CLIENT_SECRET" };
const tok = await (await fetch(`${KC}/realms/master/protocol/openid-connect/token`, { method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin",
    password: auth.KC_BOOTSTRAP_ADMIN_PASSWORD }).toString() })).json();
const H = { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" };
for (const [clientId, key] of Object.entries(MAP)) {
  const [c] = await (await fetch(`${KC}/admin/realms/${REALM}/clients?clientId=${clientId}`, { headers: H })).json();
  const cur = await (await fetch(`${KC}/admin/realms/${REALM}/clients/${c.id}/client-secret`, { headers: H })).json();
  console.log(`  ${cur.value === auth[key] ? "\u2713" : "\u2717"}  ${clientId.padEnd(26)} ${key}`);
}'
```

**A few clients drifted** — converge those clients onto `auth.env` and touch nothing else. For each,
`PUT /admin/realms/grumpyrobot/clients/{id}` with the client representation and `secret` set to
`auth.env`'s value, then re-run the audit (expect all `✓`) and `node scripts/gen-dev-env.mjs` (expect
`VERIFIED against the realm`). Note the ordering: the moment the realm secret changes, a hand-patched
`.env.e2e.local` becomes the stale one, so the generator run belongs immediately after.

**Most or all drifted** — the realm really was seeded from a different `auth.env`. Re-seed (the same
recovery as the stale-password case above):

```bash
docker rm -f keycloak-service keycloak-store-postgres keycloak-mailpit
docker volume rm keycloak-store-postgres-v19-data && docker volume create keycloak-store-postgres-v19-data
node scripts/gen-dev-secrets.mjs && node scripts/gen-dev-env.mjs
pnpm nx up-auth infrastructure-as-code
node scripts/gen-dev-env.mjs   # must now end `VERIFIED against the realm`
```

`MCM_SKIP_REALM_VERIFY=1` projects anyway, knowing the files will carry credentials the realm
refuses. It is the escape hatch for an unusual realm, not a fix — and the run says so in its own
output rather than quietly reverting to the old claim.

**Confirm.** `MCM_REQUIRE_LIVE_STACK=1 pnpm nx test:integration movie-mcp` — expect **0 skipped on
credentials**. A skip here still reads as a pass without that flag; that is what turned this into 20
silent skips for as long as it lasted.

## Service rename — update your local `.env` (feature 020)

Feature 020 unifies every service's `container_name` AND compose **service key** to one convention-conformant id (the Docker-internal DNS name). The committed compose/scripts/`.env*.example` already use the new names, but **gitignored `.env` files are per-environment** — each machine (and prod/Komodo) must apply this mapping by hand once. After editing, recreate the affected containers (`docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml --profile … up -d --force-recreate`; `node scripts/agent-stack.mjs` for the agent stack). The BFF reads `.env.docker` via `env_file` at container **create**, so a recreate is enough — no image rebuild.

| New DNS host (container == key) | Prior name(s) | Where it appears |
|---|---|---|
| `keycloak-service` | `keycloak` | `KEYCLOAK_URL` (frontend `.env.docker`, `agents/movie-assistant/.env.local`) |
| `keycloak-store-postgres` | `keycloak-db` | `KC_DB_URL` (keycloak compose) |
| `mc-service-store-mongo` | `mc-db` / `mc-service-db` | `MC_DB_URL` / any mongosh `--host` |
| `mcm-bff-cache-redis` | `mcm-redis` / `mcm-bff-cache` | `REDIS_URL` (frontend `.env.docker`) |
| `mcm-bff-store-mongo` | `mcm-bff-db` / `mcm-bff-store` | `MONGO_URL` in-container host (frontend `.env.docker`; host/Metro stays `localhost:27018`) |
| `movie-assistant-gateway` | `agent-gateway` (key) | `AGENT_GATEWAY_URL` (frontend `.env.docker`) |
| `movie-assistant-store-postgres` | `agent-db` / `movie-assistant-db` | `AGENT_DB_URL` (gateway) |
| `agent-audit-opensearch` | `opensearch` | `OPENSEARCH_URL` |
| `opa-service` | `opa` | `OPA_URL` |
| `unleash-service` | `unleash` | `UNLEASH_URL` (in-container) |

Host-port mappings are unchanged (`localhost:8099/8082/27017/27018/6379/5433`) — only the **container DNS names** changed, so host-side tools and tests that connect via `localhost:<port>` need no edits. Keycloak client IDs / token audiences (`agent-gateway`, `mcm-bff-service`, …) are **not** DNS and stay as-is. A non-updated `.env` fails with a clear DNS/connection error naming the old host — not a silent outage (no legacy aliases, by design).

> Host-side `docker exec`/`docker ps` now use the new names too: `docker exec mc-service-store-mongo …`, `docker ps --filter name=mcm-bff-cache-redis`, etc.

## Environment Variables

> The config *rules* — `.env` no-inline-comments ([openwiki/gotchas/env-file-inline-comments.md](../../openwiki/gotchas/env-file-inline-comments.md)), `TRUSTED_PROXY` semantics (below), the `@/*` path alias (`frontend/mcm-app/tsconfig.json`) — are stated where linked. These tables are the reference values.

### BFF server-side env vars (BFF only, never exposed to client)

| Variable | Default |
|---|---|
| `KEYCLOAK_URL` | `http://localhost:8099` |
| `KEYCLOAK_REALM` | `grumpyrobot` |
| `KEYCLOAK_CLIENT_ID` | `movie-collection-manager` |
| `KEYCLOAK_CLIENT_SECRET` | — |
| `KEYCLOAK_SERVICE_CLIENT_ID` | service account for Admin API |
| `KEYCLOAK_SERVICE_CLIENT_SECRET` | — |
| `REDIS_URL` | `redis://localhost:6379` |
| `COOKIE_SECRET` | — |
| `SESSION_IDLE_TIMEOUT_MS` | `1800000` (30 min) |
| `SESSION_ABSOLUTE_TIMEOUT_MS` | `86400000` (24 hr) |
| `MAX_CONCURRENT_SESSIONS` | `10` |
| `TRUSTED_PROXY` | `false` |
| `BFF_PUBLIC_ORIGIN` | — (unset in dev; **required** when `TRUSTED_PROXY=true`) |
| `AGENT_CONFIG_ENC_KEY` | — (required; 32-byte base64 — see below) |
| `MONGO_URL` | `mongodb://localhost:27018` (Metro); `mongodb://mcm-bff-store-mongo:27017` (container) |
| `MONGO_DB_NAME` | `bff_db` |

**Per-user agent config (feature 018).** The BFF stores each user's encrypted assistant credentials in the `user_agent_config` collection on its **OWN dedicated MongoDB instance, `mcm-bff-store-mongo`** — deliberately **separate** from mc-service's `mc-service-store-mongo` (the BFF must not reach across a service boundary into a backend service's database — constitution §Decoupling; it mirrors the BFF's already-separate Redis). `mcm-bff-store-mongo` starts by default with the `mcm` stack (`pnpm nx up-mcm infrastructure-as-code`, host port `27018`). Env vars:

- `AGENT_CONFIG_ENC_KEY` — the AES-256-GCM key for at-rest encryption of the per-user provider/TMDB secrets. **Required**; the BFF throws on startup in production if it is missing. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. The **same** value must be set wherever the BFF runs (Metro `.env.local` **and** the dev container `.env.docker`) or encrypt/decrypt across restarts/containers breaks. Never commit it (NFR-Sec-1).
- `MONGO_URL` — the BFF→`mcm-bff-store-mongo` connection: `mongodb://localhost:27018` from Metro/host, `mongodb://mcm-bff-store-mongo:27017` from the dev container. `mcm-bff-store-mongo` is a **plain standalone `mongod`** (the BFF store does single-doc upserts only — no transactions), so there is **no replica set and no `directConnection`** to worry about (unlike `mc-service-store-mongo`). `MONGO_DB_NAME` defaults to `bff_db`. First-time: `docker volume create mcm-bff-store-mongo-data`.

> **No shared model/TMDB credentials (FR-021/SC-002).** Feature 018 removed `MODEL_PROVIDER` / `OLLAMA_BASE_URL` / `ANTHROPIC_API_KEY` / `TMDB_API_KEY` from the **user-facing** assistant runtime — each user brings their own, injected per-run via the `X-Agent-Config` / `X-TMDB-Key` headers (decrypted in memory, never persisted/logged). Those env vars remain only for the keyless golden cassette gate and non-user-facing paths. Do **not** add a shared `TMDB_API_KEY` to `.env.docker`.

`TRUSTED_PROXY` (feature 009, finding #4): set to `true` only when the BFF runs behind a trusted reverse proxy (e.g., Caddy) that sets `X-Forwarded-For`. When `true`, the rate-limit client IP is the **right-most** XFF hop (the peer the proxy observed; left entries are client-spoofable). When `false` (default), client-supplied XFF is **not** trusted and IP-scoped rate limiting is skipped with a warning rather than collapsing all clients into one shared bucket. Non-loopback deployments MUST set `TRUSTED_PROXY=true` behind the proxy for per-IP limiting to be active.

`BFF_PUBLIC_ORIGIN` (item #1296): the origin members reach the app at, such as `https://mcm.example.com`, with no path. Every URL the BFF sends a browser or Keycloak back to (the backup-consent and account-deletion callbacks, the consent completion redirect, the verification-email link) is built on it, because behind a TLS-terminating proxy the request itself says `http://`. With `TRUSTED_PROXY=true`, `server.js` **refuses to start** without a valid value. Unset with no proxy (dev, the E2E containers), the request's own origin is used, which is right there: the same image serves the dev container on :8082 and the TLS proxy on :8443. Production sets it to `https://mcm.${BASE_DOMAIN}` in `bff/compose.prod.yaml`, the origin `prod-realm.json` registers the callbacks on. Do not derive it from the request again: `expo-server` 58.1.2 rebuilds a route's URL from the socket, which undid feature 087's absolute-URL workaround in a patch release.

### mc-service env vars

| Variable | Default | Notes |
| --- | --- | --- |
| `MC_DB_URL` | — | `mongodb://localhost:27017/mc_db` local (replica set required — see the Local Dev Infrastructure startup note above); `mongodb://mc-service-store-mongo:27017/mc_db?replicaSet=rs0&directConnection=true` Docker |
| `KEYCLOAK_URL` | — | `http://localhost:8099` local; `http://keycloak-service:8080` Docker |
| `KEYCLOAK_REALM` | `grumpyrobot` | — |
| `KEYCLOAK_CLIENT_ID` | `movie-collection-manager` | — |
| `MC_SERVICE_PORT` | `3001` | — |
| `RUST_LOG` | `info` | `mc_service=debug,axum=info` for targeted filtering |
| `E2E_ROPC_CLIENT_ID` | `mcm-bff-test` | Feature 046 — the authenticated `http_authz_test::*` cases mint a real ROPC token |
| `E2E_ROPC_CLIENT_SECRET` | — | from `stacks/auth.env` (the value the realm imported) |
| `E2E_TEST_USER` | `e2e-test-user` | the seeded realm's fixed test identity |
| `E2E_TEST_PASSWORD` | — | from `stacks/auth.env` |

Local dev: `backend/mc-service/.env.local` (gitignored). **Written by `node scripts/gen-dev-env.mjs`** —
it is created when absent and the `KEYCLOAK_*` / `E2E_*` lines are re-synced from `stacks/auth.env` on
every run, while `MC_DB_URL`, `MC_SERVICE_PORT` and `RUST_LOG` are seeded once and then left alone, so
tune those freely. Docker values set in `infrastructure-as-code/docker/mc-service/compose.yaml`.

> **Item #227 — this file used to have no generator, and its absence read as a broken Rust tier.**
> Measured 2026-08-22: `pnpm nx affected -t lint,test,typecheck` on a branch whose Rust tree was
> byte-identical to `main` reported `mc-service:test` FAILED, 25 passed / 16 failed, on
> `panicked at tests/integration/common/mod.rs: Missing test configuration … Missing("MC_DB_URL")`.
> Nothing distinguished a missing-file failure from a real one, which trains the reader to ignore that
> tier's result.
>
> The `E2E_*` four are the second half of the same defect and were found by running the tier rather than
> by reading the report. The 16 failures had been recorded as "7 missing file + 9 that genuinely need the
> replica-set MongoDB". **That second half was wrong**: measured 2026-09-15 with Mongo up and the other 32
> cases passing against it, all 9 `http_authz_test::*` failed on
> `E2E_ROPC_CLIENT_ID is not set (or is empty)` — a fourth missing variable in this same file, whose value
> `gen-dev-env.mjs` was already projecting into `.env.e2e.local`. With all ten variables written, that
> binary goes **41 passed / 0 failed**.
>
> `scripts/__tests__/gen-dev-env.guard.test.mjs` now derives the set of `.env.local` files from these
> runbooks and fails if one is neither generated nor a declared exception, so a documented file nothing
> writes is visible here rather than three weeks later in someone's `nx affected`.

**Running the mc-service tests.** `pnpm nx test mc-service` runs **both** tiers — `test:unit`
(`cargo test --lib`, no infrastructure) and `test:integration` (the three integration binaries, which
need the local replica-set MongoDB and Keycloak). It **delegates** to
`scripts/mc-service-integration-guard.mjs` rather than invoking cargo itself, so it cannot disagree
with CI about how the suite is run.

> **The integration tier runs SERIALLY (`--test-threads=1`), and that is deliberate.** The pin arrived
> in the initial commit with no recorded reason and was carried unexamined for months; item #462 showed
> the cost, when a test that failed ~2 runs in 3 under parallelism stayed green in CI because CI never
> ran it that way. Measured 2026-09-16 from a clean MongoDB, the binaries at default parallelism fail
> **2 runs in 29** — always in `movies::large_collection_test`, as either an index-creation failure or
> a `MovieNotFound` read-back miss in `MongoMovieRepository::create`. Serial is 180/180 and stable.
> A leaked-database theory was tested and rejected: dropping 91 stale `mc_test_*` databases changed
> nothing, because the debris is a *consequence* of failed runs (a panicking test never reaches
> `cleanup_db`), not a cause. Do not flip it to parallel for speed — at ~7% per run it would make a
> required gate flaky. Tracked as item #468, which owns the fix and the re-measurement.

> **Stale test databases.** `common::test_db()` now leases a bounded pool of `mc_test_s<slot>`
> databases (`MAX_SLOTS = 64`, cleaned on acquire — `backend/mc-service/tests/integration/common/mod.rs`,
> pinned by `pool_test.rs`), so a panicking test no longer leaks one. Only the fallback taken when every
> slot is held by a live process, and runs predating the pool, leave `mc_test_<uuid>` databases behind
> (one crash before the pool left 31). They are harmless but accumulate. To clear them:
> ```bash
> docker exec mc-service-store-mongo mongosh --quiet --eval '
>   db.adminCommand({listDatabases:1,nameOnly:true}).databases
>     .filter(x=>/^mc_test_[0-9a-f]{32}$/.test(x.name))
>     .forEach(x=>{db.getSiblingDB(x.name).dropDatabase()});'
> ```
> The regex is anchored on purpose — `mc_db` is the real local database and must never match.

**mc-service fails to start if `MC_DB_URL` is unreachable** (it connects and creates its indexes before serving). An unreachable Keycloak does **not** stop it starting — it serves and answers 401 to every protected request instead (see above).

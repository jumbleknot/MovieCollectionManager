# Research: PostgreSQL 19, one database stack at a time

All measurements 2026-12-16 in the dev container unless stated.

## R1 — Does 19 still need feature 119's gosu replacement?

**Decision**: yes. `postgres:19.0-alpine3.25@sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89`
ships `/usr/local/bin/gosu` built with Go 1.24.6. Trivy 0.77.0 (the CI pin) reports CVE-2025-68121, CRITICAL,
fixed. The 19 variant uses 119's Dockerfile body unchanged except for `FROM`. It builds; `postgres --version` is
19.0, `/usr/local/bin/gosu` is absent, `command -v gosu` is `/usr/local/sbin/gosu`, `gosu postgres id -u` is 70,
and `PGDATA` is `/var/lib/postgresql/19/docker`. The repository's scanner and gate report: 19 findings, 0
blocking, "Infra-image gate passed".

**Alternatives**: the unmodified official 19 image was rejected because the gate blocks it.

## R2 — Two images side by side: where the 19 Dockerfile lives

**Decision**: a sibling directory, `infrastructure-as-code/docker/postgres-19/`. `postgres/` is untouched until
US6, which deletes it.

**Rationale**: every PostgreSQL service has `build: ../postgres`. Moving the 18 Dockerfile into `postgres/18/`
would change every stack's compose file in the PR that is meant to move none, and Komodo would redeploy all
four stacks. Under US6, the remaining directory name `postgres-19` matches the major it builds; the next major
will add `postgres-20` in the same way.

**Alternatives**: a single Dockerfile with `ARG PG_MAJOR` was rejected: Renovate cannot pin a digest per major
through a build argument, and a compose file would need `args` on 14 services.

## R3 — Building and scanning two tags in CI

**Decision**: the Nx target `postgres-image` builds both tags (`mcm-postgres:18` from `postgres/`,
`mcm-postgres:19` from `postgres-19/`). The `in-tree-image-scan` job runs the scanner and then the gate once per
tag, because `infra-image-scan.mjs --image` takes ONE ref and rewrites `findings.json` on each run. An
`always()` step removes both tags.

**Alternatives**: a matrix job was rejected because it doubles the pnpm, Trivy and DB setup on the shared host
runner for one extra small image. A combined report would need scanner changes that serve only this feature.

## R4 — Renovate: what happens to the dashboard's "postgres v19" row

**Decision**: a `packageRule` scoped by `matchFileNames` to `infrastructure-as-code/docker/postgres/Dockerfile`
with `allowedVersions: "<19"`. The 18 image then takes only 18.x patches and digest refreshes until US6 deletes
it. The pending row goes away without being ticked (FR-011). The 19 Dockerfile rides the normal patch and digest
stream. Its next major (20) is still approval-gated by the stateful-datastore rule, which is unchanged.

**Rationale**: ticking the row would move the 18 Dockerfile to 19 under its 18 name, which is the defect the
proposal describes. The guard asserts the hold is scoped to that one file, so it cannot leak onto the 19 file or
the compose-file refs (the existing "does not leak" controls still name `postgres`).

## R5 — Guarding that the name matches the major (FR-002)

**Decision**: `postgres-image.guard.test.mjs` is updated at the cause. Its "FROM is on the 18 line" premise
becomes a table, `{ 'mcm-postgres:18': 'infrastructure-as-code/docker/postgres', 'mcm-postgres:19':
'infrastructure-as-code/docker/postgres-19' }`. For every entry: the Dockerfile's single FROM is
`postgres:<M>.x-alpine…@sha256`, and M equals the tag. The 119 hardening checks run on every Dockerfile. Every
compose service with `image: mcm-postgres:<M>` builds from that tag's directory. The Nx target builds exactly
the tags in the table. A change to the name alone or to `FROM` alone fails.

## R6 — Volume names, and failing closed when a volume is missing (FR-004, FR-005)

**Decision**: the new production volumes are named after the existing ones, with the major in place of
`-data` or `-v18-data`:

| Stack | 18 volume (rollback) | 19 volume |
| --- | --- | --- |
| dev-usage | `dev-usage-postgres-data` | `dev-usage-postgres-v19-data` |
| agents | `movie-assistant-store-postgres-data` | `movie-assistant-store-postgres-v19-data` |
| observability | `observability-unleash-postgres-v18-data` | `observability-unleash-postgres-v19-data` |
| observability | `observability-langfuse-postgres-v18-data` | `observability-langfuse-postgres-v19-data` |
| auth | `keycloak-store-postgres-data` | `keycloak-store-postgres-v19-data` |

All of them are `external: true`. Measured in feature 081 US8b: a missing external volume fails the deploy up
front, and the old containers keep running. The local compose files use the same names. app-ci creates and
removes `keycloak-store-postgres-data` and `movie-assistant-store-postgres-data` by name (three jobs), so US3 and
US5 rename them there.

## R7 — Client compatibility (FR-009)

**Decision**: each stack story proves its own clients against 19 on its local stack before the PR is marked
ready: dev-usage (PostgREST v16.7, the schema-init and jwks-init jobs, which use `psql` from the image), agents
(the gateway's LangGraph Postgres checkpointer), observability (Unleash 8.4.0, Langfuse 4.95.0 and its Prisma
migrations), and auth (Keycloak 26.8.2: Liquibase on start, then sign-in). A failure stops that story only and
is recorded on proposal #1269.

## R8 — The method, rehearsed on synthetic data

**Decision**: `infrastructure-as-code/docker/postgres-19/rehearse-major-move.sh`, run through the Nx target
`postgres-major-rehearsal`. Result 2026-12-16: `18=1000:f138b8f3…  19=1000:f138b8f3…  rollback=1000:f138b8f3…
19-refused-18-volume=yes  19-version=190000  19-datadir=/var/lib/postgresql/19/docker`.

The restore runs as the stack's own `POSTGRES_USER` into a volume the entrypoint initialised with the same user
and database, so the only expected restore errors are `role … already exists` and `database … already exists`.
That is the 081 US8b shape; the script fails on any other error.

## R9 — Starting on 19.0

**Decision**: start now, as the operator directed (2026-12-16). Only US1 merges without operator action. Each
stack PR waits for its pre-seed, so the operator can still hold any production move for 19.1 at no cost: the
PR stays green and unmerged.

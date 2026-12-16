# Data model: PostgreSQL 19, one database stack at a time

No application schema changes. The entities are operational.

## Database image

| Tag | Build directory | Base | Users |
| --- | --- | --- | --- |
| `mcm-postgres:18` | `infrastructure-as-code/docker/postgres` | `postgres:18.x-alpine…@sha256` | every service until its stack moves; deleted in US6 |
| `mcm-postgres:19` | `infrastructure-as-code/docker/postgres-19` | `postgres:19.x-alpine…@sha256` | none in US1; each stack from its story on |

Rule: the tag's major equals the base's major (guarded). Both images have no `/usr/local/bin/gosu`, and su-exec at
`/usr/local/sbin/gosu`.

## Data volume

States per database: **18-live** → (operator pre-seed) **19-seeded, 18-live** → (merge = deploy) **19-live,
18-rollback** → (operator, after the soak; out of scope) **19-live, 18-deleted**.

Reverting the stack PR from 19-live returns to 18-live on the untouched 18 volume. Writes made on 19 are lost
unless they are dumped first (runbook).

The names are in research R6.

## Stack

| Stack (Komodo) | Databases | Story | Clients to prove on 19 |
| --- | --- | --- | --- |
| prod-dev-usage | dev-usage-postgres (+ schema-init, jwks-init) | US2 | PostgREST, psql jobs |
| prod-agents | movie-assistant-store-postgres | US3 | gateway checkpointer |
| prod-observability | unleash-postgres, langfuse-postgres | US4 | Unleash, Langfuse |
| prod-auth | keycloak-store-postgres | US5 | Keycloak |

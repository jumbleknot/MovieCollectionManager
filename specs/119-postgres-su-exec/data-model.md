# Data Model: Postgres without the vulnerable privilege-drop helper

This feature stores no new data. Its entities are configuration, and the one data concern is that
existing volumes are read unchanged.

## PostgreSQL image variant

| Field | Value | Rule |
| --- | --- | --- |
| Local name | `mcm-postgres:18` | Never pushed, never pulled (`pull_policy: build`). Excluded from the pull sweep by name. |
| Definition | `infrastructure-as-code/docker/postgres/Dockerfile` | The one definition every service builds. |
| Base | `postgres:<18.x>-alpine<y>@sha256:<64 hex>` | Tag on the 18 line and digest-pinned (guarded). |
| Helper | `/usr/local/sbin/gosu -> /sbin/su-exec` | `/usr/local/bin/gosu` absent (guarded, and asserted in the build). |
| Inherited | major 18, `PGDATA=/var/lib/postgresql/18/docker`, uid/gid 70, entrypoint, `CMD` | Unchanged from the base, so volumes need no migration. |

## PostgreSQL service (compose)

| Field | Value |
| --- | --- |
| `build` | `../postgres` (relative to the compose file's own directory) |
| `image` | `mcm-postgres:18` |
| `pull_policy` | `build` |
| Volume mount | unchanged (`/var/lib/postgresql` for the 18 layout) |

Instances: keycloak (`compose.yaml`, `compose.prod.yaml`), agent-db (`compose.yaml`), agents
(`compose.prod.yaml`), dev-usage (`compose.yaml`, `compose.prod.yaml`, three services each), observability
(`compose.yaml`, `compose.prod.yaml`, Langfuse and Unleash each): 14.

## Infra-image allowlist entries retired

| Image key | Advisory |
| --- | --- |
| `^postgres:18\.7-alpine3\.23@sha256:339a86bf4169` | CVE-2025-68121 |
| `^postgres:18-alpine@sha256:0115267ab5a5` | CVE-2025-68121 |

## State transitions (per production database)

`official image, volume V` → (merge, Komodo redeploy) → `variant, volume V, healthy`.
On failure: revert → `official image, volume V` (V was never migrated).

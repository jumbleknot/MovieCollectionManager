# Contract: the PostgreSQL image variant

Checked by `scripts/__tests__/postgres-image.guard.test.mjs` (static, every CI run) and by the build's
own assertions (every build, everywhere).

## The Dockerfile (`infrastructure-as-code/docker/postgres/Dockerfile`)

1. Exactly one `FROM`, of the form `postgres:18<.minor>-alpine<x.y>@sha256:<64 hex>`.
2. `/usr/local/bin/gosu` is deleted, and nothing is created at that path (research R3).
3. `/usr/local/sbin/gosu` is a symlink to `/sbin/su-exec`.
4. `su-exec` is installed with `--repositories-file` naming `dl-cdn.alpinelinux.org` for the base's own
   release, and `/etc/apk/repositories` is not modified.
5. The build fails unless `command -v gosu` prints `/usr/local/sbin/gosu` and `gosu postgres id -u`
   prints `70`.
6. No `USER`, `ENTRYPOINT`, `CMD`, `ENV PGDATA` or `VOLUME` override: the base's are inherited.

## Compose

7. No service under `infrastructure-as-code/` references `image: postgres:` (SC-002).
8. Every service whose image is `mcm-postgres:18` has `build: ../postgres` (resolving to the Dockerfile's
   directory from that compose file) and `pull_policy: build`.
9. `langfuse-postgres` and `unleash-postgres` have identical `image` and `build` in each observability
   file (the shared-pin guard, updated at the cause).

## Behaviour (rehearsal, quickstart.md)

10. A volume created by the previous official image starts on the variant without re-initialising, and
    the data reads back unchanged.
11. A fresh volume initialises, and the server runs as uid 70.

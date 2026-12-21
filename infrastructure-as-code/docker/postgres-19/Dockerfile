# mcm-postgres:19 — the official alpine PostgreSQL 19 image with gosu removed (feature 120, proposal #1269;
# the same body as infrastructure-as-code/docker/postgres, feature 119, which builds mcm-postgres:18).
#
# Why this image exists: the official entrypoint drops root to the postgres user with gosu, a Go binary.
# postgres:19.0-alpine3.25 still ships gosu built with a Go stdlib carrying CVE-2025-68121 (Critical,
# fixable; measured 2026-12-16 with Trivy 0.77.0), so we remove the binary and give the unchanged
# entrypoint Alpine's su-exec, which takes the same `gosu <user> <cmd...>` form. Everything else
# (entrypoint, CMD, PGDATA, the postgres uid 70, the data layout) is the base image's.
#
# A 19 server does NOT start on a data directory written by 18: each database moves by dump and restore
# into a new volume, one stack at a time (specs/120-postgres-19-upgrade). The tag states the base's major,
# and scripts/__tests__/postgres-image.guard.test.mjs fails if they disagree.
#
# Why the replacement is NOT at /usr/local/bin/gosu: Trivy keeps reporting a deleted Go binary's
# findings when anything is re-created at the same path in a later layer (a symlink, a hardlink or a
# wrapper script all kept the CVE). The entrypoint calls `gosu` through PATH, and /usr/local/sbin comes
# before /usr/local/bin there, so the link lives at /usr/local/sbin/gosu instead.
#
# su-exec is fetched from dl-cdn with --repositories-file, leaving the image's /etc/apk/repositories
# untouched. The base is digest-pinned; Renovate's dockerfile manager keeps it current.
# renovate-matured: 20261208012114
FROM postgres:19.0-alpine3.25@sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89
RUN set -eux; \
    printf 'https://dl-cdn.alpinelinux.org/alpine/v%s/main\n' "$(cut -d. -f1,2 /etc/alpine-release)" > /tmp/repositories; \
    apk add --no-cache --repositories-file /tmp/repositories su-exec; \
    rm /tmp/repositories /usr/local/bin/gosu; \
    mkdir -p /usr/local/sbin; \
    ln -s /sbin/su-exec /usr/local/sbin/gosu; \
    [ "$(command -v gosu)" = /usr/local/sbin/gosu ]; \
    [ "$(gosu postgres id -u)" = 70 ]

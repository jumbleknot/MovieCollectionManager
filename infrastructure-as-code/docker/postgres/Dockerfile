# mcm-postgres:18 — the official alpine PostgreSQL image with gosu removed (feature 119, item #1262).
#
# Why this image exists: the official entrypoint drops root to the postgres user with gosu, a Go binary.
# Every published postgres image (alpine and Debian, measured 2026-12-13) ships gosu built with a Go
# stdlib carrying CVE-2025-68121 (Critical, fixable). No upstream tag fixes it, so we remove the binary
# and give the unchanged entrypoint Alpine's su-exec, which takes the same `gosu <user> <cmd...>` form.
# Everything else (entrypoint, CMD, PGDATA, the postgres uid 70, the data layout) is the base image's,
# so an existing data volume starts with no migration.
#
# Why the replacement is NOT at /usr/local/bin/gosu: Trivy keeps reporting a deleted Go binary's
# findings when anything is re-created at the same path in a later layer (a symlink, a hardlink or a
# wrapper script all kept the CVE). The entrypoint calls `gosu` through PATH, and /usr/local/sbin comes
# before /usr/local/bin there, so the link lives at /usr/local/sbin/gosu instead.
#
# su-exec is fetched from dl-cdn with --repositories-file, leaving the image's /etc/apk/repositories
# untouched. The base is digest-pinned; Renovate's dockerfile manager keeps it current.
FROM postgres:18.7-alpine3.25@sha256:160c9d77c84f677c94b26bd4756374f9e5a482a2d225b727776e4d8ad864bf58
RUN set -eux; \
    printf 'https://dl-cdn.alpinelinux.org/alpine/v%s/main\n' "$(cut -d. -f1,2 /etc/alpine-release)" > /tmp/repositories; \
    apk add --no-cache --repositories-file /tmp/repositories su-exec; \
    rm /tmp/repositories /usr/local/bin/gosu; \
    mkdir -p /usr/local/sbin; \
    ln -s /sbin/su-exec /usr/local/sbin/gosu; \
    [ "$(command -v gosu)" = /usr/local/sbin/gosu ]; \
    [ "$(gosu postgres id -u)" = 70 ]

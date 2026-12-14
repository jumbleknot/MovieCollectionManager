# Research: Postgres without the vulnerable privilege-drop helper

All measurements on 2026-12-13, in the dev container, with Trivy 0.77.0 (the CI pin in
`scripts/ci-install-trivy.sh`) using the ghcr DB mirrors (`docs/runbooks/infra-image-scanning.md`).

## R1. No upstream image fixes the helper

**Decision**: Build our own variant (operator decision, item #1262).

**Evidence**:

| Image | gosu stdlib | Critical (fixable) | High (fixable) | Medium | Low |
| --- | --- | --- | --- | --- | --- |
| `postgres:18.7-alpine3.25@sha256:160c9d77…` (= `18-alpine`, 2026-12-10) | v1.24.6 | 1 | 25 | 31 | 3 |
| `postgres:18.7-trixie` | v1.24.6 | 1 | 37 | 69 (+107 unfixed) | 28 (+148 unfixed) |

Every finding in the alpine image is in `usr/local/bin/gosu`. gosu 1.20 (2026-10-25) is the newest
release and is built with Go 1.24.6.

**Alternatives rejected**: wait for upstream (no signal it is coming; the entries have no expiry);
switch to a gosu-free distribution (different entrypoint, environment and data layout, and a migration
of five production stores); Debian variant (same gosu, many more findings).

## R2. The replacement: Alpine's su-exec, installed from the mirror the dev container allows

**Decision**: `apk add su-exec` from `https://dl-cdn.alpinelinux.org/alpine/v<release>/main`, passed with
`--repositories-file` for that one command, so the image's own `/etc/apk/repositories` stays untouched.

**Evidence**: the base image's repositories point at `cdn.alpinelinux.org`, which the dev container's
egress policy does not allow (DNS failure, which looked like "no such package"). `dl-cdn.alpinelinux.org`
is allowlisted (`.devcontainer/egress-allowlist.json`). su-exec is 0.3-r0 in the 3.23 and 3.24 lines, a
14 KB C binary, and `su-exec postgres id -u` prints 70.

The entrypoint calls the helper exactly once, `exec gosu postgres "$BASH_SOURCE" "$@"`
(`/usr/local/bin/docker-entrypoint.sh:343`), a form su-exec accepts.

**Alternatives rejected**: busybox `setpriv` (already in the image, but it supports only capability
options, not `--reuid/--regid`); editing `docker-entrypoint.sh` to call su-exec (patches upstream logic
that the next base bump could move); rewriting `/etc/apk/repositories` (changes the image for a dev-only
network restriction).

## R3. Where the replacement goes: NOT at the old path

**Decision**: delete `/usr/local/bin/gosu` and put a symlink to `/sbin/su-exec` at
`/usr/local/sbin/gosu`, which comes earlier on `PATH`
(`/usr/local/sbin:/usr/local/bin:…`). `/usr/local/sbin` does not exist in the base and must be created.

**Evidence**: Trivy's verdict per layout (same base, same Trivy):

| Layout of the replacement | Trivy result |
| --- | --- |
| symlink at `/usr/local/bin/gosu` | 1 Critical, 25 High, all on `usr/local/bin/gosu` |
| hardlink at `/usr/local/bin/gosu` | same |
| shell wrapper (regular file) at `/usr/local/bin/gosu` | same |
| nothing (gosu deleted only) | **0 findings** |
| symlink at `/usr/local/sbin/gosu`, old path deleted | **0 findings** |

Trivy drops a lower layer's result for a path only when a later layer *deletes* that path (a whiteout).
Re-creating anything at the same path in the same layer writes a new entry instead of a whiteout, and
since the new entry is not a Go binary, nothing replaces the old analysis. The binary really is gone in
every layout. This choice is about making the gate see it, and the guard test asserts the layout.

## R4. Existing data volumes start unchanged

**Decision**: no migration. The variant inherits the base's major (18), `PGDATA`
(`/var/lib/postgresql/18/docker`), user (uid 70) and initialisation logic.

**Evidence** (rehearsal, repeatable via quickstart.md): a volume initialised by each production base,
1000 rows written, container removed, the same volume started on the variant:

| Volume created by | Rows and checksum before | After, on the variant | Re-initialised? |
| --- | --- | --- | --- |
| `postgres:18.7-alpine3.23@sha256:339a86bf…` (keycloak, agents, dev-usage) | `1000:e24622c2…` | `1000:e24622c2…` | no ("Skipping initialization") |
| `postgres:18-alpine@sha256:0115267a…` (Langfuse, Unleash) | `1000:e24622c2…` | `1000:e24622c2…` | no |

A fresh volume initialises, and the server process runs as `postgres` (PID 1). Starting with
`--user 70:70` also works (the helper is not called on that path).

## R5. Delivery: compose builds the variant where it runs

**Decision**: each PostgreSQL service gets `build: ../postgres`, `image: mcm-postgres:18` and
`pull_policy: build`. No registry, no credential, no digest-promotion step.

**Evidence** (Docker Compose 5.8.1): `docker compose pull` prints `Skipped` for the service, exit 0.
`up` builds once for two services sharing the tag. A second `up` rebuilds from cache and does not
recreate running containers. This matters because Komodo runs `pull` and then `up` on every deploy
(`infrastructure-as-code/komodo/stacks.toml`), and clones the whole repository, so `../postgres`
resolves.

**Alternatives rejected**: build in CI and push to the forge registry, pinned by digest. It would need
a registry login in every CI job that starts Keycloak (three app-ci jobs on the shared host runner), in
the dev container and in Komodo, plus a publish-before-pin bootstrap (two PRs), and `REGISTRY_HOST`
interpolation that the infra scan must then resolve. Compose build has none of that, and the base stays
pinned by digest in the Dockerfile.

**Residual difference, stated**: the su-exec version is whatever the release line's index serves at
build time, so a host that builds later may get a newer su-exec revision than CI scanned. su-exec has
had no CVE in its history, and the weekly sweep rebuilds and rescans. Pinning `su-exec=0.3-r0` was
rejected: Alpine drops superseded revisions from the index, which would break every build at once.

## R6. Scanning: build the variant on the host runner, judge it with the same pipeline

**Decision**: a new job in `infra-image-scan.yml` on the `kvm` host runner (the only one with Docker)
builds the variant through an Nx target and runs `node scripts/infra-image-scan.mjs --image mcm-postgres:18`
and the gate. The required `infra-image-scan` job depends on it and fails when it failed. The sweep
excludes `mcm-postgres` by name (it is not pullable), the same way it excludes cd-deploy's images.

**Why not in the existing job**: it runs on `ubuntu-latest`, a container with no Docker daemon.

**Why an Nx target**: the constitution (Monorepo Build Tool) requires builds under
`infrastructure-as-code/` to go through Nx; only the scanner script is sanctioned to run directly.

**Host-runner hygiene** (`host-runner-shared-state.guard.test.mjs`): job-private `DOCKER_CONFIG`, Trivy
binary and cache under `runner.temp`, job-private pnpm, all removed at the end.

## R7. Dependency updates

**Decision**: no Renovate change. The `dockerfile` manager is not disabled (no `enabledManagers`), its
default file pattern matches `infrastructure-as-code/docker/postgres/Dockerfile`, the depName stays
`postgres`, and the stateful-datastore major-approval rule matches by depName, so it applies unchanged.
`docker:pinDigests` keeps the `FROM` digest current.

## R8. The constitution's image name

The constitution names `postgres:18.3-alpine3.23` as the relational store's image. That has been stale
since 18.7. The variant is still PostgreSQL, so this is not a conflict and the constitution is not
edited (an edit needs operator approval). The architecture document's table is updated.

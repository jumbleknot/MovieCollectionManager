# Implementation Plan: Postgres without the vulnerable privilege-drop helper

**Branch**: `119-postgres-su-exec` | **Date**: 2026-12-13 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/119-postgres-su-exec/spec.md`

## Summary

Every PostgreSQL service moves to `mcm-postgres:18`, a variant built from a committed Dockerfile on the
digest-pinned official `postgres:18.7-alpine3.25` image. The variant deletes `/usr/local/bin/gosu`
(CVE-2025-68121 and 25 fixable Highs, all in that binary) and puts Alpine's `su-exec` at
`/usr/local/sbin/gosu`, earlier on `PATH`, so the official entrypoint runs unchanged. Compose builds the
variant wherever it runs (dev, CI, Komodo in prod), so no registry or credential is involved. A new job
on the host runner builds and scans it through the existing infra-image pipeline, and the required
`infra-image-scan` check depends on it. The two allowlist entries are deleted. Research measured every
load-bearing claim: [research.md](research.md).

## Technical Context

**Language/Version**: Dockerfile (BuildKit), Docker Compose 5.x YAML, Node 26 (scanner and guard
scripts), Forgejo Actions YAML.

**Primary Dependencies**: `postgres:18.7-alpine3.25@sha256:160c9d77…` (base), Alpine `su-exec` 0.3,
Trivy 0.77.0 (CI pin), the `yaml` package (guards).

**Storage**: five production PostgreSQL 18 data volumes, reused as they are (same major, same `PGDATA`).

**Testing**: `node --test scripts/__tests__/*.test.mjs` (unit tests and guards), the image's own build-time
assertions, the data-volume rehearsal (quickstart.md), and the existing CI tiers that start PostgreSQL
(app-ci Keycloak jobs, `dev-usage-integration`).

**Target Platform**: Linux containers on the dev container's daemon, the `kvm` host runner's rootless
daemon, and the production host (Komodo).

**Project Type**: infrastructure (container image and its scan gate).

**Performance Goals**: the variant build is one small layer (seconds, cached after the first build).
The new scan job must not add a long serial step to the shared host runner (target: under 5 minutes).

**Constraints**: no new credential or registry access anywhere (FR-004); the dev container reaches only
`dl-cdn.alpinelinux.org`; host-runner jobs keep tools out of `$HOME`; the required check names do not
change.

**Scale/Scope**: 14 PostgreSQL service references across 9 compose files; 5 production stores.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status |
| --- | --- |
| Spec-Driven Development (spec, plan, tasks before code) | PASS. This folder. |
| Monorepo Build Tool: builds through Nx | PASS. The CI build runs `pnpm nx postgres-image infrastructure-as-code`. Compose's own build runs inside the existing `up-*` targets and in Komodo's deploy, as every compose stack does today. The scanner and gate are `scripts/` tooling, which may run directly (sanctioned exception). |
| Relational Database: PostgreSQL | PASS. Still PostgreSQL 18. The constitution's image name (`postgres:18.3-alpine3.23`) has been stale since 18.7 and is not edited (R8). |
| Security: scanned images, no unexplained suppressions | PASS. This removes two permanent suppressions and adds a scan for the image we build. |
| A guard that fails because its premise changed is updated at the cause | PASS. The observability shared-pin guard is updated to assert the same properties on the build (FR-009). |
| Testing tiers: run the tiers the diff touches | PASS. See quickstart.md and tasks.md. |

Re-checked after Phase 1: no change.

## Project Structure

### Documentation (this feature)

```text
specs/119-postgres-su-exec/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── postgres-image.md      # what the variant must be, and how a guard checks it
│   └── in-tree-image-scan.md  # how CI builds and judges an image we build in the tree
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
infrastructure-as-code/
├── docker/postgres/Dockerfile                 # NEW: the variant
├── docker/{keycloak,agent-db,agents,dev-usage,observability}/compose*.yaml
│                                              # image: postgres:… → build: ../postgres + image: mcm-postgres:18 + pull_policy: build
└── project.json                               # NEW target: postgres-image

scripts/
├── infra-image-scan.mjs                       # IN_TREE_IMAGE_NAMES: excluded from the pull sweep
└── __tests__/
    ├── postgres-image.guard.test.mjs          # NEW: Dockerfile layout + every service on the variant
    ├── langfuse-postgres-shared-pin.guard.test.mjs   # updated at the cause
    └── infra-image-scan.test.mjs              # exclusion unit tests

.forgejo/workflows/infra-image-scan.yml        # NEW job in-tree-image-scan (kvm); required job depends on it
security/infra-images/allowlist.yaml           # two CVE-2025-68121 entries deleted, tombstone
docs/MCM-Architecture.md, docs/runbooks/infra-image-scanning.md (+ their openwiki summaries)
```

**Structure Decision**: one new directory, `infrastructure-as-code/docker/postgres/`, beside the stacks
that use it. Everything else edits files that already exist.

## Design

### The image (contracts/postgres-image.md)

One `RUN`: install `su-exec` from the dl-cdn main repository of the base's own release, delete
`/usr/local/bin/gosu`, create `/usr/local/sbin/gosu -> /sbin/su-exec`, then assert in the build that
`command -v gosu` resolves to the new path and `gosu postgres id -u` prints 70. A missing package, a
moved entrypoint helper or a `PATH` change fails the build, never ships a broken image.

### Compose (all 14 references)

```yaml
    build: ../postgres
    image: mcm-postgres:18
    pull_policy: build
```

The two dev-usage one-shot jobs (`schema-init`, `jwks-init`) use the same three lines: they need the
client tools, and one image keeps one scan.

### The scan (contracts/in-tree-image-scan.md)

- `scripts/infra-image-scan.mjs`: `IN_TREE_IMAGE_NAMES = ['mcm-postgres']`, skipped by `enumerateImages`
  exactly like `BUILT_IMAGE_NAMES`, with the scanner owning it named in the comment.
- `infra-image-scan.yml`: job `in-tree-image-scan` on `kvm`, same `RUN_SCAN` condition as the sweep.
  Steps: checkout, private Docker config, Docker CLI check, Node, job-private pnpm, install, job-private
  Trivy, `pnpm nx postgres-image infrastructure-as-code`, `node scripts/infra-image-scan.mjs --image mcm-postgres:18`,
  the gate, report upload, digest, cleanup.
- The required `infra-image-scan` job gets `needs: [changes, in-tree-image-scan]`, `if: always()` and a
  first step that fails unless the in-tree job succeeded or was skipped for no infra change.

### Rollout and rollback

A merge redeploys prod (app-ci → cd-deploy → Komodo sync). Each stack's PostgreSQL container is
recreated on the variant over its existing volume (R4). If a database fails to start, reverting the
merge redeploys the official image over the same, untouched volume: nothing is migrated, so rollback
is a revert.

## Complexity Tracking

| Choice | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| A second scan job on the host runner | Building needs a Docker daemon; the sweep's runner has none | Scanning the official base would judge the image we do not run (FR-006) |
| Replacement at `/usr/local/sbin/gosu`, not the old path | Trivy keeps the old binary's result unless the path is deleted (R3) | Same-path symlink, hardlink or wrapper all still fail the gate |

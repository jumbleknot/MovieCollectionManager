# Implementation Plan: PostgreSQL 19, one database stack at a time

**Branch**: `120-postgres-19-upgrade` | **Date**: 2026-12-16 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/120-postgres-19-upgrade/spec.md`

## Summary

A second in-tree image, `mcm-postgres:19`, is built from a new `infrastructure-as-code/docker/postgres-19/`
directory. It uses feature 119's Dockerfile body on the digest-pinned `postgres:19.0-alpine3.25`: upstream 19.0
still ships gosu with CVE-2025-68121 (measured), so the su-exec replacement stays. It sits beside
`mcm-postgres:18` and no service uses it yet. That first PR (US1) is safe to merge with no operator action.
It also adds a guard that ties each image's tag to its base major, a Renovate hold that keeps the 18
Dockerfile below 19, a build, scan and gate in CI for both images, and a synthetic 18 → 19 rehearsal
(dump, restore into a new volume, rollback), which passed locally on 2026-12-16.

Each later PR moves one production stack: dev-usage (US2), agents (US3), observability (US4), Keycloak
(US5). Each points that stack's services at `mcm-postgres:19` and at a NEW external `…-v19-data` volume.
The 18 volume stays as the rollback. Each PR updates the stack's local compose, CI volume names and runbook,
is rehearsed locally on representative data, and is merged only after the operator has pre-seeded the
volume. US6 deletes `postgres/` and every `mcm-postgres:18` reference. Research: [research.md](research.md).

## Technical Context

**Language/Version**: Dockerfile (BuildKit), Docker Compose YAML, Bash (rehearsal), Node 26 (guards and the
scanner), Forgejo Actions YAML, Renovate JSON.

**Primary Dependencies**: `postgres:19.0-alpine3.25@sha256:5ff02674…` (new base),
`postgres:18.7-alpine3.25@sha256:160c9d77…` (current), Alpine `su-exec`, Trivy 0.77.0 (CI pin).

**Storage**: five production PostgreSQL 18 volumes. Each gets a new 19 volume, and the 18 volume becomes its
rollback (data-model.md).

**Testing**: `node --test scripts/__tests__/*.test.mjs` (guards), the image's build-time assertions, the
in-tree scan and gate, `pnpm nx postgres-major-rehearsal infrastructure-as-code`, and for each stack a
local rehearsal on its real schema plus the CI tiers that start it: app-e2e (Keycloak and agents) and
dev-usage-integration.

**Target Platform**: Linux containers: the dev container's daemon, the `kvm` host runner's rootless daemon,
and the production host (Komodo).

**Project Type**: infrastructure (container images, compose stacks, CI gates, operator runbooks).

**Performance Goals**: each stack's production outage is under 15 minutes (SC-002), and each rollback is
under 5 minutes (SC-003). The in-tree scan job grows by one small build and one scan.

**Constraints**: a merge is a deploy, so a stack PR must fail its deploy, not start an empty database, when
its volume is missing (external volumes). Only one stack moves at a time. No new credential or registry.

**Scale/Scope**: 2 images, 5 databases in 4 production stacks, 8 compose files, 1 CI workflow job, 3 to 4
guards, and 3 runbooks.

## Constitution Check

| Principle | Status |
| --- | --- |
| AI assistant constraints: SDD, worktree, no `ANTHROPIC_API_KEY` | Pass: spec → plan → tasks before code, in a worktree |
| Security: infrastructure hardening, scanned images, no un-allowlisted fixable Critical | Pass: the 19 variant keeps the gosu removal, and the gate passes with no allowlist change |
| TDD: RED before GREEN | Pass: each guard change is written and run RED first (tasks.md) |
| Docker-native operations: compose for every stack, health checks kept | Pass: only `image`, `build` and volume names change |
| Nx as the task runner for product operations | Pass: build and rehearsal are Nx targets; guards run with `node --test` (sanctioned exception) |
| Guards updated at the cause, never deleted | Pass: the 119 guard's "18 line only" premise becomes a name ↔ major rule |
| Secrets: none typed or logged | Pass: the runbooks take passwords from the running container (the 081 lesson) |

No violations. Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/120-postgres-19-upgrade/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── postgres-images.md     # name ↔ major, build, scan, Renovate
│   └── stack-move.md          # the per-stack PR and operator procedure
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
infrastructure-as-code/
├── docker/postgres/                  # mcm-postgres:18 (unchanged until US6, then deleted)
├── docker/postgres-19/
│   ├── Dockerfile                    # US1: mcm-postgres:19
│   └── rehearse-major-move.sh        # US1: synthetic 18 → 19 dump/restore/rollback
├── docker/{dev-usage,agents,agent-db,observability,keycloak}/compose*.yaml   # US2-US5
└── project.json                      # postgres-image (both tags), postgres-major-rehearsal
.forgejo/workflows/infra-image-scan.yml   # US1: build, scan, gate and remove both images
.forgejo/workflows/app-ci.yml             # US3, US5: CI volume names
renovate.json                             # US1: hold the 18 Dockerfile below 19
scripts/__tests__/
├── postgres-image.guard.test.mjs         # US1: name ↔ major for every in-tree image (updated at the cause)
├── in-tree-image-scan.guard.test.mjs     # US1: every in-tree tag built, scanned, gated, removed
└── renovate-workflow.guard.test.mjs      # US1: the 18 hold, scoped to its Dockerfile
docs/runbooks/{infra-image-scanning,prod-control-tower,dev-usage,local-dev}.md (+ the openwiki pages citing them)
```

**Structure Decision**: a sibling directory for 19, so no existing compose `build:` context changes in US1.
Renaming `postgres/` to `postgres/18/` would touch every stack's compose file, and so redeploy every stack,
for no gain (research R2).

## Complexity Tracking

None.

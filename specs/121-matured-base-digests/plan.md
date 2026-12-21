# Implementation Plan: Matured base-image digests

**Branch**: `121-matured-base-digests` | **Date**: 2026-12-21 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/121-matured-base-digests/spec.md` (backlog item #1313)

## Summary

Renovate only knows a tag's current digest, so a tag rebuilt faster than the 3-day cooling-off never gets its pin
refreshed. A **recorder** step in `renovate.yml` appends each pinned tag's digests, with their push or first-seen time,
to per-tag JSON files on a bot-only data branch `renovate-digest-record`. A **custom datasource** serves those files to
Renovate as release lists, where each release's version is a time **stamp** and carries the digest. Renovate's own
`minimumReleaseAge` + `internalChecksFilter: strict` then picks the newest digest that has passed 3 days, and
`autoReplaceStringTemplate` writes digest and stamp (kept on a `# renovate-matured:` line above the pin). The spike on
Renovate 45.39.0 proved the selection on the real lookup engine for all four Story 1 scenarios (research R1).

## Technical Context

**Language/Version**: Node.js 26 (ES modules, built-ins only for the recorder — Renovate's job has no `node_modules`)

**Primary Dependencies**: Renovate 45.39.0 (`.forgejo/renovate-version`), Forgejo 15 API (contents, commits, raw)

**Storage**: JSON files on the data branch `renovate-digest-record` (research R3); exclusions in
`.forgejo/matured-digest-exclusions.json`

**Testing**: `node --test` unit and guard tests under `scripts/__tests__/`; a local Renovate dry run (quickstart V3)
and a forge dry run (V4)

**Target Platform**: the Forgejo Actions `renovate.yml` job (node:22-bookworm container on the shared runner)

**Project Type**: CI/ops scripts and configuration (no product code)

**Performance Goals**: recorder adds < 60 s to a Renovate run for ~45 pins (one registry call per tag, parallel ≤ 4)

**Constraints**: the recorder never stops the bot run (FR-007); no new credential, account or `main` folder (FR-012);
Docker Hub anonymous rate limits (one tag call per pin per run, twice a day plus the window run)

**Scale/Scope**: ~45 tag-and-digest pins in ~24 Dockerfiles/compose files; tens of record entries per tag per year

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design. Result: PASS, with no violations.*

| Principle | How this plan complies |
|---|---|
| SDD lifecycle | item #1313 → spec → this plan (spike done first, as BELAY R19 and the operator required) → tasks. Implementation touches `scripts/`, `.forgejo/`, `renovate.json`, pinned files' comment lines and docs. |
| AI Assistant Constraints: clarification | The record home was left to planning by the operator (2026-12-21, "pick the record home after the spike"); decided in research R3 with the evidence. |
| Behaviour-descriptive identifiers | `digest-recorder.mjs`, `check-matured-digest-coverage.mjs`, `restamp`, `renovate-digest-record`. Requirement IDs only in provenance comments. |
| Technology agnosticism | Renovate, Forgejo, Docker Hub and file layouts appear in plan artifacts only. |
| Security: least privilege (NON-NEGOTIABLE) | The existing restricted `mcm-renovate` token writes only the data branch (push allowlist); it still cannot push `main`. Registry reads are anonymous. |
| Security: deny by default | A foreign commit on the data branch stops recording (R6); an unstamped, mis-stamped or reasonless-excluded pin fails the gate (R8); an unreadable registry answer records nothing. |
| Supply-chain cooling-off | Unchanged 3 days; FR-009 removes the `timestamp-optional` exemption for served pins, so the hold now applies to ghcr/quay digests too. |
| TDD (NON-NEGOTIABLE) | Every rule starts as a failing `node --test` case (quickstart V1); `tasks.md` carries RED/GREEN commands per the template. |
| Test type integrity | Unit and guard tests with injected registry/forge clients, none under `tests/integration/`. Live checks are quickstart steps (V2, V4, V5), not mislabelled tests. |
| Guards updated, never deleted | `renovate-workflow.guard.test.mjs` gains assertions for the new rules; the existing `timestamp-optional` assertions are narrowed to unserved images, never removed. |
| Code coverage policy | `scripts/` is not a coverage project; guard tests are not measured. No floor change. |
| Nx as task runner | Scripts run as `node scripts/…` under the sanctioned ops-script exception. |
| Logging and audit | Data-branch git history is the append-only audit; `_runs.json` and the weekly digest surface failures; no token is logged. |
| Wiki same-PR refresh (V17) | `docs/runbooks/renovate.md` (and the server-setup runbook's branch-protection step) change, so their `openwiki/` pages are refreshed in the same PR. |

**Post-design re-check**: the contracts add no required CI context, no new secret, no new dependency and no product
code; the operator adds one branch protection. PASS.

## Project Structure

### Documentation (this feature)

```text
specs/121-matured-base-digests/
├── spec.md
├── plan.md              # this file
├── research.md          # R1–R11, including the spike and the record-home decision
├── data-model.md
├── quickstart.md        # V1–V5
├── contracts/
│   ├── digest-record.schema.json
│   ├── renovate-config.md
│   └── digest-recorder-cli.md
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
scripts/
├── digest-recorder.mjs                  # record | restamp (Node built-ins)
├── check-matured-digest-coverage.mjs    # FR-008 gate, run in guardrails/naming
├── renovate-health.mjs                  # + "Matured digests" section (FR-010)
└── __tests__/
    ├── digest-recorder.test.mjs
    ├── check-matured-digest-coverage.test.mjs
    └── renovate-workflow.guard.test.mjs # + record-served rules
.forgejo/
├── workflows/renovate.yml               # recorder step before Renovate; RENOVATE_ALLOWED_COMMANDS += restamp
├── workflows/guardrails.yml             # gate step in naming
└── matured-digest-exclusions.json
renovate.json                            # customManagers, customDatasources, packageRules, hostRules
**/Dockerfile, infrastructure-as-code/docker/**/compose*.yaml   # `# renovate-matured:` stamp lines (bootstrap PR)
docs/runbooks/renovate.md                # how it works, branch protection, failure reading
```

**Structure Decision**: everything lives beside the existing Renovate tooling in `scripts/` and `.forgejo/`; the record
is data on its own branch, not a folder on `main`.

## Delivery slices (for tasks)

1. **Recorder + record** (FR-001, FR-002, FR-006, FR-007): script, tests, workflow step; seeds on the data branch.
2. **Serving + gate** (FR-003–FR-005, FR-008, FR-009): renovate.json rules, bootstrap restamp of every pin, gate,
   restamp post-upgrade task; quickstart V3 and V4 before merge.
3. **Reporting** (FR-010): weekly digest section.

Slice 1 can merge first (recording harmlessly while nothing reads it, which also gives slice 2 real history); slice 2
is the behaviour change.

## Complexity Tracking

No constitution violations.

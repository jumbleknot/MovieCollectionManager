# Implementation Plan: Feature and session usage reports

**Branch**: `113-usage-reports` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/113-usage-reports/spec.md`; design detail in
`docs/proposals/PRD-UsageReports.md` §6.

## Summary

Add two Grafana reports, one for a feature and one for a session, beside feature 105's "Claude Code
usage" dashboard. Cross-link them, and have `scripts/cc-usage.mjs now` print links to them. Every
number comes from new store views in one schema file, `080-usage-reports.sql`. "Typical" is computed
by one SQL function per subject (feature: same kind, merged, 90 days ending at the merge date;
session: same dominant activity, 28 days ending at its start), so the dashboards and the CLI read one
definition. The main dashboard gains ratio columns and a link per feature, and its pooled "Efficiency
by kind" panel is replaced by the median-based typical.

## Technical Context

**Language/Version**: SQL (PostgreSQL 18, the `prod-dev-usage` store) · Node.js 26 (ES modules, `node:` built-ins) for the CLI · Grafana dashboard JSON (the Grafana in `grafana/otel-lgtm:0.41.1`)

**Primary Dependencies**: none added. Existing: PostgREST (the store's HTTP face), the Grafana PostgreSQL datasource `dev-usage-store` (login `usage_reader`, views only)

**Storage**: schema `usage` in the existing store; views and functions only, no tables ([data-model.md](data-model.md))

**Testing**: `node --test` guard and unit tests under `scripts/__tests__/` (CI glob); the store contract `infrastructure-as-code/docker/dev-usage/tests/store-contract.test.mjs` against a real Postgres + PostgREST + Keycloak via `pnpm nx dev-usage-integration infrastructure-as-code` (CI job `dev-usage-integration`, selected by `infrastructure-as-code/docker/dev-usage/**`, `scripts/lib/cc-usage/**`, `scripts/cc-usage.mjs` and `infrastructure-as-code/docker/observability/grafana/**`)

**Target Platform**: the homelab host (`prod-dev-usage`, `prod-observability` under Komodo); the dev container for the CLI

**Project Type**: developer tooling: store views, provisioned dashboards, a CLI script and a skill

**Performance Goals**: each report panel answers in under 2 s on the current store (one developer: tens of features, hundreds of sessions, thousands of turns). Views compute on read, as feature 105's do

**Constraints**: views only for Grafana (FR-031); append-only view changes (FR-032); one definition per calculation (FR-030); no host in the repository, but report links printed in full in the chat (developer decision, research R8)

**Scale/Scope**: about 15 new views, 2 functions, 2 new dashboards, 2 panels changed on the main dashboard, about 3 CLI touch points, 1 skill paragraph, 2 devcontainer lines, runbook + wiki

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design: still passing.*

| Principle | Status | How |
| --- | --- | --- |
| SDD gate (AGENTS.md) | Pass | spec → plan → tasks precede any change under `infrastructure-as-code/` |
| Technology agnosticism in spec | Pass | Views, functions and dashboard JSON appear only in the plan artefacts |
| TDD (NON-NEGOTIABLE) | Pass | Each implementation task follows a RED test task with Verify RED / Verify GREEN commands (`docs/templates/feature-test-tasks-template.md`) |
| Test Type Integrity | Pass | View behaviour is tested against the **real** store (no mocked SQL); the link builder is a pure module unit-tested with an injected store reader |
| Security: least privilege | Pass | `usage_reader` stays views-only; functions are `SECURITY INVOKER` and reach only views; `EXECUTE` is the only new right |
| Security: secrets/topology | Pass | No host is committed: dashboard links are relative; `MCM_USAGE_GRAFANA_URL` comes from the host env; tests use `example.test`; leak gate and topology scrub stay green. Printing the URL in chat is the developer's explicit call |
| Logging | Pass | No new logging; the CLI keeps feature 105's redaction for every non-link line |
| Docker-native ops | Pass | Two more read-only single-file mounts; no new service or port |
| Guards updated at the cause | Pass | `dev-usage-grafana.guard.test.mjs` asserts the five mounts and all three dashboards; nothing is loosened |
| Package manager / Nx | Pass | No dependency added; existing targets only |
| Wiki same-PR refresh | Pass (tracked) | `wiki-refresh --stale` after the edits; expected pages `runbooks/dev-usage`, `runbooks/devcontainer` |
| Doc-impact sweep | Pass (tracked) | Run at `/speckit-tasks`: "Efficiency by kind", "eight since feature 105", schema file list in the runbook |

## Project Structure

### Documentation (this feature)

```text
specs/113-usage-reports/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── dashboards.md
│   └── cli.md
├── checklists/requirements.md
└── tasks.md            # /speckit-tasks
```

### Source Code (repository root)

```text
infrastructure-as-code/docker/dev-usage/
├── schema/080-usage-reports.sql                 # NEW: views + functions
└── tests/store-contract.test.mjs                # + 113 contract tests; panel-SQL test over 3 dashboards
infrastructure-as-code/docker/observability/
├── compose.prod.yaml                            # + 2 read-only mounts
└── grafana/dashboards/
    ├── claude-code-usage.json                   # ratio columns, feature link, Efficiency by kind replaced
    ├── claude-code-usage-feature.json           # NEW
    └── claude-code-usage-session.json           # NEW
scripts/
├── cc-usage.mjs                                 # help text
├── lib/cc-usage/report-links.mjs                # NEW: URL building + feature list
├── lib/cc-usage/query.mjs                       # now: reports block; sessions --json: session_report_url
├── lib/cc-usage/capture.mjs                     # doctor: grafana url set/not set
└── __tests__/
    ├── dev-usage-grafana.guard.test.mjs         # extended to 3 dashboards + mounts + links
    └── cc-usage-report-links.test.mjs           # NEW
.claude/skills/usage/SKILL.md                    # pass the links on
.devcontainer/devcontainer.json                  # + MCM_USAGE_GRAFANA_URL
.devcontainer/sandbox/devcontainer.json          # + MCM_USAGE_GRAFANA_URL
docs/runbooks/dev-usage.md                       # reports, setting, 080 apply line
specs/105-cc-token-usage-capture/data-model.md   # v_feature_efficiency superseded
openwiki/runbooks/{dev-usage,devcontainer}.md    # same-PR refresh
```

**Structure Decision**: extend feature 105's existing layout in place; one new schema file, two new
dashboard files, one new CLI module, one new unit test file.

## Complexity Tracking

No constitution violations to justify.

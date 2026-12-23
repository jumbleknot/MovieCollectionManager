# Implementation Plan: Governed feature flags

**Branch**: `122-governed-feature-flags` | **Date**: 2026-12-22 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/122-governed-feature-flags/spec.md` (amended 2026-12-22: cleanup is filed as a backlog item for an Engineer session and enforced by an overdue-flag gate, instead of an automatically drafted PR)

## Summary

Separate deployment from release across MCM with one flag service and one set of rules. The **Unleash** server that already
runs in `prod-observability` (and in the local observability stack) becomes the single flag service for the app, the BFF,
mc-service and the assistant. Each server-side part evaluates flags **in process** from a locally cached copy that is
refreshed every 15 s, so a change takes effect within a minute and nothing waits for Unleash. The app never talks to
Unleash: it reads its evaluated flags from a new BFF route on load and sign-in.

Governance lives in the repository. There is **one record file per flag** under `feature-flags/`. A generator turns the
records into typed constants and declared defaults for TypeScript, Rust and Python. One gate script, run in the required
`guardrails / naming` job, enforces several rules:

- every record is complete;
- removal dates and extensions stay within their limits;
- code refers to flags only through the generated constants;
- each flag has an on-state test and an off-state test, and no test combines two flags;
- new specs and plans answer the flag question;
- the **overdue-flag check** warns about an overdue flag for 7 days, then fails. Dependency-bot PRs and pushes to `main`
  only ever warn.

A deterministic daily workflow joins the records with production state, read through a read-only Unleash token. It files
cleanup items and decision issues in the Forgejo backlog and rewrites a pinned weekly flag report. It runs no model and
costs no money; the removal itself is written in an Engineer's Claude Code session. The assistant's three existing flags
get records, generated defaults and both-state tests, and their client becomes a process-wide singleton that never blocks.

## Feature Flag Decision

**Does this feature need a flag?** No. This feature adds the flag capability and its governance; it adds no user-visible
behaviour of its own. The gate and the workflows are repository tooling that a revert removes. The assistant's existing
flags keep their current production behaviour. Their declared defaults equal today's values, all off.

## Technical Context

**Language/Version**: Node.js 26 (repository scripts and the BFF, inside the Expo Router server); TypeScript (Expo SDK 58
app and BFF); Rust (mc-service, Axum 0.8 / Tokio); Python 3.13 (movie-assistant, LangGraph)

**Primary Dependencies**:

- Unleash server 8.4.0, already deployed.
- `unleash-client` 6.x, the Node server SDK, for the BFF. New.
- `unleash-api-client` 0.18, the Rust SDK, for mc-service. New.
- `unleashclient` 7.x, the Python SDK, already used by the assistant.
- `js-yaml`, already in the workspace, for the record files.
- `ajv`, already in the workspace, for schema validation.

**Storage**:

- Flag state: Unleash's Postgres, which exists and is preserved across upgrades.
- Flag records: `feature-flags/*.yaml` in git.
- Report: one pinned Forgejo issue.

No new database.

**Testing**: `node --test` for `scripts/__tests__` (gate, generator, housekeeping); Jest for the BFF and the app; `cargo test` through
Nx for mc-service; pytest for the assistant; integration tests against the real local Unleash (`unleash-service` in the
observability compose); Playwright web E2E and Maestro for the "temporarily unavailable" path.

**Target Platform**: the homelab production host (Komodo stacks); web and Android clients; Forgejo Actions runners on the same host.

**Project Type**: polyglot monorepo (Expo app with an in-process BFF, a Rust service, a Python agent gateway, repository tooling).

**Performance Goals**: flag evaluation adds no network call to any request. A flag change propagates to all server-side
parts in ≤ 1 minute (15 s poll plus in-process evaluation; FR-004).

**Constraints**:

- Nothing blocks on Unleash at startup or per request: SDK initialisation is asynchronous, and an unreachable or unknown
  flag returns the generated declared default (FR-010, FR-011).
- The app holds no Unleash token.
- PR CI never needs Unleash (FR-035).
- No usage-based cost in any scheduled job (FR-024).

**Scale/Scope**: about 1 production user today and a handful of live flags. 4 runtime parts, 3 languages, 3 existing
assistant flags migrated.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Assessment |
|-----------|-----------|
| SDD lifecycle | Spec approved and amended in this branch; this plan, then tasks. ✅ |
| Technology agnosticism (spec vs plan) | The spec amendment names no tool; Unleash, SDKs and file paths are only in this plan. ✅ |
| Behavior-descriptive identifiers | Scripts and modules are named for behaviour: `check-feature-flags.mjs`, `generate-feature-flags.mjs`, `feature-flag-housekeeping.mjs`, `feature_flags` modules. No FR/SC IDs in identifiers. ✅ |
| TDD (NON-NEGOTIABLE) | Every gate rule, generator output, housekeeping decision and SDK wrapper starts as a RED test. Both-state flag tests become a gated rule (FR-022). ✅ |
| Test Type Integrity | Unit tests use the in-memory flag provider seam. Integration tests run against the **real** local Unleash with no mocking (an existing pattern: `agents/movie-assistant/tests/integration/test_unleash_flags.py`). ✅ |
| Code Coverage Policy | New code is under the 80% changed-lines rule, so generated files are excluded from changed lines the same way other generated sources are (verify in `scripts/coverage-policy.json` during tasks). ✅ |
| Configuration in environment (backend stack) | **Conflict, resolved by amendment (task T063, PR 1).** Flag **state** lives in Unleash, and the SDK URL and token come from env vars. The repository holds governance **metadata** and a **declared default**, a safety value used only when the service cannot answer (FR-010). The constitution's "feature flags … in the environment" rule is amended before any code lands. ⚠️ pending T063 |
| Logging & audit | Flag changes are configuration changes. The audit record is Unleash's event log, which records actor and time, and the PO acts under a personal Unleash account, never the shared admin token. T003-d verifies the constitution's audit properties (append-only, synchronous, out of reach of MCM code, ≥ 90 days). If any fails, events are mirrored into `prod-audit`. SDK logs are bridged to each service's structured logger in all three languages. Evaluation is not logged per request (volume rule). ✅ subject to T003-d |
| Security / secrets | Server parts get the Unleash **client** (read) token. Housekeeping gets a **Viewer** personal access token (read-only). The admin token stays only in the observability stack. Tokens come from Komodo Variables (ADR-0001). The Unleash UI is published on reserved port 19050, tailnet-only. ✅ |
| BFF layer | The app's flags come from a BFF route (`src/app/bff-api/feature-flags+api.ts` plus `src/bff-server/feature-flags.ts`); no Unleash credential reaches the client. ✅ |
| API-first | The new BFF route is added to `api-specs/` before code. mc-service's new `feature-unavailable` Problem Details type is added to `api-specs/mc-service-api.yaml`. ✅ |
| RFC 9457 errors | A flagged-off endpoint returns Problem Details with a `type` ending `/errors/feature-unavailable`, status 503 (data-model §5). 503 is a standard status code; the constitution's list is illustrative, and mc-service already returns 403. ✅ |
| Nx task runner | Product tests run through Nx targets. The gate, generator and housekeeping are repository scripts under the sanctioned `node scripts/…` exception. ✅ |
| pnpm only / Rust clippy+fmt | New deps through pnpm and Cargo; standard lint. ✅ |
| Platform parity | The "temporarily unavailable" and flag-on/flag-off screen scenarios get Playwright **and** Maestro flows, listed in the tasks' parity table. ✅ |
| Published-port reservation | Unleash UI at `19050`, inside 19000–19099. `check-prod-ci-port-collision.mjs` must still pass. ✅ |
| No unattended spend | The daily workflow is deterministic, with no model and no paid API. ✅ |

**Post-design re-check (after Phase 1)**: no new violations. The two justified items are below.

## Project Structure

### Documentation (this feature)

```text
specs/122-governed-feature-flags/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1
├── contracts/
│   ├── flag-record.schema.json
│   ├── feature-flags-gate-cli.md
│   ├── flag-housekeeping-cli.md
│   ├── bff-feature-flags-api.md
│   ├── feature-unavailable-problem.md
│   └── flag-decision-section.md
└── tasks.md             # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
feature-flags/                                   # NEW — one record per flag (the registry)
├── README.md                                    # rules, kinds, lifecycle, how to clear an overdue flag
├── schema.json                                  # copy of contracts/flag-record.schema.json
├── mcm.agent.kill-switch.yaml                   # migrated (kill switch)
├── mcm.agent.degrade.yaml                       # migrated (kill switch)
└── mcm.agent.frontier-escalation.yaml           # migrated (kill switch)

scripts/
├── generate-feature-flags.mjs                   # NEW — records → TS / Rust / Python constants + defaults
├── check-feature-flags.mjs                      # NEW — the gate (record, dates, usage, tests, spec/plan, overdue)
├── feature-flag-housekeeping.mjs                # NEW — daily: prod state join, cleanup items, decision issues, report
├── lib/feature-flags/                           # NEW — shared: load records, date maths, usage scan, Unleash read client
└── __tests__/{check-feature-flags,generate-feature-flags,feature-flag-housekeeping}.test.mjs (+ fixtures/feature-flags/)

frontend/mcm-app/src/
├── app/bff-api/feature-flags+api.ts             # NEW — GET evaluated flags for the session (or anonymous)
├── bff-server/feature-flags.ts                  # NEW — Unleash Node client singleton, context, unavailable guard
├── bff-server/feature-unavailable.ts            # NEW — RFC 9457 feature-unavailable response helper
├── utils/feature-flags.generated.ts             # GENERATED — names, kinds, declared defaults
├── hooks/use-feature-flags.tsx                  # NEW — load on app load/sign-in, expose isOn/variant
└── utils/feature-unavailable-message.ts         # NEW — maps the problem type to the plain message

backend/mc-service/src/
├── adapters/feature_flags/mod.rs                # NEW — unleash-api-client poller, in-process evaluation
├── adapters/feature_flags/registry.rs           # GENERATED — constants + declared defaults
├── application/feature_flags.rs                 # NEW — FeatureFlags port (trait) + in-memory test provider
└── api/feature_unavailable.rs                   # NEW — Problem Details response for a flagged-off route

agents/movie-assistant/src/
├── flags.py                                     # CHANGED — singleton, non-blocking init, generated defaults, context
├── flag_registry.py                             # GENERATED — constants + declared defaults
└── (kill_switch.py, models.py, circuit_breaker.py — call sites keep their API)

api-specs/
├── bff-feature-flags-api.yaml                   # NEW — GET /bff-api/feature-flags (no general BFF spec exists yet)
└── mc-service-api.yaml                          # CHANGED — feature-unavailable problem type

infrastructure-as-code/
├── docker/observability/compose.prod.yaml       # CHANGED — publish unleash-service 19050 (tailnet-only)
├── docker/bff/compose.prod.yaml                 # CHANGED — UNLEASH_URL + client token
├── docker/mc-service/compose.prod.yaml          # CHANGED — UNLEASH_URL + client token
├── komodo/stacks.toml                           # CHANGED — client token to prod-mcm-bff + prod-mc-service
└── compose.yaml / local env generation          # CHANGED — local Unleash reachable by BFF + mc-service

.forgejo/workflows/
├── guardrails.yml                               # CHANGED — feature-flag gate step in the required `naming` job
└── feature-flag-housekeeping.yml                # NEW — daily 05:15 UTC + dispatch; weekly report on Mondays

.specify/templates/overrides/
├── spec-template.md                             # NEW override — "Feature Flag Decision" section
└── plan-template.md                             # NEW override — "Feature Flag Decision" section
.claude/skills/speckit-specify/SKILL.md          # CHANGED (local edit) — ask the flag question
.claude/skills/speckit-plan/SKILL.md             # CHANGED (local edit) — ask it again, Architect may add a risk flag

docs/runbooks/feature-flags.md                   # NEW — operate flags, release flow, clear an overdue flag
openwiki/runbooks/feature-flags.md               # NEW concept citing the runbook (+ index entries)
```

**Structure Decision**: the work spreads over the existing four runtime projects plus repository tooling. No new
project or service. The registry is a top-level `feature-flags/` folder because a record belongs to no single project:
one flag may guard a feature that spans the app and the BFF, and one record serves every part.

## Delivery slices (PR batching)

1. **Registry, generator, gate (Story 2, overdue check)**: records for the 3 assistant flags, the schema, the generator,
   `check-feature-flags.mjs` and the guardrails step, the spec/plan template overrides and skill edits. Ships first so
   every later slice is governed.
2. **Assistant onto the rules (Story 6)**: singleton non-blocking client, generated defaults, both-state tests. The
   `AGENT_KILL_SWITCH` env path is retired (see research R11).
3. **Server parts (Story 1, server side)**: the BFF and mc-service SDK adapters, the unavailable responses, infra
   tokens and the published Unleash UI.
4. **App (Story 1, client side; Story 5)**: the BFF flags route, `use-feature-flags`, variant selection and the
   unavailable message. Unit and integration tests use fixture flags in the reserved `mcm.test.*` namespace, which exist
   only in test code and the CI or local Unleash (see research R13). Screen-level E2E in both states (Playwright and
   Maestro) comes with the first real flagged feature, because 122 adds no user-visible feature to flag.
5. **Housekeeping and report (Stories 3 and 4)**: the daily workflow, cleanup items, decision issues, the pinned report.
   The final PR is titled `[Partial Feature]`; SC-001 and SC-014 close on the first real feature that adopts a flag.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| A declared default for each flag is committed in the codebase. This is resolved by the constitution amendment T063, not by this row | FR-010 needs a known value when the flag service is unreachable, identical across every part and reviewable in the PR that adds the flag | An env var per flag per part scatters the default across four stacks and Komodo Variables, so a missing or mistyped env var silently changes the safety value. Flag **state** still lives outside the code, in Unleash. |
| The audit trail for flag changes is Unleash's own event log, not the MCM audit stream (it must still meet every audit property; T003-d) | FR-009 needs who and when. Unleash records both for every change, under the PO's personal account | Forwarding Unleash events into the audit sink needs a webhook receiver or a poller, a new component, for one operator. That is built only if T003-d finds an audit property unmet. |
| PR checks block on an overdue flag unrelated to the PR (except dependency-bot PRs and `main` pushes, which only warn) | This is the user's chosen forcing function. It replaces automatic drafting (spec amendment, FR-034). An urgent fix is unblocked by extending the flag first | A purely advisory warning is how flags go stale; this enforcement is the reason the spec was amended. Exempting dependency updates keeps security and digest updates flowing (research R12). |

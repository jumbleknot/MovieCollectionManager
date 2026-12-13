# Implementation Plan: Dependency bot identity

**Branch**: `118-dependency-bot-identity` | **Date**: 2026-12-13 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/118-dependency-bot-identity/spec.md` (proposal item #1259)

## Summary

Feature 117's automerge controller decides who wrote what by appearance. Renovate runs as the owner, and
any comment with a valid trailer counts. This plan names three accounts in the automerge policy
(`accounts.dependencyBot`, `.automerge`, `.ciDigest`). The controller and the weekly report then trust a
PR, a ledger record or a CI digest only from the account named for it. Renovate moves to a restricted
`mcm-renovate` account whose token the preflight checks by login. A bot PR that carries anyone else's
commit is labelled `automerge/non-bot-work` and never gets a `rebase-branch=` tick (rebase, retry or re-request:
FR-017). Measured from
Renovate 45.25.0's source, such a tick regenerates the branch and drops the commit. It still merges when
green. The owner creates the account, the token and the secret, and empties the queue first. Engineering
stops and asks at those steps.

## Technical Context

**Language/Version**: Node.js 26.14.0, ESM `.mjs`, **Node built-ins only** (the controller's workflow runs no
`pnpm install`; research R6 of feature 117).

**Primary Dependencies**: none new. Forgejo 15.0.3 REST API (gitea 1.22 compatible). Renovate 45.25.0
(pinned in `.forgejo/renovate-version`) is run, not imported.

**Storage**: `.forgejo/dependency-automerge-policy.json` (settings), ledger item #1253 (comments and labels),
PR labels, Actions secret `RENOVATE_TOKEN`.

**Testing**: `node --test scripts/__tests__/*.test.mjs` (unit, with an injected `io`) and `*.guard.test.mjs`
(guards on the live files). They run in CI through `guardrails` and locally through
`pnpm nx run infrastructure-as-code:preflight`.

**Target Platform**: Forgejo Actions on the self-hosted runner (scheduled controller and Renovate jobs),
plus the dev container for offline tests.

**Project Type**: repository automation (CI and ops scripts), with no product code.

**Performance Goals**: a pass stays within its 15-minute job limit. The new cost is one
`GET /pulls/{n}/commits` and at most one label call per open bot PR. Feature 117 caps routine PRs at five
grouped ones, plus security PRs.

**Constraints**: fail closed. An unknown author, unmapped commit email or unreadable policy never makes
something trusted, eligible or retried. No PR-triggered job ever receives `DEP_AUTOMERGE_TOKEN` or
`RENOVATE_TOKEN` (unchanged). No transition window in which the owner counts as the bot.

**Scale/Scope**: about 6 scripts, 1 schema, 1 policy file, 2 workflow headers, about 5 test files, 3 runbooks
and their wiki pages.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design. Result: PASS, with no violations.*

| Principle | How this plan complies |
|---|---|
| SDD lifecycle | proposal #1259 → spec (approved, clarified) → this plan → tasks. Implementation touches `scripts/`, `.forgejo/` and docs only. |
| AI Assistant Constraints: clarification | The one scope question (retry and re-request are the same rebuild as a rebase, research R6) was surfaced at planning and written into the spec's FR-017 at `/speckit-analyze`, not assumed silently. |
| Behaviour-descriptive identifiers | `readRecords({ author })`, `prCommits`, `carriesNonBotWork`, `automerge/non-bot-work`. FR and SC IDs appear only in provenance comments. |
| Technology agnosticism | Only plan.md and its artifacts name Forgejo, Renovate or files. The spec is unchanged. |
| Security: least privilege (NON-NEGOTIABLE) | The bot loses the owner's access. It becomes a restricted account with one repository, four token scopes and no push to `main` (R9). Trust moves from appearance to authorship (R3–R5). |
| Security: secrets management | `RENOVATE_TOKEN` stays an Actions secret only, never in the dev container. It is recorded in the Server-Setup-Runbook §6.5 token inventory. The preflight checks its identity without printing it (R7). |
| Security: deny by default | Every new check fails closed: foreign author → ignored; unmapped commit → non-bot; unreadable policy → exit 1. |
| TDD (NON-NEGOTIABLE) | Each rule starts as a failing `node --test` case (quickstart V1 table). `tasks.md` carries RED and GREEN commands in the template format. |
| Test type integrity | Unit and guard tests with an injected `io`, none under `tests/integration/`. Live forge checks are quickstart steps, not mislabelled tests. |
| Guards updated, never deleted (AGENTS.md, FR-024) | The policy guard's `author` assertions become `accounts.*` assertions, plus "not the owner" and distinctness. Nothing is removed. |
| Code coverage policy | `scripts/` is not a coverage project, and guard tests are not measured. No floor changes. |
| Nx as task runner | Scripts run as `node scripts/…` under the sanctioned ops-script exception. The pre-push check is the existing `infrastructure-as-code:preflight` target. |
| Logging and audit | The ledger stays the append-only record, now attributable by author. Ignored records are surfaced weekly, never deleted. No tokens are logged. |
| Wiki same-PR refresh (V17) | `docs/runbooks/renovate.md` and `Server-Setup-Runbook.md` change, so their `openwiki/` pages are refreshed in the same PR. |

**Post-design re-check**: the contracts add no required context, no PR-triggered credential, no new
dependency and no product code. FR-017 now states the rebuild rule research R6 measured. PASS.

## Project Structure

### Documentation (this feature)

```text
specs/118-dependency-bot-identity/
├── spec.md
├── plan.md                      # this file
├── research.md                  # R1–R13 + measured baseline
├── data-model.md
├── quickstart.md                # V1 offline, V2–V7 live (owner steps marked)
├── contracts/
│   ├── dependency-automerge-policy.schema.json   # version 2: accounts, dashboardItem
│   ├── controller-identity.md                    # delta to 117's controller + ledger contracts
│   └── weekly-report-and-preflight.md
├── checklists/requirements.md
└── tasks.md                     # /speckit-tasks
```

### Source Code (repository root)

```text
.forgejo/
├── dependency-automerge-policy.json       # v2: accounts{dependencyBot,automerge,ciDigest}, dashboardItem
└── workflows/
    ├── renovate.yml                       # header: bot account, four scopes; preflight unchanged in wiring
    └── dependency-automerge.yml           # header: the three accounts
scripts/
├── schemas/dependency-automerge-policy.schema.json   # ← contracts copy
├── lib/automerge-policy.mjs               # preCheck author from accounts.dependencyBot
├── lib/automerge-ledger.mjs               # readRecords(comments, { author }) → { records, ignored }; NON_BOT_WORK label
├── lib/automerge-recovery.mjs             # no tick for non-bot work; digest ignored list
├── dependency-automerge.mjs               # policyProblems distinctness; label reconcile; prCommits; digest author
├── dependency-batch.mjs                   # DASHBOARD_ITEM ← policy.dashboardItem
├── renovate-health.mjs                    # author-filtered ledger; ignored + non-bot-work sections; dashboardItem
├── renovate-verdict.mjs                   # preflight identity probe
├── backlog.mjs                            # setup-labels: automerge/non-bot-work
└── __tests__/
    ├── dependency-automerge.test.mjs
    ├── dependency-automerge-policy.guard.test.mjs
    ├── renovate-health.test.mjs
    ├── renovate-verdict.test.mjs
    └── (renovate-workflow.guard.test.mjs: only if it pins the header text)
docs/runbooks/renovate.md                  # three accounts, label, rotation, credential table
docs/runbooks/Server-Setup-Runbook.md      # §6.5 inventory, §15.3
openwiki/runbooks/renovate.md (+ the page citing Server-Setup-Runbook)   # same-PR refresh
```

**Structure Decision**: no new project and no new script. Each change lands in the feature 117 module that
owns the behaviour, so the controller, the report and the preflight share one reading of the policy.

## Delivery shape

Two PRs, split where a failure would be ambiguous ([PR batching](../../openwiki/process/pull-request-batching.md)):

1. **Code and docs** (US2, US3, US4 and US1's rules): policy v2, filters, label, preflight identity, report,
   guards and docs. It merges only after the owner has done V2 and V3 (the account exists and the queue is
   empty), and with the secret swapped in the same window. Either order of the two is safe (research R7).
2. **Delivery evidence** (FR-028): the spec's status and the V4–V6 results recorded once a live scheduled
   run has moved a branch.

Owner stop points (FR-027): create the account and token (V2), store the secret, and empty the queue (V3).

## Complexity Tracking

No violations, so nothing to justify.

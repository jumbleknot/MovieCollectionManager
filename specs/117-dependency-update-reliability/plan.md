# Implementation Plan: Dependency update reliability

**Branch**: `117-dependency-update-reliability` | **Date**: 2026-12-13 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/117-dependency-update-reliability/spec.md` (proposal item #1248)

## Summary

The catch-up of 2026-12-11 to 2026-12-13 cost about 48 hours. Four causes did most of the damage: shared
breakage first seen on the bot's PRs, tool bumps that were red by design, one runner spent on CI passes
that told nobody anything, and every merge, rebase and tick done by hand. The plan fixes each cause with
repository tooling. It adds no services and changes no product code.

1. **Complete tool bumps.** `refresh-pinned-sha256.mjs --write` runs as a Renovate `postUpgradeTasks`
   step. cargo-llvm-cov, the one guarded installer the refresh did not cover, joins `PINS`. `--check`
   fails when a pinned installer is missing from `PINS` (R1).
2. **Breakage on main first.** A new `advisory-check` job runs at the start of every scheduled
   Renovate run, which is twice daily, and so always just before the Friday window. It runs the
   existing SCA scanners and gate against main, posts an advisory `dependency-advisories` status, and
   files one backlog item per advisory (R2, R3). The override gate stops passing uncapped floors,
   unless an exemption with a reason exists, and it reads every override location (R4).
3. **Fewer PRs.** Four routine groups: `ci tooling`, `docker images`, `patch and minor`, and lock file
   maintenance, which always merges last (R5).
4. **Model-dependent mobile flows stop blocking.** They are classified `gate` or `model-decision`
   in `mobile-flows.mjs`, using the rule and event points of the web suite (R11).
5. **Automatic merging and recovery.** A scheduled controller, run from main only, merges at most one
   policy-eligible PR per pass, in policy order. It waits for each deploy, stops after a failed one,
   and can be paused with one label. It retries a failure not caused by the change once, rebases
   conflicts, and re-requests waiting updates once a shared cause is fixed, all through Renovate's own
   checkboxes (R6, R7, R8, R10).
6. **Permanent helpers and a weekly report.** `dependency-batch.mjs` turns the throwaway helpers into
   tested commands with a five-way exit contract (R12). The #311 digest reports shared failures, the
   waiting trend, the pre-window result, automatic merges, and the routine-PR count (R9).

## Technical Context

**Language/Version**: Node.js 26.14 ES modules (`.mjs`) for every script. YAML for Forgejo Actions
workflows. JSON for the Renovate config and the policy.

**Primary Dependencies**: Node built-ins only in the controller and the checksum refresh, which run
before or without `pnpm install`. The existing in-repo libraries are reused: `scripts/lib/argv-contract.mjs`,
`lib/is-main.mjs`, `lib/renovate-window.mjs`, `ci-status.mjs` (verdicts), `forge-pr.mjs` (merge
checks), `backlog.mjs` (items), and `sast-scan.mjs` with `check-sast-findings.mjs` (SCA). The
self-hosted Renovate is pinned by `.forgejo/renovate-version`. The advisory check reuses `yaml` and
`ajv` from the root install, which the `sast` job already installs.

**Storage**: none. State lives in forge objects: the ledger item with its labels and trailer comments,
commit statuses, and the trailer in the #311 digest. The policy and the exemptions are committed files.

**Testing**: `node --test scripts/__tests__/*.test.mjs` (unit, with injected `io`, which is the
existing pattern of `refresh-pinned-sha256.test.mjs` and `forge-pr.test.mjs`) and `*.guard.test.mjs`
for config invariants. Each tested script keeps its `--selftest` mode where it already has one. Live
behaviour is checked against the forge on the first window after delivery (quickstart §1 to §8).

**Target Platform**: the homelab Forgejo (forge 15.0.3, gitea-1.22 API) with one Actions runner
(`ubuntu-latest` label), and the dev container for hand use of the helpers.

**Project Type**: repository CI and ops tooling under `scripts/`, `.forgejo/` and `security/`, plus
one change to the mobile E2E runner (`scripts/mobile-flows.mjs`, `scripts/ci-mobile-agent-flows.sh`).

**Performance Goals**:

- the advisory check finishes in under 10 minutes (to measure, R3);
- a controller pass takes under 1 minute without an install;
- a 4-PR weekly batch is merged and deployed the same day (SC-008).

**Constraints**:

- every PR keeps the full pipeline (FR-015);
- branch protection's required contexts are unchanged (FR-026, FR-030);
- Renovate's own `automerge` stays `false`;
- no PR-triggered workflow holds a merge credential;
- every new CLI refuses unknown flags (AGENTS.md instrument traps);
- credentials come from the environment, never argv.

**Scale/Scope**: about 20 possible routine PRs a week today, against a target of 4 or fewer; a
security PR now and then; 48 controller passes a day; 3 advisory checks a day at most.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design. Result: PASS, with no
violations.*

| Principle | How this plan complies |
|---|---|
| SDD lifecycle | proposal #1248 → this spec → plan → tasks. Implementation touches `scripts/`, `.forgejo/`, `security/` and `renovate.json`, and one file pair in the mobile E2E runner. |
| AI Assistant Constraints: documentation and doc-impact sweep | Known doc hits are listed in R13. The full sweep runs at `/speckit-tasks` and is recorded in `tasks.md`. |
| Behaviour-descriptive identifiers | `dependency-advisory-check.mjs`, `dependency-automerge.mjs`, `dependency-batch.mjs`, `failure-cause.mjs`, `override-cap-exemptions.yaml`. FR and SC IDs appear only in provenance comments. |
| Technology agnosticism | Only plan.md and its artifacts name tools. The spec is unchanged. |
| Security: Dependency Security | Scanning gets stronger (scheduled, not only on PRs). Lockfiles remain the pin. Each lockstep set stays in one group with exact pins (R5, guarded). |
| Security: least privilege, secrets | One new purpose-scoped token, `DEP_AUTOMERGE_TOKEN`, read from env only. The merge credential never reaches a PR-triggered job (R6). |
| No gate weakened (spec FR-026) | Required contexts are unchanged. `dependency-advisories` is advisory. Mobile model-decision flows keep running and reporting, under the decision the web suite already took (R13). |
| TDD (NON-NEGOTIABLE) | Every script change starts with a failing `node --test` case. Each guard gains a fixture that proves it detects the new failure mode. The RED and GREEN commands go in `tasks.md` in the template format. |
| Test type integrity | All new tests are unit or guard tests with an injected `io`. None sits under `tests/integration/`. Live checks against the forge are the quickstart's validation steps, not mislabelled tests. |
| Code coverage policy | `scripts/` is not a coverage project, and guard tests are not measured. No floor changes. |
| Nx as task runner | Everything is invoked as `node scripts/…`, inside the sanctioned exception for repository CI and ops scripts. Product projects only change in the mobile flow runner, whose Nx targets are unchanged. |
| Logging and audit | No service changes. The ledger is the append-only record of automated merges (FR-033). |

**Post-design re-check**: the contracts add no required context, no PR-triggered credential, and no
product-code change. PASS.

## Project Structure

### Documentation (this feature)

```text
specs/117-dependency-update-reliability/
├── spec.md
├── plan.md                 # this file
├── research.md             # R1–R13
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── dependency-advisory-check.md
│   ├── dependency-automerge-controller.md
│   ├── dependency-automerge-policy.schema.json
│   ├── automerge-ledger.md
│   └── dependency-batch-cli.md
├── checklists/requirements.md
└── tasks.md                # /speckit-tasks, not created here
```

### Source code (repository root)

```text
renovate.json                                   # 4 routine groups (before held rules); postUpgradeTasks on installer pins; goal text
.forgejo/
├── dependency-automerge-policy.json            # NEW: the written policy (FR-029)
└── workflows/
    ├── renovate.yml                            # NEW advisory-check job; renovate needs it; RENOVATE_ALLOWED_COMMANDS
    ├── dependency-automerge.yml                # NEW: */30 schedule + dispatch, main only
    └── app-ci.yml                              # mobile step: model-decision flows non-blocking, not on PRs
security/
└── override-cap-exemptions.yaml                # NEW: reasoned exemptions to the cap rule (FR-010)
scripts/
├── refresh-pinned-sha256.mjs                   # + cargo-llvm-cov pin; --check fails on an unlisted *_SHA256_FOR file
├── check-override-consistency.mjs              # uncapped → fail unless exempted; all override locations
├── dependency-advisory-check.mjs               # NEW: SCA-only full scan → status + deduplicated items
├── dependency-automerge.mjs                    # NEW: the controller (one pass)
├── dependency-batch.mjs                        # NEW: select-waiting | merge-when-green | wait-for-deploy
├── lib/failure-cause.mjs                       # NEW: signature table → caused / not caused by the change
├── lib/renovate-dashboard.mjs                  # NEW: safe one-character checkbox edit (§2 rule), shared
├── renovate-health.mjs                         # + shared failure, waiting delta, pre-window, automerge, routine count, mobile freshness
├── renovate-verdict.mjs                        # judge the renovate job, not the run conclusion
├── mobile-flows.mjs                            # + ordered agent flow table with tier; `ci-agent` subcommand
├── ci-mobile-agent-flows.sh                    # reads the table; model-decision rows never fail the step
└── __tests__/                                  # new and extended tests named in quickstart §0
agents/movie-assistant/pyproject.toml           # cap pillow and filelock overrides (or exempt)
pnpm-workspace.yaml                             # cap form-data, brace-expansion, shell-quote floors (or exempt)
frontend/mcm-app/package.json                   # inert `overrides` removed or brought under the rule (R4)
docs/runbooks/renovate.md                       # automerge, ledger, pause, weekly triage, hold-a-member recipe
openwiki/runbooks/renovate.md, openwiki/projects/ci-cd-pipeline.md   # refreshed in the same PRs (okf V17)
```

**Structure Decision**: the feature lives entirely in repository tooling, beside the scripts it extends.
New logic that two entry points share goes in `scripts/lib/`: the dashboard edit is used by the helpers,
the controller and recovery, and the failure classification by the controller and the digest. One
product-adjacent change, the mobile agent flow runner, stays in the files that already own that
selection.

## Delivery slices (input to /speckit-tasks)

Per the PR-batching rule, a PR is split only where one failure would otherwise be ambiguous:

1. **Complete tool bumps** (Story 1): R1. Independent, and the cheapest high-payoff slice.
2. **Overrides and the advisory check** (Story 2): R2 to R4, plus the renovate-verdict and
   renovate-health job-outcome fix.
3. **Mobile tiers** (Story 4): R11. This touches app-ci, so it gets its own PR, where a red E2E has one
   cause.
4. **Groups** (Story 3): R5. Kept separate because its effect is only visible in the next window.
5. **Helpers, controller, policy, ledger and recovery** (Stories 5 to 7): R6 to R8, R10, R12. The
   controller ships with the policy, but it is enabled (the ledger item created, `DEP_AUTOMERGE_TOKEN` set) only
   after slices 1 to 4 are live. Automatic merging is safe only once a red PR
   means the update itself is the problem (spec, Story 5 priority).
6. **Weekly report and triage** (Story 8): R9. Last, because it reads what slices 2 and 5 write.

**Operator steps** (outside code, listed in tasks; approved by the owner on 2026-12-13):

- create the automerge bot user and the `DEP_AUTOMERGE_TOKEN` secret;
- add that user to the merge allow-list if branch protection has one, with the required contexts left
  unchanged.

The ledger item is **not** an operator step. An implementation task creates it with `backlog.mjs
create` (R8). The R11 reading of "same points" is confirmed by the owner.

## Complexity Tracking

No constitution violations. The two deliberate design costs, recorded so `/speckit-analyze` does not
flag them as accidents:

| Choice | Why needed | Simpler alternative rejected because |
|---|---|---|
| A custom controller instead of Renovate's `automerge` | Ordering with lock file last, stopping after a failed deploy, a pause any persona can see, and a ledger (FR-031, FR-033 to FR-035) | Renovate acts only during its own runs, cannot order or stop, and keeps its policy in a file its own PRs edit (R6) |
| The advisory check as a job inside `renovate.yml` | It makes "completes within 1 hour before the window" a property of job ordering (SC-012) | A separate cron races the Renovate cron for the one runner, so freshness would be probabilistic (R3) |

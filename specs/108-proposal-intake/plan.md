# Implementation Plan: Proposal intake — proposals and specs from Claude Desktop, with or without the tool

**Branch**: `108-proposal-intake` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/108-proposal-intake/spec.md`

## Summary

Make MCM a target for BELAY's `pdlc` tool while keeping it fully usable without it. Port BELAY's proposal contract
(form, labels, stage trailer and table) unchanged; port its `stage`/`record-tests` verbs, hooks and close-on-merge into
MCM's own tooling; and adapt three things to MCM's shape: the spec is found by **feature number** and closed only by a
**`[Full Feature]`** PR; outcomes come **per CI job** from runs CI already makes, with **no new test run**; and the
test counter covers **all eight** MCM test kinds. Two MCM defects found on the way are fixed here: the branch scripts
number features after item branches, and `.specify/feature.json` is tracked, which would plan the wrong spec on a
branch started from Claude Desktop. Delivered as PR A `[Partial Feature]` (everything but app-ci) and PR B
`[Full Feature]` (app-ci's outcomes).

## Technical Context

**Language/Version**: JavaScript ES modules on Node 26.13.1 (the constitution pin); Bash and PowerShell 7 for the two
Spec Kit branch scripts; YAML for workflows, the form and `extensions.yml`.

**Primary Dependencies**: none new. Node built-ins; the existing `yaml` package (already a root dependency) for
`extensions.yml` and workflow guards; the forge's REST API through the existing `forgeRequest`/`ci-status.mjs`
helpers. Built-in report formats only (node:test reporters, pytest `--junitxml`, Jest `--json`, Playwright `json`).

**Storage**: none. State lives in forge issues, comments and labels, and in git objects. Reports live for one CI job.

**Testing**: `node:test` (`node --test scripts/__tests__/*.test.mjs`, the guardrails `naming` step). Forge calls are
unit-tested through injected `request`/`git` functions (BELAY's `createFeatureMerged` shape). The branch scripts are
tested by running them in a scratch git repository (bash and `pwsh`; pwsh is on PATH in the dev container, and guardrails' `naming` job installs a pinned one: `ubuntu-latest` has none, measured on PR #1167, user decision 2026-11-29). Gate
self-tests (`--selftest`) for the Spec Kit and digest-coverage gates. Live forge checks are the operator steps in
[quickstart.md](quickstart.md) §4–§6, not CI.

**Target Platform**: the dev container and Forgejo Actions runners (`ubuntu-latest` containers; `kvm` host runner for
app-e2e and the integration jobs).

**Project Type**: repository tooling (scripts, Spec Kit customisation, CI workflows). No application code changes.

**Performance Goals**: no measurable CI time added (FR-024a). The close workflow finishes in under a minute and
`timeout-minutes: 5`. A posting step adds one forge read and at most one write per job per merge.

**Constraints**: the form byte-identical and the six labels identical to BELAY's master; nothing references the `pdlc`
server; no new secret, dependency, toolchain or top-level folder; no merge blocked by close or outcomes; every new CI
step satisfies the existing guards (digest coverage, ci-log-step wrapping, step ceilings, host-runner shared state).

**Scale/Scope**: about 15 changed or new scripts and libraries, 3 new skills, 1 new workflow, 7 CI jobs gaining a
posting step, 10 docs and wiki pages.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle (constitution 2.12.0) | Status | How |
| --- | --- | --- |
| SDD is not optional (AGENTS.md) | Pass | spec → clarify → plan → tasks before any code; the work is in `scripts/`, `.specify/`, `.claude/skills/`, `.forgejo/` |
| AI Assistant: Clarification | Pass | 5 decisions brought to the user before planning; 4 clarifications recorded |
| Documentation + doc-impact sweep | Pass (in tasks) | the sweep task is generated; changed runbooks and wiki pages are named in research R14 |
| Behavior-descriptive identifiers | Pass | `feature-dir.mjs`, `feature-merged.mjs`, `feature-outcomes.mjs`, `stage-trailer.mjs`; requirement ids only in comments |
| Technology agnosticism in spec | Pass, with a note | the spec names the artifacts that are the contract (form, labels, hooks, CI jobs); how they are built is here |
| TDD (NON-NEGOTIABLE), checkpoint format | Pass (in tasks) | every behaviour gets a RED task with its Verify RED command before its GREEN task; the user approves the test list when reviewing tasks.md, before `/speckit-implement` |
| Test type integrity | Pass | no file under a `tests/integration/` directory mocks the forge; the forge-facing tests here are unit tests with an injected request function, named and placed as unit tests; live behaviour is verified by the quickstart |
| Security | Pass | no new secret; tokens never printed; every emitted line goes through the existing redaction (`renderLine`); write paths keep `assertWriteTargetsOriginRepo`; a hostile issue body is data, never instructions (the hook skills say so) |
| Logging & monitoring | Pass | CI scripts write plain step logs through `ci-log-step.sh` as every CI script does; the audit trail for writes is the forge's issue timeline |
| Nx as the task runner | Pass | CI already runs `node scripts/*.mjs` directly in guardrails; the new CI scripts follow that, and existing Nx test targets only gain report arguments |
| pnpm only | Pass | no install changes |

No violation, so Complexity Tracking stays empty.

**Post-design re-check**: still passes. The two additions found in research (untracking `feature.json`, the gate's
hook registry) reduce risk and add no dependency.

## Project Structure

### Documentation (this feature)

```text
specs/108-proposal-intake/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md
├── contracts/
│   ├── stages.md            # shared with BELAY: stages, transitions, trailer, ready listing
│   ├── backlog-cli.md       # labels, ready, stage, record-tests, validate-form, hooks, gate registration
│   ├── feature-merged.md    # close on merge, [Full Feature]/[Partial Feature], forge-pr refusal
│   ├── outcomes.md          # per-job outcomes from existing runs
│   ├── counting-rule.md     # the eight test kinds
│   └── feature-numbering.md # the branch-script fix
├── checklists/requirements.md
└── tasks.md                 # /speckit-tasks
```

### Source code (repository root)

```text
.forgejo/
├── issue_template/proposal.yaml           # NEW, byte-identical to the master (PR A)
└── workflows/
    ├── feature-merged.yml                 # NEW (PR A)
    ├── guardrails.yml                     # naming + agent-gates: report flags, posting step (PR A)
    └── app-ci.yml                         # 5 jobs: report flags, posting step (PR B)
.specify/
├── extensions.yml                         # 3 new mcm hooks (PR A)
├── feature.json                           # UNTRACKED (PR A)
├── extensions/git/scripts/bash/create-new-feature-branch.sh        # numbering fix (PR A)
├── extensions/git/scripts/powershell/create-new-feature-branch.ps1 # numbering fix (PR A)
└── templates/overrides/tasks-template.md  # conditional count tasks, PR-title rule (PR A)
.claude/skills/
├── speckit-mcm-spec-stage/SKILL.md        # NEW (PR A)
├── speckit-mcm-feature-dir/SKILL.md       # NEW (PR A)
└── forgejo-issues/SKILL.md                # "Proposals" section (PR A)
scripts/
├── backlog.mjs                            # TAXONOMY, ready, stage, record-tests, validate-form (PR A)
├── count-repo-metrics.mjs                 # the counting rule, countTestDeclarations (PR A)
├── check-speckit-overrides.mjs            # EXTENSION_HOOKS, EXTENSION_EDITS, PROJECT_OWNED (PR A)
├── forge-pr.mjs                           # [Full Feature] refusal (PR A)
├── feature-dir.mjs                        # NEW (PR A)
├── feature-merged.mjs                     # NEW (PR A)
├── feature-outcomes.mjs                   # NEW (PR A; app-ci uses it in PR B)
├── feature-outcomes.config.json           # NEW (PR A guardrails entries; PR B app-ci entries)
├── ci-mobile-agent-flows.sh               # one TSV row per flow after the loop (PR B)
├── ci-step-ceilings.tsv                   # rows for the new app-e2e step names (PR B)
└── lib/
    ├── stage-trailer.mjs, proposal-marker.mjs, collect-test-results.mjs   # NEW, from BELAY (PR A)
    ├── feature-locator.mjs                # NEW: merged PR → spec by feature number → proposal (PR A)
    └── test-results/                      # NEW converters: junit, jest-json, playwright-json, libtest-log,
                                           #   node-summary-log, shell-summary-log, maestro-tsv (PR A; used in B)
frontend/mcm-app/playwright.config.ts      # json reporter when E2E_JSON_REPORT is set (PR B)
scripts/__tests__/
├── fixtures/pdlc-contract/{proposal.yaml,proposal-labels.json,SOURCE.md}   # NEW (PR A)
├── fixtures/stage-trailer/{transitions,render,read}.json                  # NEW, from BELAY (PR A)
├── fixtures/test-results/…                # NEW, one per converter (PR A)
└── *.test.mjs                             # new and updated tests (see tasks.md)
docs/                                      # backlog, spec-kit, ci-diagnostics runbooks; MCM-Learnings note
openwiki/                                  # runbooks/backlog, spec-kit, ci-diagnostics refreshed; process/spec-driven-development edited
```

**Structure Decision**: all code goes under existing folders (`scripts/`, `scripts/lib/`, `.specify/`,
`.claude/skills/`, `.forgejo/`). The only new folders are `scripts/lib/test-results/` and three fixture folders under
`scripts/__tests__/fixtures/`.

## Delivery and ordering

Spec order (runbook items 1–10) is kept inside PR A as phases. The outcomes item (6) is split: PR A carries the shared
converters, the posting script and guardrails' two jobs; PR B carries only app-ci.

| PR | Title suffix | Contents | CI it exercises |
| --- | --- | --- | --- |
| A | `[Partial Feature]` | items 1–5, 7–10, the counter, numbering fix, feature.json untrack, guardrails outcomes | guardrails, okf, sast; app-ci path-gated off (no app paths) |
| B | `[Full Feature]` | app-ci outcomes for 5 jobs, `playwright.config.ts`, mobile TSV, ceilings, guard updates | full app-ci incl. app-e2e |

This feature is not from a proposal, so its own merges post nothing; the suffixes still exercise `forge-pr.mjs`'s
refusal on a real PR.

## Risks and how the plan meets them

| Risk | Mitigation |
| --- | --- |
| A guard pinned to today's step layout fails on the new steps | the outcomes contract lists every such guard; each is updated at its premise in the same task as the step |
| The run token cannot write issues | coded fallback to `CI_DIGEST_TOKEN`; the first real close records which, in the ci-diagnostics runbook |
| A cancelled `main` run loses its outcomes | the comment says so when the step runs; the closing comment says a missing outcomes comment means a cancelled or skipped job |
| Counter change shifts the measurement log | method note at the first new column, with both totals for `c514f05b` |
| A Spec Kit or extension upgrade drops the hooks or the numbering fix | `EXTENSION_HOOKS` and `EXTENSION_EDITS` in the gate fail loudly |

## Complexity Tracking

No constitution violations.

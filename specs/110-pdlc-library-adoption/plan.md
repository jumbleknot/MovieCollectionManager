# Implementation Plan: In step with pdlc 0.2.10's shared files, keeping MCM's own rules

**Branch**: `110-pdlc-library-adoption` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/110-pdlc-library-adoption/spec.md`

## Summary

Make the nine files on BELAY's published list (`mcp-servers/pdlc/contract/library-files.json` at BELAY `2c6082e2`) byte-identical in MCM:
- strip MCM's provenance header from `stage-trailer.mjs`, `proposal-marker.mjs` and `collect-test-results.mjs`;
- copy `spec-for-branch.mjs`, `proposal-stage.mjs` and `proposal-test-count.mjs` unchanged;
- keep a copy of the list, guarded by a new test that names any file that drifts.

Then route MCM's callers through the shared libraries.

`backlog.mjs stage` calls `moveProposalStage` through a six-function port over MCM's forge client. An MCM-owned wrapper, `scripts/lib/stage-completion.mjs`, keeps MCM's interrupted-move completion:
- **Old label still there:** the comment call becomes a no-op.
- **No stage label left:** the wrapper adds the target label after the library refuses (research R2).

The other callers:
- **`record-tests`:** calls `postTestCount`, keeping the local counting and printing.
- **Spec lookup:** close-on-merge (`feature-locator.mjs`), the before-plan hook (`feature-dir.mjs`) and the `[Full Feature]` refusal (`forge-pr.mjs`) find the spec with `specForBranch`.
- **Title markers:** matched ignoring case and trailing spaces. An unmarked title still gives a partly merged comment.

Last, the feature 109 pick-up paragraph is reworded so that it no longer contains the literal template placeholder (User Story 4).

## Technical Context

**Language/Version**: Node.js ESM scripts (`scripts/*.mjs`, `scripts/lib/*.mjs`), Markdown skills and runbooks

**Primary Dependencies**: none new. BELAY's libraries import only each other and `node:` built-ins.

**Storage**: N/A (forge issues, comments and labels through the existing forge client)

**Testing**: `node:test` unit and CLI tests in `scripts/__tests__/`, run by the guardrails job that already runs that folder:
- `backlog-stage.test.mjs`, `feature-locator.test.mjs`, `feature-merged.test.mjs`, `feature-dir.test.mjs`, `forge-pr.test.mjs`, `feature-outcomes.test.mjs`, `stage-trailer.test.mjs`, `proposal-marker.test.mjs`, `test-results.test.mjs`, `check-speckit-overrides.test.mjs`, `pdlc-independence.guard.test.mjs`, `proposal-form.guard.test.mjs`;
- new: `pdlc-library-files.guard.test.mjs` and `stage-completion.test.mjs`.

**Target Platform**: the dev container (Claude Code, the Spec Kit hooks) and Forgejo CI (close-on-merge in `feature-merged.yml`)

**Project Type**: development tooling (backlog CLI, Spec Kit hooks, CI scripts)

**Performance Goals**: N/A

**Constraints**:
- Shared files are byte-identical copies, so MCM's own behaviour lives only in MCM files.
- Exit codes are unchanged:
  - `0` ok;
  - `2` usage or refusal;
  - `3` credential, `4` authorisation, `5` transport.
- `record-tests` prints its counts before any forge call, and needs no token when it posts nothing.
- An unmarked title stays partial.
- No new dependency, secret, workflow trigger or CI test run.

**Scale/Scope**:
- 9 shared files: 3 edited, 3 added, 3 already in step.
- 1 new MCM library and 1 manifest fixture.
- 5 callers: `backlog.mjs`, `feature-locator.mjs`, `feature-dir.mjs`, `forge-pr.mjs`, and the two skill/agent paragraphs.
- 2 new test files, 5 changed tests (named in research R9).
- 6 documents.
- The derived wiki pages that `--stale` lists.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle (constitution) | Status | How |
| --- | --- | --- |
| SDD is not optional (AGENTS.md) | Pass | spec → plan → tasks → analyze before any code in `scripts/`. |
| AI Assistant: Clarification | Pass | The user settled all three decisions on 2026-11-30: keep the unmarked-title rule, take BELAY's count wording, and add the 109 wording fix. No open questions. |
| Documentation + doc-impact sweep | Pass (in tasks) | The documents are named in research R10. The sweep and the wiki refresh are tasks. |
| Behaviour-descriptive identifiers | Pass | New names say what they do: `stage-completion.mjs`, `moveProposalStageResumable`, `forgePort`, `specFolderAt({ branch })`. Requirement ids appear only in comments. |
| TDD (NON-NEGOTIABLE) | Pass | Each change starts with a RED test:<br>- the manifest guard fails 3 differs + 3 missing;<br>- the completion unit tests fail with no module;<br>- the missing-label test sees a comment posted;<br>- the lower-case marker test gets `none`;<br>- the placeholder test finds `$ARGUMENTS`. |
| Test type integrity / testing tiers | Pass | All new tests are `node:test` unit or CLI tests over a stubbed forge, or over temporary git repositories. No model-decision test. |
| A guard that fails is updated at the cause (AGENTS.md) | Pass | The five changed tests assert the new premise, and each is named (research R9). No guard is deleted. `featureNumberOf`'s tests move to `specFolderAt`'s new signature. |
| Security | Pass | No new credential path. Access stays in MCM's `connect()`: the token, the origin-repository guard and the write-path assertion. The port only adapts calls. Proposal text is still data. |

No violations; Complexity Tracking is empty.

**Post-design re-check**: unchanged. The design adds one MCM library (`stage-completion.mjs`) and keeps all access in `backlog.mjs`. No new test tier or CI job.

## Project Structure

### Documentation (this feature)

```text
specs/110-pdlc-library-adoption/
├── plan.md              # This file
├── research.md          # Phase 0: decisions R1–R10
├── data-model.md        # Phase 1: manifest entry, stage-move states, lookup result, title marker
├── quickstart.md        # Phase 1: validation commands
├── contracts/
│   └── adapters.md      # The port, the completion wrapper, outputs and exit codes, lookup and marker rules, the guard
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
scripts/lib/stage-trailer.mjs                  # shared: provenance header removed (→ BELAY bytes)
scripts/lib/proposal-marker.mjs                # shared: provenance header removed
scripts/lib/collect-test-results.mjs           # shared: provenance header removed
scripts/lib/spec-for-branch.mjs                # shared: NEW, copied unchanged
scripts/lib/proposal-stage.mjs                 # shared: NEW, copied unchanged
scripts/lib/proposal-test-count.mjs            # shared: NEW, copied unchanged
scripts/lib/stage-completion.mjs               # MCM: NEW, the interrupted-move completion around moveProposalStage
scripts/backlog.mjs                            # stage + record-tests → libraries via forgePort (lazy connect)
scripts/lib/feature-locator.mjs                # specFolderAt({ git, sha, branch }) → specForBranch; titleSuffix case-insensitive; featureNumberOf removed
scripts/feature-dir.mjs                        # branch step → specForBranch
scripts/forge-pr.mjs                           # [Full Feature] refusal → specForBranch + case-insensitive suffix
.claude/skills/speckit-specify/SKILL.md        # pick-up paragraph reworded (no literal placeholder)
.github/agents/speckit.specify.agent.md        # same
scripts/__tests__/fixtures/pdlc-contract/library-files.json   # NEW: copy of BELAY's list at 2c6082e2
scripts/__tests__/fixtures/pdlc-contract/SOURCE.md            # provenance → 2c6082e2, the nine files, keeping in step
scripts/__tests__/pdlc-library-files.guard.test.mjs           # NEW: the nine files match the list
scripts/__tests__/stage-completion.test.mjs                   # NEW: completion cases over a fake port
scripts/__tests__/{backlog-stage,feature-locator,feature-merged,feature-dir,forge-pr,check-speckit-overrides}.test.mjs  # added/named changes
docs/runbooks/backlog.md, docs/runbooks/ci-diagnostics.md, docs/runbooks/spec-kit.md
.claude/skills/speckit-mcm-feature-dir/SKILL.md, .claude/skills/speckit-mcm-spec-stage/SKILL.md (as the sweep finds)
openwiki/** derived pages listed by wiki-refresh --stale
```

**Structure Decision**: The shared code is in `scripts/lib/`, at BELAY's paths. MCM's own behaviour is in MCM files only: `backlog.mjs`, `stage-completion.mjs`, `feature-locator.mjs`, `feature-dir.mjs` and `forge-pr.mjs`. Updating to a new BELAY release is then a copy plus the guard.

## Complexity Tracking

None.

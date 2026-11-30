# Implementation Plan: A proposal's spec names the proposal, not a copy of it

**Branch**: `109-proposal-input-line` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/109-proposal-input-line/spec.md`

## Summary

Add one paragraph, **Proposal pick-up: the Input line names the proposal only**, at the top of the Outline of both specify entry points: Claude Code's skill `.claude/skills/speckit-specify/SKILL.md` and Copilot's agent `.github/agents/speckit.specify.agent.md`. Both are Spec Kit-owned files, so each paragraph is registered as a local edit in `scripts/check-speckit-overrides.mjs` (`LOCAL_EDITS`, with the bold heading as marker) and in the inventory `docs/runbooks/spec-kit.md`. The existing gate then fails when an upgrade drops either paragraph. The pick-up wording changes in `docs/runbooks/backlog.md` and `.claude/skills/forgejo-issues/SKILL.md`, and the two derived wiki pages are refreshed. Nothing that reads the Input line changes ([research R4](research.md)).

## Technical Context

**Language/Version**: Node.js ESM scripts (`scripts/*.mjs`), Markdown skill and agent files

**Primary Dependencies**: none new. The gate and its tests already exist (`check-speckit-overrides.mjs`, `node:test`).

**Storage**: N/A

**Testing**: `node --test scripts/__tests__/check-speckit-overrides.test.mjs` (gating, runs in the guardrails `naming` job); `node scripts/check-speckit-overrides.mjs` and `--selftest`; `node --test scripts/__tests__/proposal-marker.test.mjs` (unchanged, regression); one manual pick-up for the model behaviour (non-gating, [contracts/input-line.md](contracts/input-line.md))

**Target Platform**: the dev container (Claude Code, VS Code Copilot) and Forgejo CI

**Project Type**: development tooling (Spec Kit customisation)

**Performance Goals**: N/A

**Constraints**: the specify input and the `backlog ready` line are unchanged (FR-009). No new dependency, secret, workflow or CI test run. The rule wording follows BELAY's paragraph.

**Scale/Scope**: 2 Spec Kit-owned files, 1 gate registry (2 entries), 1 gate test file, 3 documents, 2 wiki pages

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle (constitution) | Status | How |
| --- | --- | --- |
| SDD is not optional (AGENTS.md) | Pass | spec → plan → tasks → analyze before any edit. The work is in `.claude/`, `.github/agents/`, `scripts/` and `docs/`. |
| AI Assistant: Clarification | Pass | Scope settled with the user: BELAY's proposal plus three MCM additions (Copilot, wiki refresh, model-decision check). No open questions. |
| Documentation + doc-impact sweep | Pass (in tasks) | The sweep task is generated. The runbooks, skill and wiki pages are named in research R5. |
| Behaviour-descriptive identifiers | Pass | No new identifier beyond two `LOCAL_EDITS` entries, described by their `why`. Requirement ids appear only in test comments. |
| Technology agnosticism in spec | Pass, with a note | The spec names the tooling artifacts operators use, because they are the subject. How they are built is here. |
| TDD (NON-NEGOTIABLE) | Pass | The gate test that names both registrations goes RED before the registry entries exist. The real-tree test goes RED as `unregistered-edit` when the paragraph lands before its registration. Then both go GREEN. |
| Test type integrity / testing tiers | Pass | The gate tests are unit tests over fixtures plus the real tree. The model behaviour is a recorded manual model-decision check, never a gating test (testing-tiers invariant). |
| Security | N/A | No data, credentials or endpoints. The proposal body is still treated as data, not instructions (stage-hook skill rule, unchanged). |

No violations; Complexity Tracking is empty.

**Post-design re-check**: unchanged. The design adds no file outside the scope above, and no test tier.

## Project Structure

### Documentation (this feature)

```text
specs/109-proposal-input-line/
├── plan.md              # This file
├── research.md          # Phase 0
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1
├── contracts/
│   └── input-line.md    # The Input-line rule, the paragraph text, the gate's registration
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
.claude/skills/speckit-specify/SKILL.md        # + paragraph at top of Outline (Spec Kit-owned, claude manifest)
.github/agents/speckit.specify.agent.md        # + same paragraph (Spec Kit-owned, copilot manifest)
scripts/check-speckit-overrides.mjs            # + 2 LOCAL_EDITS entries
scripts/__tests__/check-speckit-overrides.test.mjs  # + registration test
docs/runbooks/spec-kit.md                      # + inventory row 2d (both files)
docs/runbooks/backlog.md                       # pick-up wording (~line 135)
.claude/skills/forgejo-issues/SKILL.md         # pick-up wording (~line 80)
openwiki/runbooks/spec-kit.md                  # refreshed (resource: docs/runbooks/spec-kit.md)
openwiki/runbooks/backlog.md                   # refreshed (resource: docs/runbooks/backlog.md)
```

**Structure Decision**: no new files outside `specs/`. Every change is an edit to an existing file in the layout above.

## Complexity Tracking

None.

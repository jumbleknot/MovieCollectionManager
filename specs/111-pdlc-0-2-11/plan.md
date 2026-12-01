# Implementation Plan: In step with pdlc 0.2.11, with MCM's stage wrapper retired

**Branch**: `111-pdlc-0-2-11` | **Date**: 2026-12-01 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/111-pdlc-0-2-11/spec.md`

## Summary

Copy BELAY `c39bcba`'s `proposal-stage.mjs` and `proposal-test-count.mjs`, together with its published list, byte for byte. Then point the provenance note at `c39bcba`.

Make three changes on top:
- `backlog.mjs stage` calls `moveProposalStage` directly. The library now finishes an interrupted move itself and reports `resumed`, which MCM prints with its existing "completed" line. `scripts/lib/stage-completion.mjs` is deleted. Its unit tests move to `scripts/__tests__/proposal-stage.test.mjs`, rewritten against the shared library.
- `record-tests` passes the counts by kind as the library's `detail` line.
- `.specify/extensions/git/git-config.yml` declares `pdlc_numbering_patched: true`. A test guards the key, because reinstalling the extension re-copies that file.

## Technical Context

**Language/Version**: Node.js ESM scripts, YAML config, Markdown runbooks

**Primary Dependencies**: none new

**Storage**: N/A

**Testing**: `node:test` in `scripts/__tests__/`:
- `pdlc-library-files.guard.test.mjs` (the list, plus the new config-key test);
- the new `proposal-stage.test.mjs`, which replaces `stage-completion.test.mjs`;
- `backlog-stage.test.mjs` and `backlog.test.mjs`;
- the regression suites from feature 110.

**Target Platform**: the dev container and Forgejo CI

**Project Type**: development tooling

**Performance Goals**: N/A

**Constraints**:
- Shared files are byte-identical.
- The stage command's outputs and exit codes are unchanged.
- No new dependency, secret, workflow trigger or CI test run.

**Scale/Scope**:
- 2 shared libraries and 1 list fixture;
- 1 file deleted and 1 test file moved;
- `backlog.mjs`, 1 config file, 2 runbooks, 2 wiki pages, `SOURCE.md`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How |
| --- | --- | --- |
| SDD is not optional | Pass | spec → plan → tasks → analyze before any code. |
| AI Assistant: Clarification | Pass | The user decided scope and the `detail` line on 2026-11-30. No open questions. |
| Documentation + doc-impact sweep | Pass (in tasks) | The sweep hits are listed in research R5. |
| TDD (NON-NEGOTIABLE) | Pass | Each change starts RED:<br>- the list guard fails 2 `differs` against the new list;<br>- `proposal-stage.test.mjs` fails case A (second comment) and case B (refused) on the old library;<br>- the baseline-body test fails without the detail paragraph;<br>- the config test fails without the key. |
| Test type integrity | Pass | Unit and CLI tests over in-memory ports, stubbed forges and temporary repos. |
| A guard is updated at the cause | Pass | The wrapper's tests are not deleted. Their premises move to the shared library, with `completed` → `resumed`. The baseline-wording test asserts the new body. |
| Security | Pass | Access is unchanged: `connect()`, lazy `forgePort`. |

No violations. **Post-design re-check**: unchanged.

## Project Structure

```text
specs/111-pdlc-0-2-11/{plan,research,quickstart,tasks}.md, checklists/requirements.md
scripts/lib/proposal-stage.mjs, scripts/lib/proposal-test-count.mjs           # shared: BELAY c39bcba bytes
scripts/lib/stage-completion.mjs                                             # DELETED
scripts/backlog.mjs                                                          # stage → moveProposalStage; record-tests → detail
.specify/extensions/git/git-config.yml                                       # + pdlc_numbering_patched: true
scripts/__tests__/fixtures/pdlc-contract/{library-files.json,SOURCE.md}      # c39bcba
scripts/__tests__/proposal-stage.test.mjs                                    # NEW (from stage-completion.test.mjs)
scripts/__tests__/stage-completion.test.mjs                                  # DELETED (moved)
scripts/__tests__/pdlc-library-files.guard.test.mjs                          # header + config-key test
scripts/__tests__/backlog-stage.test.mjs                                     # baseline body with detail (named change)
docs/runbooks/backlog.md, docs/runbooks/spec-kit.md (row 8)
openwiki/runbooks/{backlog,spec-kit}.md                                      # refreshed
```

**Structure Decision**: no new MCM library. MCM is left with only its adapters: the port, the output and the counting.

## Complexity Tracking

None.

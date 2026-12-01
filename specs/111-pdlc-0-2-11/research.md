# Research: In step with pdlc 0.2.11

Inputs were read on 2026-11-30, through the forge API:
- BELAY `main` at `c39bcba` (the merge of BELAY PR #125, feature 023);
- release `pdlc-v0.2.11`, built from `c39bcba`;
- MCM `main` at `a01b4593`.

## R1. Two files out of step, seven unchanged

**Measured**:
- BELAY's `library-files.json` at `c39bcba` differs from `2c6082e2` in two hashes only:
  - `scripts/lib/proposal-stage.mjs` → `0ae8f3b0…`;
  - `scripts/lib/proposal-test-count.mjs` → `f1603c7a…`.
- BELAY's copies of those two files match the new hashes.
- MCM's other seven files match the list at `c39bcba` (`hashcheck` 9 of 9 on a tree with the two new files).

**Decision**: copy the two libraries and the list unchanged. In `SOURCE.md`, move the commit to `c39bcba` (pdlc 0.2.11, BELAY feature 023), and say that only those two changed. The guard's count stays at nine.

## R2. The library now finishes an interrupted move: retire the wrapper

**Measured, in the diff of `proposal-stage.mjs`**:
- After the four issue guards, `ours` requires the latest trailer to have the same stage, branch **and** spec folder (`latest.spec === spec + '/'`).
- `ours` with no stage label: `from = null`, and the move resumes.
- Otherwise: `stageFromLabels`, then `already`, then `checkTransition`, then `resuming = ours`.
- Both label ids are resolved before any write.
- When resuming, the library makes only the missing removal (if `from` is not null) and the add, and returns `{ status: 'resumed', from }`. No comment is posted.

**Decision**:
- Delete `scripts/lib/stage-completion.mjs`.
- `backlog.mjs stage` calls `moveProposalStage` with `forgePort`, and maps `resumed` to the existing text `move to <stage> completed (the stage comment was already posted)`. The `--json` status is unchanged.
- `ProposalStageRefusal` is imported from `proposal-stage.mjs`.

**Difference from feature 110**: a re-run naming a different spec folder is no longer resumed. The spec's assumption accepts this. A test in `proposal-stage.test.mjs` pins it: with the old label still present it is a fresh move, which posts a comment, and with no stage label it is refused.

**Tests**: `stage-completion.test.mjs` becomes `proposal-stage.test.mjs`:
- the same in-memory port and the same nine cases, now run against `moveProposalStage`, with `completed` → `resumed`;
- plus the spec-folder case.

The existing `backlog-stage.test.mjs` interrupted-move tests pass unchanged, because they re-run with the same `--spec`.

## R3. `detail` puts the per-kind counts back

**Decision**: `record-tests` passes ``detail: `Tests by kind: ${byKind(at)}; counted by \`scripts/count-repo-metrics.mjs\`.` `` The library appends it as the comment's last paragraph.

At close-out the detail is the same line at HEAD. The delta stays in BELAY's sentence.

**Named test change**: the `backlog-stage.test.mjs` "baseline" body assertion becomes ``^Test baseline at <sha7> on branch `108-x`: 3 test declarations\.\n\nTests by kind: <kinds as printed>; counted by `scripts/count-repo-metrics\.mjs`\.$``, where the kinds are taken from the printed first line.

## R4. Declaring the numbering patch

**Measured**:
- `.specify/extensions/git/git-config.yml` is the git extension's configuration. Its header says "Copied to .specify/extensions/git/git-config.yml on install".
- `check-speckit-overrides.mjs` does not hash it; only the two branch scripts are `EXTENSION_EDITS`.
- BELAY's note: pdlc 0.2.11's `check_setup` stops warning `numbered_branches_unscoped` when the key is `true`.

**Decision**:
- Add `pdlc_numbering_patched: true`, with a comment naming feature 108's edit and runbook row 8.
- Because a reinstall of the extension re-copies the file, a test in `pdlc-library-files.guard.test.mjs` asserts the key, and the two scripts' `MCM local edit (feature 108)` lines, together. That way a reinstall that drops either fails.
- Row 8 of `docs/runbooks/spec-kit.md` gains one sentence about the declaration and its guard.

## R5. Doc-impact sweep

Searched with `git grep -n` for `stage-completion`, `moveProposalStageResumable`, `2c6082e2` and `0.2.10`, outside `specs/`.

| Hit | Action |
| --- | --- |
| `docs/runbooks/backlog.md:157-168` (counts paragraph; "Shared code" paragraph naming the wrapper) | Edit: the counts by kind are in the posted comment again, and the library finishes interrupted moves itself. |
| `openwiki/runbooks/backlog.md:125-128` | Refresh with its source. |
| `scripts/__tests__/fixtures/pdlc-contract/SOURCE.md:4,15,36` | Edit (R1). The example of MCM's own file becomes `scripts/backlog.mjs`'s port. |
| `scripts/__tests__/pdlc-library-files.guard.test.mjs:1,5,32` | Edit the header and message: 0.2.11, with no wrapper named. |
| `scripts/backlog.mjs:31,976,992,1008` | Code and comments (R2, R3). |
| `scripts/lib/feature-locator.mjs:3` "pdlc 0.2.10's shared rule" | Still true: `spec-for-branch.mjs` is unchanged in 0.2.11. No change. |
| `docs/runbooks/spec-kit.md:50` (row 8) | Edit (R4). |
| `openwiki/runbooks/spec-kit.md:70` | Refresh with its source. |

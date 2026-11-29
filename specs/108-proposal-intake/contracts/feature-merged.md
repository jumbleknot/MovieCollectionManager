# Contract: close on merge (FR-016 to FR-019, FR-039)

`.forgejo/workflows/feature-merged.yml` → `node scripts/feature-merged.mjs --sha <merge commit>`.

## Workflow

- `on: push` to `main`, and `workflow_dispatch` with a `sha` input (re-run for one merge commit).
- Its own concurrency group per sha, `cancel-in-progress: false` (a later push must not cancel a close).
- `runs-on: ubuntu-latest`, `timeout-minutes: 5`, checkout with `fetch-depth: 2` at the merge commit (the parent is
  needed for the created count).
- **Not** a required check: it is not listed in the branch protection's required contexts, and it runs after the
  merge. It runs no test.
- Steps: checkout, set up Node (constitution pin), the close step, and **Publish failure digest** (`if: always()`,
  `continue-on-error: true`), which `check-ci-digest-coverage.mjs` requires of every job. **No pnpm install**:
  `feature-merged.mjs` and everything it imports (`ci-status.mjs`, `ci-digest-redact.mjs`, `count-repo-metrics.mjs`,
  `scripts/lib/*`) use Node built-ins only (checked 2026-11-29). A guard test fails if one of them gains a package
  import, so the workflow cannot start failing on a missing module.
- Env: `GITHUB_TOKEN: ${{ github.token }}` and `CI_DIGEST_TOKEN: ${{ secrets.CI_DIGEST_TOKEN }}`. The script calls with
  the run token first and repeats a call with `CI_DIGEST_TOKEN` only on 401 or 403 (A4). No new secret.

## Locating the proposal

1. The merged PR: `GET /repos/{o}/{r}/commits/{sha}/pull`; its number, **title** and head branch (from `head.ref`, or
   `head.label` after `forge-pr.mjs` deleted the branch). Fallback when that 404s: the merge commit subject
   `Merge pull request '<title>' (#<n>) from <branch> into main`.
2. The spec folder: the branch's leading feature number `NNN` (`^(\d{3})-`, after stripping any `<type>/` prefix);
   exactly one `specs/NNN-*/spec.md` at the merge commit. None, or two: one log line, exit 0.
3. The proposal: exactly one `Proposal #<n>` on that spec's **Input** line (`scripts/lib/proposal-marker.mjs`). None:
   "not from a proposal", exit 0. Two: a warning, nothing written, exit 0.
4. The issue must be open, carry `type/proposal`, not `status/bot-managed`, and exactly one stage label; otherwise one
   log line, exit 0.

## Full or partial (FR-016, FR-016a)

The PR title's trailing suffix decides:

| Title ends | Action |
| --- | --- |
| `[Full Feature]` | the **closing comment**, then the stage label → `status/merged`, then close |
| `[Partial Feature]` | the **partly merged comment**; stage and state unchanged |
| neither | the partly merged comment, with the missing-suffix sentence; stage and state unchanged |

Closing comment (last line is the stage trailer):

```text
Merged into `main` in <sha7> by pull request #<pr> from branch `<branch>` [Full Feature].

Tests created by this feature: <n> test declarations (<before> at <parent7> → <after> at <sha7>; by kind: nodeTest +a,
jest +b, playwright +c, pytest +d, rust +e, maestro +f, rego +g, shell +h; counted by `scripts/count-repo-metrics.mjs`).

Each CI test job posts its own outcomes for this commit below. A job that posts none was cancelled or did not run.

<!-- pdlc-stage: stage=merged branch=<branch> spec=specs/NNN-slug/ -->
```

A count that cannot be read (the commit or its parent cannot be counted, or the parent is absent) is written
`unknown (<reason>)`, never 0, and the proposal still closes.

Partly merged comment (no stage trailer; its own idempotency marker):

```text
Partly merged: pull request #<pr> from branch `<branch>` merged into `main` in <sha7> [Partial Feature]. The proposal
stays open at <stage> until a pull request titled "… [Full Feature]" merges.

<!-- mcm-partial-merge: sha=<sha> -->
```

With no suffix, the first sentence ends `… merged into main in <sha7>, with neither [Partial Feature] nor
[Full Feature] in its title, so it is treated as partial.`

## Idempotency and failure

- A closing comment containing `stage=merged branch=<branch>` and ` in <sha7> by` already present: not posted again;
  the label swap and close are completed.
- A partly merged marker for that sha already present: nothing posted.
- Exit 1 only when a write it attempted failed ("a re-run is safe"); every do-nothing case is exit 0. It never blocks
  or reverts a merge.

## `[Full Feature]` is only opened when every task is done (FR-016b)

`scripts/forge-pr.mjs open` refuses (exit 1, nothing created) a title ending `[Full Feature]` when the head branch's
spec (by feature number, as above, read from the local working tree) has a `tasks.md` with an unchecked task line
(`- [ ] T…`), naming the first one. Two kinds of unchecked task are allowed, because they cannot be done before the PR
exists:

- the task that opens the PR: its description starts `**Open the PR**`;
- a task marked `(after merge)` anywhere in its first line.

A title without the suffix, `[Partial Feature]`, or a branch with no spec is not checked. The tasks-template override
writes both markers, so every generated `tasks.md` uses them.

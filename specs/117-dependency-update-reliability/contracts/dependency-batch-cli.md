# Contract: `scripts/dependency-batch.mjs` (batch helpers)

These are permanent helpers for clearing a batch by hand (Story 7, FR-019 to FR-022).
`scripts/dependency-automerge.mjs` imports the same exported functions, so a person and the automation
use one implementation.

## Invocation

```text
node scripts/dependency-batch.mjs select-waiting  [--section <name>]... [--branch <renovate/…>]... [--dry-run]
node scripts/dependency-batch.mjs merge-when-green <pr> [--timeout <seconds>] [--dry-run]
node scripts/dependency-batch.mjs wait-for-deploy (--sha <40-hex main sha> | --pr <merged pr>) [--timeout <seconds>]
node scripts/dependency-batch.mjs --help
```

- `--section` takes `rate-limited`, `awaiting-schedule`, `pending-approval`, `pending-status-checks`
  or `open-rebase`. It is read from the live dashboard body, and the checkbox key is taken from the
  body, never from this table (renovate runbook §2).
- Arguments are parsed by `scripts/lib/argv-contract.mjs`. An unknown or misspelled flag exits 2
  and does nothing. A bare call and `--help` print usage and exit 0.
- Credentials come from the environment only, never argv (`check-no-argv-secrets.mjs`):
  `MCM_FORGE_TOKEN` for reads, `MCM_FORGE_ISSUE_TOKEN` for dashboard edits, the origin credential for
  merges (the same as `forge-pr.mjs`), and in CI `DEP_AUTOMERGE_TOKEN` for all three.

## Exit codes (all subcommands)

| code | outcome | meaning |
|---|---|---|
| 0 | `achieved` | the subcommand did what it was asked: ≥1 box ticked, the PR merged, the deploy succeeded |
| 1 | `failed` | it did not: nothing ticked (box absent or already ticked), nothing merged, a required check failed, the deploy failed |
| 2 | `usage` | bad arguments; nothing was done |
| 3 | `auth` | a credential is missing or was refused |
| 4 | `timed-out` | the wait ran out with nothing failed; distinct from success and failure |

The last line of stdout is always `outcome=<achieved|failed|usage|auth|timed-out> reason=<one line>`.
A success with nothing done does not exist: `merge-when-green` that merged nothing exits 1 with
`reason=nothing merged: <why>` (AS 7.1, SC-007).

## Behaviour that the tests pin

- **merge-when-green**: it reads the head sha once, waits on that sha (`ci-status watch
  --required-only`), and then merges with `--expect-head <that sha>` through `forge-pr.mjs merge`'s
  checks. If the head moved, it exits 1 (`reason=head moved`) and does not chase the new commit. It is
  idempotent: a PR that is already merged with the same head exits 0 with
  `reason=already merged <merge sha>` and merges nothing a second time (FR-021).
- **wait-for-deploy**: `--pr` resolves the merge commit. It waits for `ci-status watch` on that sha,
  including the dispatched deploy row. Exit 4 from `ci-status` (deploy failed) maps to 1 here, and
  exit 3 at the timeout maps to 4. It reads ci-status's structured verdict, never log text (AS 7.3).
  If main has moved on, it reports the run for the requested sha and names the newer head
  (edge case: report the run that actually deploys).
- **select-waiting**: for each box it re-reads the body, asserts the box occurs exactly once and is
  unticked, and writes a body with exactly one character changed. If any assertion fails, that box is
  skipped and named. The subcommand exits 1 if no box was ticked.
- **Interruption**: re-running any subcommand after a kill produces no double merge, no double tick,
  and no success it did not achieve.

# Contract: `scripts/dependency-automerge.mjs` and `.forgejo/workflows/dependency-automerge.yml`

## Workflow

- `on: schedule: '*/30 * * * *'` and `workflow_dispatch`, with no `push` and no `pull_request`
  trigger. A scheduled run executes the default branch's copy, so no PR can alter the controller that
  judges it.
- `concurrency: { group: dependency-automerge, cancel-in-progress: false }`.
- One job with Node built-ins only and no `pnpm install`. Secret: `DEP_AUTOMERGE_TOKEN`.
- The final step is `ci-failure-digest.mjs`, as in every workflow. The pass step is stopped after 300 s, below the
  15-minute job limit, so a hung pass still reaches it (item #1321).

## Invocation

```text
node scripts/dependency-automerge.mjs pass [--dry-run]
```

## One pass, in order

1. **Load the policy** (`.forgejo/dependency-automerge-policy.json`) and validate it against
   [dependency-automerge-policy.schema.json](dependency-automerge-policy.schema.json). If it is
   invalid: exit 1 and do nothing else.
2. **Read the ledger.** If the item is closed, exit 0. If it is labelled paused or stopped, post
   `skipped` once per state change and exit 0.
3. **Deploy in flight.** If the main head's app-ci or dispatched deploy is still running, exit 0.
4. **Settle the last merge.** If a `merged` record has no `deploy` record and its deploy has finished,
   record `deploy`. On `failure`, set `automerge/stopped`, report, and exit 1. If stopped is set and
   a deploy on main has since succeeded, clear it.
5. **Recover**, each act at most once per idempotency key ([automerge-ledger.md](automerge-ledger.md)):
   - a red PR whose failure is `not-caused-by-change` and not yet retried for its update set and cause: tick
     `rebase-branch=` and record `retried`;
   - a PR the forge reports not mergeable (a conflict): tick `rebase-branch=` and record `rebased` (at most 3 per update set, then report);
   - a shared failure: record `shared-failure` once; when its context is green on main, tick the
     affected PRs and the waiting dashboard entries, then record `re-requested`. (Amended 2027-01-01, item #1383)
     If the advisory check was failing when the record was opened, green counts only from a main commit newer than
     the record, or once the advisory check passes;
   - (amended 2026-12-19, item #1300) a red eligible PR that no retry covers (its change caused the failure, or its
     one retry is spent), on contexts main does not also fail: record `failed` once per head, naming the failing
     contexts. If main has moved past the PR's merge base, tick `rebase-branch=` once per (PR, main sha) and record
     `rebased` with `cause=main-advanced` and `base=<main sha>`; it counts toward the same cap of 3 per update set.
     Green and pending PRs are never rebased this way, so the ~35-minute `app-e2e` is paid only for a PR that
     cannot merge anyway;
   - (amended 2026-12-20, item #1304) when that `failed` record is written for a PR on the lock-file-maintenance
     entry, also comment on the PR, once per head, with the packages each changed lockfile (pnpm-lock.yaml,
     uv.lock, Cargo.lock) moved between the PR's merge base and its head, ranked direct first, then major, minor,
     patch, added, removed. Its marker `<!-- dep-automerge-lockfile-diff pr=<n> head=<sha> -->` is not a ledger
     trailer. A dry run posts nothing; a read or post failure is logged and never fails the pass;
   - if anything was ticked in this pass, dispatch `renovate.yml` once with `dryRun=false`.
6. **Merge at most one.** From the open PRs, compute eligibility (data-model, "Eligibility verdict")
   and order them by `policy.order`. Take the first one whose required checks all passed on its
   current head (`ci-status status --sha`, exit 0). Lock file maintenance is taken only when no other
   eligible PR is open and green or pending. Merge it with that head as `--expect-head`, through the
   same checks as `forge-pr.mjs merge`, record `merged`, and exit 0. (Amended 2026-12-19, item #1300.) A refused
   attempt records `skipped` with `outcome=merge-refused`, the batch helper's outcome as `cause` and its reason in
   the sentence, once per head: this forge has no job-log API, so the pass log alone cannot be read back.

## Exit codes

`0` normal: nothing to do, waiting, paused, or one act done. `1` an invalid policy, a recorded deploy
failure, or an unexpected error (the failure digest fires). `2` usage. `3` auth.

## Never

- Merge a PR whose required check failed, is missing, or is pending on its current head (FR-030,
  SC-013).
- Merge a major, a cargo `0.x` minor, a PR not authored by `policy.author`, or a PR touching a
  `neverAutomerge` path or a path outside `allowedPaths` (FR-029, FR-032), or a PR whose update table
  carries a `neverPackages` name (amended 2026-12-13: ADR-0002, a Langfuse minor runs prod migrations; then Keycloak
  and Unleash, whose minors migrate their prod databases on startup; amended 2026-12-19, item #1294: only a version
  change is held, so a same-tag digest refresh row is judged by its branch entry like any other).
- Merge two PRs in one pass, or merge while a deploy is in flight.
- Edit `renovate.json`, an allowlist, an exemption or the policy, or close a PR (FR-039).

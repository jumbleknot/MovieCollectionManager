# Contract: the automerge ledger item

The ledger is one backlog item, titled "Dependency automerge ledger" and labelled `status/bot-managed`.
`scripts/dependency-automerge.mjs` writes to it. `scripts/renovate-health.mjs` and people read it.

## State (labels)

| label | set by | meaning |
|---|---|---|
| `automerge/paused` | a person | no automatic merge, retry or tick until a person removes it (FR-035) |
| `automerge/stopped` | the controller, after a failed deploy that followed an automatic merge | no automatic merge until a deploy on main succeeds; the controller then removes it, or a person may (FR-034) |
| item closed | a person | the kill switch: every pass exits immediately |

## Records (comments)

Each automated act posts one comment: a human-readable sentence first, then exactly one trailer line.

```text
<!-- dep-automerge: kind=<kind> pr=<n|-> branch=<renovate/…|-> head=<40-hex|-> updates=<12-hex|-> cause=<id|-> merge=<40-hex|-> outcome=<word|-> run=<id|-> base=<40-hex|-> -->
```

`base` was appended on 2026-12-19 (item #1300); a trailer without it still parses, with `base` empty. Since 2027-01-01
(item #1383) `shared-failure` and `re-requested` records carry it too: main's sha when the record was written.

| kind | when | required fields |
|---|---|---|
| `merged` | an eligible PR was merged | pr, branch, head, merge |
| `deploy` | the deploy for a `merged` record finished | merge, outcome (`success`, `failure` or `not-needed`), run when a cd-deploy run exists |
| `retried` | a not-caused-by-change failure was retried | pr, branch, head, updates, cause |
| `rebased` | a rebase was requested for a conflict, or (item #1300, `cause=main-advanced`, `base` = main's sha) for a red PR main has moved past | pr, branch, head, updates |
| `shared-failure` | a shared failing context was detected | cause (the context name) |
| `re-requested` | a fixed shared cause led to ticks | cause, branch, updates (one comment per branch) |
| `skipped` | a pass did nothing because of paused or stopped (posted at most once per state change, not every pass); or (item #1300) a merge attempt was refused | outcome (`paused`, `stopped`, `protection-unreadable`, or `merge-refused` with pr, branch, head and the refusal outcome as cause) |
| `failed` | (item #1300) an eligible PR is red on its current head and no retry covers it | pr, branch, head, cause (the failing contexts, comma-separated) |

**Amended at implementation (T048, 2026-12-13).** A merge whose tree has nothing deployable (a CI-tooling-only
update, say) gets no cd-deploy run: the cd-dispatch gate publishes "nothing deployable changed" as the
`cd-dispatch / trigger-cd` status instead. That is recorded as `outcome=not-needed` with `run=-`. A failure decided
before any run exists (a red main, or the gate refusing) is `outcome=failure` with `run=-`. Only a `failure` sets
`automerge/stopped`.

## Idempotency key

Before acting, the controller reads every trailer on the item. If the act's key already exists, it
does not act again. This gives retry once (FR-036), no loops (AS 6.6) and safe re-runs (FR-021).

Keys per kind:

- `merged`: `(pr, head)`. A head is merged at most once.
- `deploy`: `(merge)`.
- `retried`: `(pr, branch, updates, cause)`. **Not the head.** A retry regenerates the branch, which
  gives a new head with the same update set, so a head-keyed retry would repeat on every failure. The
  update set is the same after regeneration, so a second failure is not retried. A changed update set
  (new versions) earns one fresh retry.
- `rebased`: `(pr, head)`, capped at 3 per `(pr, updates)`. Each new conflict after a merge gets a
  rebase. A PR still conflicting after 3 rebases is reported and left to a person.
- `shared-failure`: `(cause)`, while the failure lasts.
- `re-requested`: `(cause, branch, updates, base)`, capped at 3 per `(cause, branch, updates)` (amended 2027-01-01,
  item #1383: without `base`, a re-request made before the fix landed blocked the one that would have worked).
- `rebased` with `cause=main-advanced`: `(pr, base)`, inside the same cap.
- `skipped`: once per state change; `merge-refused`: `(pr, head)`.
- `failed`: `(pr, head)`. A new head after a rebase or a fix gets its own record.

`updates` is the first 12 hex digits of the sha256 of the PR body's update rows (package, from, to),
sorted.

## Readers

- `renovate-health.mjs` lists the week's `merged` and `deploy` records and the current labels
  (FR-040), and each open PR whose current head carries a `failed` record (item #1300).
- The Scrum Master reads the item directly. The labels are visible without any tool (FR-033).

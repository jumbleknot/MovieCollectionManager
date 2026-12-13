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
<!-- dep-automerge: kind=<kind> pr=<n|-> branch=<renovate/…|-> head=<40-hex|-> cause=<id|-> merge=<40-hex|-> outcome=<word|-> run=<id|-> -->
```

| kind | when | required fields |
|---|---|---|
| `merged` | an eligible PR was merged | pr, branch, head, merge |
| `deploy` | the deploy for a `merged` record finished | merge, outcome (`success` or `failure`), run |
| `retried` | a not-caused-by-change failure was retried | pr, branch, head, cause |
| `rebased` | a rebase was requested for a conflict | pr, branch, head |
| `shared-failure` | a shared failing context was detected | cause (the context name) |
| `re-requested` | a fixed shared cause led to ticks | cause, plus one `branch` per tick, in one comment per branch |
| `skipped` | a pass did nothing because of paused or stopped (posted at most once per state change, not every pass) | outcome (`paused` or `stopped`) |

## Idempotency key

An automated act is keyed on `(kind, pr or branch, head, cause)`. Before acting, the controller reads
every trailer on the item. If the key already exists, it does not act again. This gives retry once
(FR-036), no loops (AS 6.6) and safe re-runs (FR-021).

## Readers

- `renovate-health.mjs` lists the week's `merged` and `deploy` records and the current labels
  (FR-040).
- The Scrum Master reads the item directly. The labels are visible without any tool (FR-033).

# Contract: controller identity rules (delta to 117's controller contract)

Supersedes the listed parts of
[117 dependency-automerge-controller.md](../../117-dependency-update-reliability/contracts/dependency-automerge-controller.md)
and [117 automerge-ledger.md](../../117-dependency-update-reliability/contracts/automerge-ledger.md). Every
other part of those contracts is unchanged: one pass, its order of steps, exit codes, `--dry-run` and the
ledger keys.

## Step 1: policy (changed)

`policyProblems(policy, schema)` additionally returns:

- `accounts.dependencyBot and accounts.automerge name the same account (<login>)`
- `accounts.dependencyBot and accounts.ciDigest name the same account (<login>)`

As before, any problem means exit 1 and nothing done.

## Step 2: ledger read (changed)

```js
readRecords(comments, { author }) → { records: Record[], ignored: IgnoredRecord[] }
```

- `author` is required. Calling without it throws: nothing may read the ledger unfiltered.
- A comment counts only if `comment.user?.login === author` and it carries a valid trailer.
- A valid trailer from anyone else is pushed to `ignored` as
  `{ source: 'ledger', kind, author, url, at }`. A comment with no valid trailer is in neither list.
- The controller passes `policy.accounts.automerge` and logs
  `ledger: ignored N record(s) not posted by <automerge>: <url> …` when N > 0.
- `ctx.record()` appends the comment it posts as one written by `accounts.automerge`.

## Judging PRs (changed)

- `preCheck`: `pr.user.login !== policy.accounts.dependencyBot` → `{ reason: 'author' }`, as before but from
  the setting. The Renovate marker stays a second check (FR-003). Branch name, footer and table never
  replace the author (FR-004).
- For each bot PR (author passed), the pass computes `nonBotWork` from `io.prCommits(n)` (research R5) and
  reconciles the label `automerge/non-bot-work` on the PR (data-model table). The label is reconciled
  whether or not the PR is eligible, in live passes only. `--dry-run` logs `would add/remove`.
- `io.prCommits(n)` is a new io method: `GET /repos/{o}/{r}/pulls/{n}/commits`, paginated. Each entry is
  `{ sha, author: login|null, committer: login|null }`.
- `io.addPrLabel(n, name)` and `io.removePrLabel(n, name)` are new io methods on the issue-labels endpoints
  of PR `n`, using the issue writer token.

## Step 5: recovery (changed)

- `failureDigest(n, head)` returns `{ digests: string[], ignored: IgnoredRecord[] }`. Only comments with
  `user.login === accounts.ciDigest` reach `digests`. Every other digest-shaped comment for that head goes to
  `ignored` (`source: 'ci-digest'`, plus `pr`).
- A PR with `nonBotWork === true` gets **no** `rebase-branch=` tick: not for a conflict, a retry or a shared
  failure re-request. Log line:
  `#N: carries non-bot work — no rebase, retry or re-request; left to a person`. Shared-failure detection
  still counts the PR (its check is real), and only the tick is withheld.

## Step 6: merge (unchanged)

A PR carrying non-bot work merges under exactly the existing rules when every required check on its
current head passed (FR-018). Eligibility still checks every file the PR changes, the person's commits
included.

## Never (additions)

- Never count a record or digest from an account other than the one named for it.
- Never tick `rebase-branch=` for a PR carrying non-bot work.
- Never label a PR that is not a bot PR.

## Dashboard item (changed)

`DASHBOARD_ITEM` in `dependency-batch.mjs` and `DASHBOARD` in `renovate-health.mjs` are read from
`policy.dashboardItem`. The tick rules (`renovate-dashboard.mjs`) are unchanged.

# Contract: weekly report lines and the Renovate identity preflight

## Weekly dependency report (`scripts/renovate-health.mjs`, posted to item #311)

The report reads the policy once (`accounts`, `ledgerItem`, `dashboardItem`) and gains two sections that
are **always present**. An empty section says so; it is never omitted (AS 2.8).

### Ignored records

```
### Ignored records
Ignored for who posted them this week: 2 (1 ledger record, 1 CI failure digest)
- ledger record `merged` by @someone: <comment url>
- CI failure digest `sast` on #1301 by @someone: <comment url>
```

or exactly `Ignored for who posted them this week: none`.

- Ledger: `readRecords(comments, { author: accounts.automerge }).ignored`, filtered to the report week by
  `at`.
- Digests: comments on `renovate/*` PRs updated in the report week, created in the week, that carry the
  `ci-digest` marker and are not by `accounts.ciDigest`.
- The automerge section's counts use `records` only (FR-012).

### Bot pull requests carrying non-bot work

```
### Bot pull requests carrying non-bot work
- #1302 renovate/patch-and-minor
```

or exactly `Bot pull requests carrying non-bot work: none`. Source: open PRs authored by
`accounts.dependencyBot` that carry the label `automerge/non-bot-work`.

As today, a finding never turns the job red, but a failed read does (item #1123).

## Renovate preflight (`scripts/renovate-verdict.mjs preflight`)

Added after the existing probes, using the same `GET /user` answer:

| Answer | Result |
|---|---|
| `login === policy.accounts.dependencyBot` | pass. The step prints `✓ RENOVATE_TOKEN is <login>, the dependency bot account` |
| any other login | fail: `✗ RENOVATE_TOKEN belongs to <login>, not the dependency bot account <name> (.forgejo/dependency-automerge-policy.json accounts.dependencyBot)` |
| policy unreadable or has no `accounts` | fail, naming the policy file |

Exit 1 on any failure. The Renovate step does not run, so a wrong credential can never report
"nothing to update" (FR-008, SC-010).

# Data model: Dependency bot identity (feature 118)

Nothing here is a database. The state lives in one versioned file (the policy), forge comments and labels,
and the forge's own users. Feature 117's [data model](../117-dependency-update-reliability/data-model.md)
still applies. This page lists only what changes.

## Account settings (in the automerge policy, version 2)

File: `.forgejo/dependency-automerge-policy.json`. Schema:
[contracts/dependency-automerge-policy.schema.json](contracts/dependency-automerge-policy.schema.json).

| Field | Type | Meaning |
|---|---|---|
| `version` | `2` | Bumped from 1: `author` is gone, `accounts` and `dashboardItem` are new |
| `accounts.dependencyBot` | forge login | The only author whose PRs can be eligible, and the only committer whose commits are "bot work" |
| `accounts.automerge` | forge login | The only author whose ledger records count |
| `accounts.ciDigest` | forge login | The only author whose CI failure digests count toward a retry |
| `dashboardItem` | positive integer | The Dependency Dashboard item (#29), which was hard-coded in two scripts before |
| `ledgerItem`, `eligible`, `order`, `allowedPaths`, `neverAutomerge`, `neverPackages`, `majors` | unchanged | As in feature 117 |

**Validation** (schema, then `policyProblems()`, then the guard test on the live file):

- each login matches `^[A-Za-z0-9][A-Za-z0-9_.-]*$`
- `dependencyBot ≠ automerge` (FR-022) and `dependencyBot ≠ ciDigest`
- guard test only: the live `dependencyBot` is not the repository owner parsed from `origin`
- `automerge = ciDigest`, or `ciDigest` = the owner, is allowed (research R4, R12)

## Ledger record (changed: who it counts from)

Same trailer format as [117's automerge-ledger contract](../117-dependency-update-reliability/contracts/automerge-ledger.md).
New rule: a comment is a **record** only when `comment.user.login === accounts.automerge`. A comment carrying
a valid trailer from anyone else is an **ignored record**.

## CI failure digest (changed: who it counts from)

Same marker (`<!-- ci-digest:job=… -->`) and parsing (`parseDigest`). New rule: a digest is **usable** only
when `comment.user.login === accounts.ciDigest`. Anything else is an **ignored record** (kind `ci-digest`).

## Ignored record (new, derived, never stored)

| Field | Source |
|---|---|
| `source` | `ledger` or `ci-digest` |
| `kind` | the trailer's `kind`, or the digest's `job` |
| `author` | `comment.user.login` |
| `url` | `comment.html_url` |
| `at` | `comment.created_at` (the weekly report filters by its week) |
| `pr` | for a digest: the PR number it was posted on |

The controller logs ignored records in its pass output. The weekly report counts and links those from its
week.

## Bot PR (changed: identity) and non-bot work (new, derived each pass)

A **bot PR** is an open PR whose head is `renovate/*` and whose `user.login === accounts.dependencyBot`, with
Renovate's marker (FR-002, FR-003). Footer, branch and table no longer stand in for the author.

**Carries non-bot work** is computed fresh each pass from `GET /pulls/{n}/commits` (research R5):

```
nonBot(commit) = commit.author?.login !== dependencyBot || commit.committer?.login !== dependencyBot
carriesNonBotWork(pr) = commits(pr).some(nonBot)
```

**Non-bot-work label** `automerge/non-bot-work`: a projection of that value onto the PR.

| Branch state | Label present | Controller act |
|---|---|---|
| non-bot commits | no | add the label, log it |
| non-bot commits | yes | none |
| no non-bot commits | yes | remove the label, log it (AS 3.6) |
| no non-bot commits | no | none |

Effects while it carries non-bot work: no `rebase-branch=` tick for a conflict, a retry or a re-request
(research R6). Merging is unchanged (FR-018).

## State transitions: the switchover (owner-run, FR-010, FR-027)

```
owner-is-bot ──(open bot PRs merged/closed, leftover renovate/* branches gone)──► queue-empty
queue-empty ──(account + token + secret, policy v2 merged)──► bot-account-live
bot-account-live ──(live scheduled run moves a branch; a dashboard tick completes)──► delivered
```

The order of the secret swap and the policy merge is free. Either half alone fails safe (research R7).

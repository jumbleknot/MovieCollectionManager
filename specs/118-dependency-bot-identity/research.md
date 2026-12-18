# Research: Dependency bot identity (feature 118)

Measured 2026-12-13 against the live forge (Forgejo 15.0.3, gitea-API 1.22) with the read token, and against
the source of the pinned Renovate (`.forgejo/renovate-version` = 45.25.0, read from the local npx cache).
Each decision states what was measured and what was only read.

## Measured baseline

| Fact | Value | How |
|---|---|---|
| Author of every Renovate PR and commit | `jumbleknot` (the owner), git identity `jumbleknot <steve@jumbleknot.net>` | `git log origin/main`; a hand commit by the owner uses the **same email** |
| Ledger item #1253 | open, label `status/bot-managed`, **0 comments** | `GET /issues/1253` |
| Dependency Dashboard #29 author | `jumbleknot` (id 1) | `GET /issues/29` |
| Open `renovate/*` PRs | **none** | `GET /pulls?state=open` |
| Remote `renovate/*` branches | **none** | `git branch -r` after fetch |
| Author of CI failure digests (31 on the last 40 PRs) | `jumbleknot`: `CI_DIGEST_TOKEN` is an owner-account token | comments carrying `<!-- ci-digest:job=… -->` |
| Author of the weekly report comments on #311 | `jumbleknot` (same `CI_DIGEST_TOKEN`) | `GET /issues/311/comments` |
| Collaborators | `mcm-automerge` only | `GET /collaborators` |
| `main` protection | push whitelist `[jumbleknot]`, status checks on | `GET /branch_protections` |

## R1. Where the three accounts are named

- **Decision**: one `accounts` object in `.forgejo/dependency-automerge-policy.json`, holding
  `dependencyBot`, `automerge` and `ciDigest`. It replaces the single `author` field. The policy's `version`
  becomes `2`. The weekly report and the Renovate preflight read the same file, so each name exists in one
  place (FR-021, SC-008).
- **Rationale**: the policy is already the controller's single source of truth and already sits in its own
  `neverAutomerge` list, so only a person-merged PR can change who counts as whom. The weekly report already
  reads this file for `ledgerItem`.
- **Alternatives**: Actions variables (`vars.DEP_BOT_LOGIN`). Rejected because they are not versioned or
  reviewed, the controller would need them injected into every consumer, and a dev-container run could not
  see them. Separate settings files were rejected because they create two places to change.

## R2. How each account's own identity is known at runtime

- **Decision**: the controller does **not** ask the forge "who am I"; it compares authors against the
  configured names. The one runtime identity check is in the Renovate preflight (R7).
- **Rationale**: the controller holds `DEP_AUTOMERGE_TOKEN`. Reading `GET /user` would prove only that the
  token belongs to whoever it belongs to. Comparing a record's author with the configured
  `accounts.automerge` is the rule the spec asks for, and it can be tested without a forge.
- **Alternative**: derive `automerge` from `GET /user` on each pass. Rejected: it would make the rule "trust
  whoever holds this token" and remove the setting FR-021 requires.

## R3. Ledger records are trusted by author

- **Decision**: `readRecords(comments, { author })` keeps a comment's record only when
  `comment.user.login === author`. It also returns the comments it ignored as
  `{ id, url, author, kind }`: a valid trailer posted by anyone else. The controller passes
  `accounts.automerge`. The weekly report calls the same function, so FR-011 and FR-012 share one
  implementation.
- **Quoted copies** (AS 2.4): a quote by a person carries that person's login, so it is ignored. The
  automation itself never quotes. No extra "trailer must be the last line" rule is needed.
- **Pre-feature records**: the ledger has 0 comments today (measured), so no historic record changes meaning.
- **Rationale**: the comment API returns `user.login` for every comment. A fail-closed filter is one line, and
  each case in SC-003 (merged, retried, deploy outcome, quoted) is one unit case.

## R4. CI failure digests are trusted by author

- **Decision**: `failureDigest(n, head)` keeps only comments whose `user.login === accounts.ciDigest`. The
  ignored ones go back to the pass so they can be logged, and to the weekly report.
- **Measured consequence**: `ci-failure-digest.mjs` falls back to Forgejo's per-run token when
  `CI_DIGEST_TOKEN` is empty (its "degraded channel"). A digest posted that way is authored by the forge's
  Actions identity, not `ciDigest`, so it is **ignored**. The verdict then becomes caused-by-change and
  nothing is retried. That is the safe direction (FR-036 of feature 117).
- **Known limit, recorded and not fixed here**: `ciDigest` is the **owner's account** today (measured). A
  digest quoted by the owner would still count. To matter, such a copy would have to name the PR's current
  head commit **and** match a measured failure signature, and the worst it can do is one retry. Giving
  digests a dedicated account would change another bot's access, which the spec excludes. It becomes a
  backlog follow-up item: filed by task T038 as item #1260.

## R5. Detecting non-bot work on a bot PR

- **Decision**: one `GET /pulls/{n}/commits` per open bot PR per pass. The PR carries non-bot work when any
  commit has `author?.login !== accounts.dependencyBot` **or** `committer?.login !== accounts.dependencyBot`.
  A commit whose email maps to no forge account (`author: null`) counts as non-bot. The rule fails closed.
- **Consequence for any bot that commits (item #1283, from BELAY's first live window)**: because an unmapped email
  is non-bot, a bot must commit with the email the forge holds for its account. Renovate does this by default
  (`gitAuthor` from `GET /user`; never set `gitAuthor`). Any other script that commits as a bot sets `user.email`
  from `GET /user` called with that bot's token. BELAY's security heal committed as `<bot>@noreply.invalid`, so its
  own PR was labelled non-bot work and the heal refused to update it. Check: every `author.login` and
  `committer.login` in `GET /pulls/{n}/commits` on a bot PR is the bot's login.
- **Rationale, measured from Renovate 45.25.0 source** (`util/git/index.js` `isBranchModified`): Renovate
  treats a branch as modified when any commit between base and branch has an author **or committer** email
  that is not its `gitAuthor`. The forge maps email to login the same way, so the controller's view matches
  Renovate's own. Checking the committer catches a person who rebases or cherry-picks bot commits.
- **Why this cannot work today**: the bot's git identity is the owner's email, so an owner's fix is
  indistinguishable from a bot commit, to Renovate as well. This feature's account switch is what makes it
  detectable. Renovate's gitea platform sets `gitAuthor` from `GET /user` (`full_name <email>`), so the new
  account's primary email must be its own and must not be the owner's (an owner step).
- **Alternatives**: compare git emails with a configured bot email. Rejected because it is a second setting
  for the same account. Ask Renovate (PR body edited markers). Rejected because they are not stable and
  appear only after Renovate runs.

## R6. Does a requested rebase discard a person's commits? (spec assumption, measured)

- **Finding, from Renovate 45.25.0 source** (`workers/repository/update/branch/index.js`): on a modified
  branch Renovate returns `pr-edited` and leaves the branch alone, **unless** `rebaseRequested` or a
  dashboard check is set. Ticking `rebase-branch=` sets exactly that, and Renovate then regenerates the
  branch from main, which **drops** the non-bot commits. So FR-017's risk is real.
- **Decision**: a PR carrying non-bot work gets **no** `rebase-branch=` tick of any kind from the controller.
  This covers the conflict rebase (FR-017), the not-caused-by-change retry and the shared-failure
  re-request, because all three are the same rebuild. Each is logged as "carries non-bot work: left to a
  person".
- **Scope**: the spec originally named only the rebase. Retry and re-request are the same rebuild, so
  SC-006 ("never discarded by an automatic rebase") could not hold without them. FR-017 was amended at
  `/speckit-analyze` (2026-12-13) to cover "any other rebuild of the branch (such as a retry)". Merging is
  unaffected (FR-018).
- **Live confirmation**: quickstart V6 pushes a commit to a bot PR under the new account and checks that the
  next scheduled Renovate run reports it as edited and leaves it in place.

## R7. The bot's credential: identity and loud failure

- **Decision**: extend `renovate-verdict.mjs preflight` (item #1125, already run before Renovate) with one
  identity probe. `GET /user` must answer with `login === accounts.dependencyBot`. Otherwise the step fails
  with `RENOVATE_TOKEN belongs to <login>, not the dependency bot account <name>`. The existing empty, 401
  and 403 probes already name the credential (FR-008, SC-010).
- **Rationale**: this also enforces FR-010 at runtime. If the secret is still the owner's token after the
  policy changes, Renovate does not run as the owner. It fails before creating anything.
- **Switchover ordering is safe either way**: if the policy changes before the secret, the preflight fails
  loudly and nothing is proposed. If the secret changes before the policy, the new account's PRs fail
  `author` and are not merged. Neither order merges anything it should not.

## R8. The Dependency Dashboard after the switch

- **Finding, from Renovate 45.25.0 source** (gitea `findIssue` / `fetchIssueList`): the dashboard is found
  by **title among all issues, with no creator filter**. The new account will therefore keep rewriting #29.
  It needs only write:issue and collaborator Write, which it will have. #29 stays authored by `jumbleknot`,
  and that does not matter, because the dashboard is a write target and not a trust input.
- **Decision**: keep #29, and move its number from two hard-codings (`DASHBOARD_ITEM` in
  `dependency-batch.mjs` and `DASHBOARD` in `renovate-health.mjs`) to `dashboardItem` in the policy. It sits
  beside `ledgerItem`, so a move to BELAY or a new dashboard is a settings change (FR-026). Ticking is done by
  `mcm-automerge`, a Write collaborator, and can edit any issue's body (AS 1.6, FR-009).
- **Live confirmation**: SC-012's dashboard request (quickstart V5).
- **Alternative**: discover the dashboard by title on each pass. Rejected as more moving parts for a number
  that has not changed since the dashboard was created.

## R9. Bot account shape and permissions

- **Decision (owner steps, FR-027)**: a forge user (proposed name `mcm-renovate`, the setting's value) with
  the admin **restricted** flag and its own primary email. It is added as a **Write** collaborator on
  `jumbleknot/mcm` only and is **not** added to `main`'s push whitelist (today that list is
  `[jumbleknot]`, measured). It gets one token with `read:user`, `read:organization`, `write:repository` and
  `write:issue`, stored as the Actions secret `RENOVATE_TOKEN`, replacing the owner's token.
- **Restricted flag**: on this forge a restricted user sees only repositories it is explicitly given, which
  is what "write access to this repository only" needs (FR-005, SC-009). Confirmed by inspection in
  quickstart V2.
- **Repository-side guard**: a guard test pins the push whitelist premise from the policy. `dependencyBot`
  must not be the repository owner. The live whitelist is checked by inspection (V2), because a unit test
  cannot read branch protection.
- **CI on the bot's PRs**: whether Forgejo runs pull-request workflows for a restricted collaborator without
  approval was not measured, because the account does not exist yet. Quickstart V4 checks that the first bot
  PR's `guardrails` and `app-ci` start on their own. If they wait for approval, that is a stop-and-ask, not a
  workaround.

## R10. The non-bot-work label

- **Decision**: label `automerge/non-bot-work`, in the existing `automerge/*` family, created by
  `node scripts/backlog.mjs setup-labels` like `automerge/paused` and `automerge/stopped`. The controller
  adds or removes it on the **PR** through `POST/DELETE /issues/{n}/labels` with `DEP_AUTOMERGE_TOKEN`,
  which already has write:issue. A label that does not exist is an error, as for the ledger labels today.
- **Reconciled each pass** (FR-016): desired = (non-bot commits present). Add it if missing, remove it if
  stale. A hand removal is undone at the next pass. Each change is logged, and it is idempotent without a
  ledger record because the label is the state.
- **Scope**: only open `renovate/*` PRs authored by `dependencyBot`. A PR from another author is never the
  bot's (FR-004), so it is never labelled.

## R11. The weekly dependency report

- **Decision**: `renovate-health.mjs` (the weekly dependency report, item #311) gains two always-present
  lines:
  1. **Ignored records**: the count of ledger records and CI failure digests ignored for their author during
     the report week, each linked, or "none ignored this week" (FR-014, AS 2.7, AS 2.8). Ledger: from
     `readRecords(…, { author })`'s ignored list, filtered to the week. Digests: digest comments on
     `renovate/*` PRs updated in the week, posted in the week, by anyone but `accounts.ciDigest`.
  2. **Bot PRs carrying non-bot work**: the open bot PRs carrying `automerge/non-bot-work`, linked, or
     "none" (FR-020).
- The automerge section already computed from the ledger uses the author-filtered records (FR-012, AS 2.5).

## R12. The configuration check

- **Decision**: `policyProblems()` in the controller and the policy guard test both reject
  `accounts.dependencyBot === accounts.automerge` (FR-022). They also reject `dependencyBot === ciDigest`,
  because the bot could otherwise post digests that earn retries. The guard test also rejects the live
  policy's `dependencyBot` being the repository owner (`jumbleknot`), which turns the old premise into its
  negation (FR-024, FR-010). The controller refuses an invalid policy before any act, as it does today, and
  exits 1.
- **Owner as `ciDigest`** stays allowed (R4).

## R13. Guards that hold the old premise (FR-024) and the doc sweep (FR-025, FR-026)

Known hits. The full doc-impact sweep runs at `/speckit-tasks`.

- `scripts/__tests__/dependency-automerge-policy.guard.test.mjs`: `author` is a login, and `{ …policy,
  author: '' }` is invalid. This becomes `accounts.*`, with the distinctness and not-the-owner cases.
- `scripts/__tests__/dependency-automerge.test.mjs`: the `author` fixture becomes `accounts`. The existing
  "opened by a-person" case stays, and an "owner look-alike" case is added (AS 1.2).
- `scripts/schemas/dependency-automerge-policy.schema.json` and the contract copy under
  `specs/117-…/contracts/`. The 117 copy stays as history, and 118's contract supersedes it.
- `.forgejo/workflows/renovate.yml` header: the PAT is described as the owner's `renovate` PAT with six
  scopes, and becomes the bot account's token with four. Check `renovate-workflow.guard.test.mjs` for any
  assertion on that text.
- `.forgejo/workflows/dependency-automerge.yml` header: add the three-account sentence.
- `docs/runbooks/renovate.md`: the three accounts, the label, rotation, and §2's "which credential does what".
  Its wiki summary `openwiki/runbooks/renovate.md` is refreshed in the same PR (V17).
- `docs/runbooks/Server-Setup-Runbook.md` §6.5 (the token inventory, "the project's record of long-lived
  credentials") and §15.3: `RENOVATE_TOKEN` now belongs to `mcm-renovate`. Plus the wiki page citing it.
- `scripts/backlog.mjs` line 585 ("Renovate owns item #29"): the wording stays true. The label list gains
  `automerge/non-bot-work`.

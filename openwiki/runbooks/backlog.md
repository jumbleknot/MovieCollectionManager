---
type: Runbook
title: The agent-driven backlog (Forgejo Issues)
description: How the MCM backlog lives in the repository's own Forgejo tracker and is worked by the coding assistant through scripts/backlog.mjs — the credential bounded server-side by its scope (issues only) and, for this tool, by a client-side guard on which repository it writes, the measured API traps that make a filter fail open, and why a present status/blocked label wins over the dependency graph.
resource: docs/runbooks/backlog.md
resource-sha256: 4d9ec8d10c2416d1ce0307a698fdff4baf962f1411988518f9dcc5b3921953e5
tags: [backlog, forgejo, issues, tooling, runbook]
generated: { by: "openwiki/0.9.0", at: "2026-11-14T15:19:42.527Z" }
timestamp: 2026-12-01T00:04:40.950Z
---

# The agent-driven backlog (Forgejo Issues)

The backlog is the repository's own Forgejo issue tracker. The operator works it in the web UI; the
coding assistant works it with `scripts/backlog.mjs` from inside the dev container. There is no second
source of truth — `tasks.md` stays the *in-feature* decomposition, the tracker is the *cross-feature*
backlog, and a backlog item is an **input** to `/speckit-specify` rather than a replacement for it. That
is not a mandatory gateway: small `type/chore` and small `type/bug` items may be implemented directly
where the SDD gate permits, and only anything larger is marked `status/needs-spec` and sent through the
full spec → plan → tasks lifecycle.

No backlog operation produces a commit, branch, pull request or CI run: issue changes are HTTP calls, so
a one-line backlog edit costs nothing. Sixteen labels (`type/*`, `priority/*`, `status/*`, six of them for
proposals, added by feature 108) carry the machine-readable state; milestones map to feature directories (`NNN-slug`); an unmilestoned item is the
free backlog, which is the normal case.

The assistant is not the only writer. The operator files items in the web UI, and one in-repo script —
the prod backup alert, which opens or comments on a single item titled `Prod backup: failed or stale`
and carries its own issues-scoped credential on the prod host — writes items directly, with no guard of
the kind described below (see [the server setup runbook](./server-setup.md)).

## The item lifecycle, and the one transition that traps

```mermaid
stateDiagram-v2
    [*] --> Open: create
    Open --> Closed: close, once the acceptance criteria are verified
    Open --> HeldByDependency: record a blocking edge
    HeldByDependency --> Open: blocker closed, or the edge removed
    HeldByDependency --> HeldByDependency: close attempt refused 412, item stays open
    Closed --> Open: reopen
```

Open, blocked and closed backlog state, and the closure rule the forge enforces server-side. Closing is
not its own verb — it is a state change on `update`, and the tooling's interface is the exit code rather
than the wording of the refusal.

## How `ready` decides

```mermaid
flowchart TD
    A["list open items, one page of at most 50 rows"] --> B{"bot-managed label present?"}
    B -- yes --> X["excluded from ready"]
    B -- no --> P{"draft, spec-in-progress or in-engineering proposal?"}
    P -- yes --> X2["excluded, counted per reason"]
    P -- no --> C{"blocked label present?"}
    C -- yes --> Y["excluded, no graph call, no warning"]
    C -- no --> D["fetch blockers for the survivors, concurrency 4"]
    D --> E{"any blocker still open?"}
    E -- yes --> W["excluded, with a warning naming the item"]
    E -- no --> R["ready, ordered by priority then item number"]
```

Ready-work selection: the label is a pre-filter that wins when it is present, and the dependency graph is
consulted only for the items that survive it. A ready proposal is listed with its `/speckit-specify` pick-up line
(run with the proposal's body; only `Proposal #<n>: <title>` becomes the spec's Input line, and the body stays on the
proposal), and a ready-to-plan one with the branch and spec from its latest stage trailer; for a backlog with no proposals the
rows are exactly what they were before feature 108.

## Gotchas

- **Two bounds, of different strength.** The token's **scope** is the server-side bound on *what* it can
  do: `write:issue` + `read:repository` — no push, no packages, no admin. *Which repository* it writes to
  is bounded only client-side, and only inside `scripts/backlog.mjs`: any other client holding the token
  (curl, another script — the prod backup alert above is one) can write issues in any repository on the
  account. `MCM_FORGE_ISSUE_TOKEN` carries `write:issue` + `read:repository` and is deliberately not
  restricted to this repository. Every write therefore asserts that its target owner/repo matches the
  origin remote and refuses otherwise — checked once against any `--repo` value and again at the request
  boundary, so a mis-built path cannot slip through. Comparing the derived slug against itself would be a
  tautology that protects nothing; the guard only means something against a target that came from
  elsewhere. The credential channels themselves — host `setx`, the `${localEnv}` passthrough, and the
  no-clear-text rule that governs them — belong to
  [the secrets-management posture](../invariants/secrets-management.md) and
  [the dev container](./devcontainer.md); nothing about them is restated here.
- **Reads prefer the write credential, on purpose.** The write token is used for reads whenever it is
  present, and the read-only fallback exists only for its absence — falling back on every read would keep
  the tool working while the write credential is broken, hiding the breakage until the first write. With
  it absent or whitespace-only, reads still succeed, every write exits 3 naming the variable, the remedy
  and the read-only consequence, and the container still starts. The two tokens stay separate so widening
  one cannot silently upgrade the diagnostics path to write capability: see
  [CI self-serve diagnostics](./ci-diagnostics.md).
- **`permissions` in the repository payload is NOT a scope check.** It reports what the owning *account*
  may do with the repository, not what the token may do — an item-write-only token on an admin account
  reports `admin: true` and still cannot push a commit. No endpoint the token can reach reports its own
  scopes (`/user` → 403, no `read:user`), so the scope split is proven behaviourally: the write sequence
  succeeds under the write token and the same four write verbs return 403 under `MCM_FORGE_TOKEN`. That
  negative half is the only check that the read-only diagnostics token has not been widened.
- **A bare 401/403 is never surfaced.** The endpoint family is mapped to the permission it actually needs
  (`write:issue` for issues, labels and milestones; `read:repository` for `issue_config`), and the message
  names both the token used and the permission missing, states that this is granular scope rather than
  expiry — the same credential can return 200 on another endpoint in the same second — and says that
  nothing was retried and nothing was downgraded. Exit 4. A bare status code is indistinguishable from an
  expired credential, and this project has already paid once for that ambiguity.
- **An unknown label name in a filter is silently ignored and returns the UNFILTERED set** — a typo reads
  as "matched everything". The tooling resolves every label and milestone name against the repository
  first and refuses an unknown one locally. With a real label the filter is correct and fails closed, and
  multiple label values are AND, not OR (measured 2026-08-08).
- **`q` fails closed while `labels` fails open**, and that inconsistency is what makes a label typo easy
  to **trust wrongly**: in the same measured run `q=zzz-nonexistent` returned 0 rows because `q` *is* honoured
  server-side, while `labels=no-such-label` returned the whole repository. Resolving the name locally,
  rather than re-filtering after the fetch, is the only form that surfaces the typo instead of masking it.
- **Pull requests are issues internally**, so a listing without `type=issues` returns them too — 143 rows
  where 1 was correct on this repository. Numbers also share ONE sequence, which is why prose says
  "item #N" and why merge-time `closes #N` auto-closing is deliberately not used: a mistyped number could
  close an unrelated item. The one thing CI closes is a **proposal**, and only through `feature-merged.yml` when a
  `[Full Feature]` PR whose spec names it merges — never by a number in a commit message.
- **A proposal is a `type/proposal` issue that moves through stage labels, one at a time** (draft →
  `status/needs-spec` ready → spec in progress → ready to plan → in engineering → merged). `backlog.mjs stage`
  (run by the mandatory Spec Kit hooks) posts its stage-trailer comment *before* swapping the one stage label, so a
  failure between the two is completed by a re-run instead of doubled; a move outside the stage table is refused,
  writing nothing, as is a repository missing a stage label. A `[Partial Feature]` or unsuffixed merge only comments
  (suffixes match in any letter case; unsuffixed staying partial is MCM's rule, not BELAY's). Everything works without
  BELAY's `pdlc` tool, and the six proposal labels and the proposal form are its master contract copied unchanged —
  except `status/bot-managed`, which keeps MCM's own colour and description.
- **`stage` and `record-tests` decide with BELAY's shared libraries, copied unchanged** (`proposal-stage.mjs`,
  `proposal-test-count.mjs`; pdlc 0.2.11), which also finish a move interrupted between its comment and its label swap
  without a second comment; MCM adds only the forge port, the output and the counting. The posted count comment ends
  with the counts by kind, the same breakdown as the printed line.
- **A page caps at 50 rows** (default 30), and totals come from `x-total-count`, never from the row count.
- **`ready` answers from at most one page of open items, and says so when it did.** Without that notice the
  genuinely highest-priority item could lie outside the window — and "what should I work on next" is
  exactly the question where a silently partial answer is worse than no answer.
- **`list` defaults to `--state open`**, so an item that "vanished" from a listing is usually the default
  filter rather than a deletion.
- **Closing a blocked item fails with 412** `cannot close this issue because it still has open
  dependencies`, and the tooling surfaces that distinctly from other failures. **The dependency endpoint
  needs `{owner, repo, index}`** — a bare `{index}` answers 404 `IsErrRepoNotExist`, naming the repository
  rather than the missing fields. A dependency cycle is refused before the call, because every item in one
  becomes permanently uncloseable.
- **A blocking edge is directed, and both directions are readable.** `dep N --blocked-by M` and
  `dep M --blocks N` record the same edge from either end, and `show` prints `blocked by` and `blocks`
  separately — so "what is waiting on this item" is answerable without walking the graph by hand.
- **`status/blocked` is a hint in principle, but a PRESENT label wins in `ready`.** The graph is fetched
  only for the items that survive the label pre-filter, so for a labelled item it is never consulted and
  the label alone decides: a **stale** `status/blocked` label silently hides an item and prints **no
  warning at all**. The graph decides only for unlabelled items, and that is the single case the tool
  warns about — an unlabelled item with an open blocker. When an item unexpectedly vanishes from `ready`,
  look for a leftover label with `list --label status/blocked`. The label is never silently corrected,
  because a label quietly diverging from the graph is how the state forks.
- **`status/needs-spec` is the bridge into the SDD lifecycle.** It means the item is too large to implement
  directly and needs `specs/NNN-*/` spec → plan → tasks first; applying the label *is* the instruction, not
  a prelude to starting to code. See [spec-driven development](../process/spec-driven-development.md).
- **The task fan-out is the one caller that writes many items in a session.** `/speckit-taskstoissues`
  files one item per task, encodes the task ordering as blocking edges, and needs `setup-milestone` first —
  but it is optional by design, because `tasks.md` remains the authoritative in-feature decomposition and a
  70-task feature becomes 70 items in a shared tracker. The primary flow runs the other way: items feed
  `/speckit-specify`.
- **A milestone must exist before it can be used**, which is why `setup-milestone NNN-slug` is what makes
  `create --milestone` usable at all — an unknown milestone name is refused locally, for the same reason a
  label is. Both setup commands are idempotent and never re-create an entry that already exists, so a
  colour or description the operator adjusted in the web UI is left alone rather than reverted. No
  milestone is not an error; it is the free backlog, and the normal case.
- **The issue forms only take effect from the default branch** (the item form and, since feature 108, the
  proposal form), so `validate-form` names a form that is only in the working tree as not yet on the default branch
  — expected, not broken.
- **`validate-form` decides from the ENUMERATED templates, not from the validator.**
  `issue_config/validate` answers `{"valid": true}` on a repository with zero forms — it validates the issue
  *config*, not the YAML — so treating it as a form parser would have reported a healthy form on a
  repository that has none, the same fail-open shape as the label filter. The real assertion is that
  `issue_templates` enumerates the form, printed with the ids of the fields that actually collect input, so
  a silently dropped section is visible too.
- **The item form fixes four sections** — context, acceptance criteria, affected components,
  discovered-during — plus type and priority dropdowns, so an operator-filed item and an assistant-filed
  item are structurally identical and neither has to guess at the other's intent.
- **Projects boards have no API in this build**, so board columns are invisible to the assistant. Labels
  are the shared truth; treating the board as authoritative silently forks the state.
- **Item #29 is Renovate's Dependency Dashboard** and carries `status/bot-managed` — never edited, closed
  or swept, because Renovate rewrites its body on its own schedule. Bulk operations generally need an
  explicit operator instruction: item history lives in the forge's database, not in git, so there is no
  `git revert` for a mass close.
- **No command accepts a set of item numbers.** One item per invocation, by design, so a mass edit is a
  deliberate sequence rather than one flag away — the procedural half of "no bulk operations without an
  explicit instruction".
- **Bodies and comments come from a file or stdin only, never argv.** There is deliberately no
  `--body "text"` flag, because argv is visible in shell history and in a process listing. An empty body is
  refused — an item with no context is not a backlog item — and anything over the 64 KB cap is refused
  rather than truncated.
- **A concurrent edit is reported, not overwritten.** If the item's timestamp moved on the forge between the
  read and the write, the divergence is printed with both values and the write is aborted, so the
  operator's newer intent is never discarded. The check is skipped when this invocation has already written
  labels itself, because its own write moves the timestamp.
- **A duplicate is refused rather than filed twice.** `create` reports an existing open item whose title
  matches after trimming, lowercasing and whitespace collapsing; `--allow-duplicate` overrides when the
  work really is separate. That is exact-after-normalisation, not fuzzy: a reworded duplicate still gets
  through, which is what the guidance to look before filing covers.
- **The API base is derived from the git remote, and the port is the trap.** Only
  `git remote get-url origin` carries scheme, host and the port the API is served on; a base built from the
  registry hostname alone fails as a transport error that reads exactly like a blocked firewall. That is
  why unreachable-forge (exit 5) is kept distinct from an authorization refusal (exit 4), so nobody hunts a
  credential problem that is really a missing port. The derivation is shared, not reimplemented:
  `forgeEndpoint()` and the control-char stripper are exported from `ci-status.mjs` and reused here, so the
  two tools cannot drift on how they read the remote.
- **Distillation omits what it did not fetch rather than defaulting it to empty.** A listing-shaped item
  carries no `blockedBy`/`blocks`/`comments` keys at all, because an empty array would read as "no
  blockers" when the truth is "nobody asked"; the API's own comment count is surfaced instead, and that is
  true without a second call. Every emitted string is redacted and control-character-stripped, so the forge
  host renders as `<forge>` and a hostile issue title cannot inject terminal escapes.
- **Exit codes are the interface**: 0 ok · 1 unexpected · 2 usage/validation · 3 missing credential ·
  4 authorization · 5 transport. A caller branches without parsing prose, and both the blocked-close
  refusal and an unknown label name arrive as 2.
- **Not an Nx target**, unlike the gate scripts — an Nx invocation costs ~60 s in this workspace against
  ~0.09 s direct. See [Nx as the universal task runner](../invariants/nx-task-runner.md). Its unit
  tests still run under Nx via `preflight`, and in CI's guardrails `naming` job as
  `node --test scripts/__tests__/*.test.mjs`: that job runs in a container with no forge access and no
  token, so those tests must stay deterministic, offline and token-free, driving exported pure functions
  or injected fetch/env doubles. The live-forge verification is a one-off manual exercise in the feature's
  quickstart, not a unit test.

## Where the how lives

`--help` is the full flag reference, exit codes and measured quirks in one screen — deliberately kept out
of the agent skill so the skill stays inside its token budget. Provisioning, the credential table, the
label taxonomy and the diagnosis table are in
[docs/runbooks/backlog.md](../../docs/runbooks/backlog.md). The decision rules for *when* to file, close
or label are in [.claude/skills/forgejo-issues/SKILL.md](../../.claude/skills/forgejo-issues/SKILL.md).
The bot owning item #29 has its own operating page: [Renovate dependency bot](./renovate.md).

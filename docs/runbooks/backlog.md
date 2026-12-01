# The backlog — Forgejo Issues, driven by the assistant

The MCM backlog lives in this repository's own Forgejo issue tracker. The operator works it through the
web UI; the coding assistant works it through `scripts/backlog.mjs` from inside the dev container. There
is no second source of truth — no task file, no local database, no mirror.

Feature: [specs/049-forgejo-issue-tracking](../../specs/049-forgejo-issue-tracking/spec.md). Decision
rules for the assistant: [.claude/skills/forgejo-issues/SKILL.md](../../.claude/skills/forgejo-issues/SKILL.md).

**No backlog operation creates a commit, branch, pull request or CI run.** That is the property the whole
design rests on: issue changes are HTTP calls, so there is no commit → PR → CI cycle to pay for a
one-line backlog edit.

## Commands

```bash
node scripts/backlog.mjs --help          # full flag reference, exit codes, measured API quirks
node scripts/backlog.mjs ready           # open, unblocked, priority-ordered; proposals by stage (below)
node scripts/backlog.mjs list [--state open|closed|all] [--label L]... [--milestone M] [--q TEXT]
node scripts/backlog.mjs show <n>
node scripts/backlog.mjs create --title T --body-file F [--label L]... [--milestone M]
node scripts/backlog.mjs update <n> [--state closed] [--add-label L] [--remove-label L] [--body-file F]
node scripts/backlog.mjs comment <n> --body-file F
node scripts/backlog.mjs dep <n> --blocked-by <m> [--remove]
node scripts/backlog.mjs setup-labels [--dry-run]     # idempotent, create-only
node scripts/backlog.mjs setup-milestone NNN-slug     # idempotent
node scripts/backlog.mjs validate-form                # every form in effect, and local forms not yet merged
node scripts/backlog.mjs stage <n> <spec-in-progress|in-engineering> --spec specs/NNN-slug --branch <branch>
node scripts/backlog.mjs record-tests --spec specs/NNN-slug --point <baseline|close-out>
```

Deliberately **not** an Nx target, unlike the gates: an Nx invocation costs ~60 s in this workspace
against ~0.09 s direct, which is fine once per push and unusable for a command run several times in one
session. See [the Nx invariant](../../openwiki/invariants/nx-task-runner.md) for the measured numbers and
the rule. Its unit tests do run under Nx, via `pnpm nx preflight infrastructure-as-code`.

## The credential

| Variable | Permissions | Used for |
| --- | --- | --- |
| `MCM_FORGE_ISSUE_TOKEN` | `write:issue` + `read:repository` | every write; preferred for reads |
| `MCM_FORGE_TOKEN` | read-only (CI diagnostics) | read fallback when the write token is absent |

Set the write token on the Windows host with `setx MCM_FORGE_ISSUE_TOKEN <value>`, then **fully quit VS
Code** — a window reload is not enough, because the reused process keeps its old environment, so
`${localEnv}` resolves to empty and the token is *silently absent* rather than failing loudly. Then
rebuild the container. With it unset, reads still work through `MCM_FORGE_TOKEN`, writes are refused
naming the missing variable, and the container comes up regardless.

The two tokens stay separate on purpose. `MCM_FORGE_TOKEN`'s read-only scope set is load-bearing for CI
diagnostics; widening it would couple two features to one credential and silently upgrade the diagnostics
path to write capability. Separate tokens, separate revocation.

### Its reach is account-wide, by decision

> The write credential is **not** restricted to this repository. That is the operator's deliberate choice
> (2026-08-08), not an oversight. Forgejo tokens are account-wide — there is no repo-scoped token
> upstream — so **permission scope** is the server-side bound: this credential can write items and read
> repositories, and cannot push code, read packages or administer anything.
>
> The client-side bound is the tooling's **same-repository write guard**: every write asserts that the
> owner/repo it is about to address is the one derived from `git remote get-url origin`, and refuses
> otherwise. It is checked twice — once against any `--repo` value, and again at the request boundary so
> a mis-built path cannot slip through. **For this tool, that guard is what keeps writes here.** The token's *scope* bounds what
> any client can do (issues only: no push, packages or admin), not which repository — so the guard exists only in
> `scripts/backlog.mjs`, and any other client holding the token can write issues in any repository on the account.

Do **not** try to check the token's permissions by reading `permissions` from the repository API: it
reports what the owning *account* may do with the repository, not what the token may do. An
item-write-only token on an admin account reports `admin: true` and still cannot push a commit. No
endpoint this token can reach reports its own scopes (`/user` → 403; it carries no `read:user`), so the
scope split is proven behaviourally — the write sequence succeeds under it and the same four write verbs
return **403** under `MCM_FORGE_TOKEN`. That negative half is the only check that the read-only token has
not been widened; re-run it if either credential is ever re-minted.

## Conventions

**Labels** (created by `setup-labels`, sixteen of them; it only creates missing ones and never edits one that exists):

| Family | Names |
| --- | --- |
| type | `type/bug` `type/feature` `type/tech-debt` `type/chore` `type/proposal` — exactly one |
| priority | `priority/p1` `priority/p2` `priority/p3` — exactly one |
| status | `status/blocked` (the dependency graph is the intended authority — but `ready` skips the graph for a labelled item, so a stale label silently hides it; it warns only for an unlabelled item with an open blocker) · `status/needs-spec` (the bridge into the SDD lifecycle; on a `type/proposal` item it is also the proposal's *ready* stage) · `status/bot-managed` (another automation owns it) |
| proposal stage | `status/proposal-draft` · `status/spec-in-progress` · `status/ready-to-plan` · `status/in-engineering` · `status/merged` — exactly one on a proposal, with `status/needs-spec` (see [Proposals](#proposals)) |

The six proposal labels (`type/proposal` and the five stages) are BELAY's master contract, copied unchanged with
their colours and descriptions (`scripts/__tests__/fixtures/pdlc-contract/`, which says how to keep in step). The one
exception is deliberate: `status/bot-managed` keeps MCM's own colour `#bfd4f2` and description "Another automation
owns this — never edit"; BELAY's server compares label names only.

**Milestones** map to feature directories (`NNN-slug`). No milestone is normal — that is the free
backlog. A milestone must exist before it can be used: an unknown name is refused locally, because the
API would silently ignore it.

**The item form** at `.forgejo/issue_template/backlog-item.yaml` fixes four sections — context,
acceptance criteria, affected components, discovered-during — so an operator-filed item and an
assistant-filed item are structurally identical. **The proposal form** beside it,
`.forgejo/issue_template/proposal.yaml`, is byte-identical to BELAY's master (a guard test holds it) and files a
`type/proposal` + `status/proposal-draft` issue. Forms only take effect from the **default branch**; `validate-form`
lists every form in effect and names a local form that is not yet merged, rather than reporting it as broken.

**Item #29 is Renovate's Dependency Dashboard** and carries `status/bot-managed`. Nothing here ever
edits, closes or sweeps it — Renovate rewrites its body on its own schedule.

## Proposals

A **proposal** is a feature idea before it has a spec: an issue labelled `type/proposal`, filed through the proposal
form on the web, or by BELAY's `pdlc` tool from Claude Desktop. Everything below works the same **without** that tool:
nothing in MCM calls, requires or checks for it.

**Stages** (exactly one stage label on an open proposal; [contract](../../specs/108-proposal-intake/contracts/stages.md)):

| Stage | Label | Moved there by |
| --- | --- | --- |
| draft | `status/proposal-draft` | the form (a person swaps it for `status/needs-spec` on the web when it is ready) |
| ready | `status/needs-spec` | the person, or the tool |
| spec in progress | `status/spec-in-progress` | `/speckit-specify`'s `after_specify` hook, or Claude Desktop |
| ready to plan | `status/ready-to-plan` | Claude Desktop, when the spec is approved and published on its branch |
| in engineering | `status/in-engineering` | `/speckit-plan`'s `after_plan` hook |
| merged (closed) | `status/merged` | CI, when a `[Full Feature]` pull request merges |

Every move after *ready* posts one comment ending in a machine-readable stage trailer
(`<!-- pdlc-stage: stage=… branch=… spec=… -->`). `stage` posts the comment **first**, then swaps only the stage label,
and is idempotent: a re-run says `already <stage>`, and after a failure between the two it completes the label without
a second comment. A move outside the table is refused, writing nothing.

**What `ready` shows.** A draft proposal, a spec in progress and an item in engineering are hidden, with one count
line per reason. A *ready* proposal is listed with its pick-up line,
`/speckit-specify Proposal #<n>: <title>  (and the proposal's body)`. A *ready-to-plan* proposal shows `branch:` and
`spec:` from its latest stage trailer. For a backlog with no proposals the rows are exactly what they were before.

**Two pick-ups.**

1. **From the ready line**: run the printed `/speckit-specify Proposal #<n>: <title>` with the proposal's body after a
   blank line. The body is used to write the spec, but the spec's **Input** line keeps only `Proposal #<n>: <title>`.
   The body stays on the proposal, as in a spec started from Claude Desktop (feature 109). The stage hook then moves
   the proposal to spec in progress.
2. **From a checked-out branch** (a spec approved and published in Claude Desktop): fetch the branch `ready` names,
   make a worktree of it, and run `/speckit-plan`. The `before_plan` hook (`scripts/feature-dir.mjs`) finds the spec
   from the branch's feature number, since `.specify/feature.json` is untracked and may be absent or name another
   feature; the `after_plan` hook moves the proposal to in engineering.

The stage hooks never stop a Spec Kit command, except when the Input line names two different proposals (they ask
which). Any other failure prints `⚠ stage not recorded: … Re-run: node scripts/backlog.mjs stage …` and lets the
command finish.

**Close on merge.** A proposal closes only when a pull request whose title ends **`[Full Feature]`** merges into `main`:
`.forgejo/workflows/feature-merged.yml` comments with the tests the feature created (by kind, counted from git
objects), swaps the label to `status/merged` and closes the issue. A merged PR titled `… [Partial Feature]`, or with
no suffix, gets one "partly merged" comment and the proposal stays at its stage. The suffixes match in any letter
case. No suffix staying partial is MCM's rule; BELAY's pdlc closes on it (BELAY has been told). The spec is found by
BELAY's shared rule (`scripts/lib/spec-for-branch.mjs`): a folder named exactly like the branch, else the one with the
branch's feature number, so a feature's several PR branches (`108-x`, `108-x-outcomes`) all map to it.
`scripts/forge-pr.mjs open` refuses a `[Full Feature]` title while the spec's `tasks.md` has an unchecked task (the
**Open the PR** task and `(after merge)` tasks are exempt). Each in-scope CI job also posts its own suite outcomes for
that merge, from its own run; no test is re-run for it.

**Counts on the proposal.** For a spec from a proposal, `tasks.md` carries two count tasks (`record-tests --point
baseline` and `--point close-out`), which print the test declarations by kind before any forge call and comment the
total (at close-out, with the change since the merge base) on the proposal, in BELAY's wording, ending with a
paragraph of the counts by kind (the same breakdown as the printed line). Not from a proposal, two proposals, or not an open proposal:
nothing is posted, exit 0, and no token is needed. A forge failure keeps exit 3, 4 or 5, and the task records it.

**Shared code.** `stage` and `record-tests` make their decisions with BELAY pdlc's shared libraries
(`scripts/lib/proposal-stage.mjs`, `scripts/lib/proposal-test-count.mjs`, copied unchanged; see
`scripts/__tests__/fixtures/pdlc-contract/SOURCE.md`; pdlc 0.2.11). A re-run after a move stopped between its comment
and its label swap finishes the swap without a second comment, when the latest stage trailer names the same stage,
branch and spec folder. A repository missing a stage label is refused before anything is written. MCM adds only the
forge port, the output and the counting.

## Operating notes

- **Closure is an explicit, verified act.** Merge-time auto-closing (`closes #N`) is deliberately not
  used: it would bypass the verify-then-close discipline, and issue and pull-request numbers share one
  sequence here, so a mistyped `#N` in a commit message could close an unrelated item.
  **Proposals are the one case CI closes**, and still not by `closes #N`: `feature-merged.yml` closes a
  `type/proposal` issue only when a `[Full Feature]` PR merges and that PR's spec names the proposal on its
  **Input** line (see [Proposals](#proposals)). Ordinary items keep the verify-then-close rule.
- **No bulk operations without an explicit instruction.** Item history lives in the forge's database, not
  in git — there is no `git revert` for a mass close. Forgejo keeps per-issue edit history and the restic
  snapshot bounds worst-case loss at one backup interval, but undoing a mass mistake is tedious.
- **Backup is inherited, not added.** Items live in Forgejo's Postgres, inside the existing
  `forgejo dump` restic snapshot. This feature adds no backup machinery.
- **Projects boards have no API in this build.** Board state is invisible to the assistant; labels are
  the shared truth. Treating the board as authoritative would silently fork the state.

## Diagnosing

| Symptom | Cause |
| --- | --- |
| exit 3, names `MCM_FORGE_ISSUE_TOKEN` | write token absent or empty — often a `setx` without fully quitting VS Code |
| exit 4, names a token and a permission | granular scope refusal; the same token can return 200 elsewhere in the same second |
| exit 5, "could not reach the forge at …" | transport, not permissions. Check the base named in the message carries host **and port**, the container firewall, and that the forge is up |
| exit 2, "No such label" | the name does not exist on the repository. Refused locally on purpose — the API would silently return the unfiltered set |
| exit 2, "item #N is BLOCKED" | 412 from the forge; unblock first (`dep N --blocked-by M --remove`) or close the blocker |
| a listing shows pull requests | `type=issues` was dropped; on this repository that turns 1 row into 143 |

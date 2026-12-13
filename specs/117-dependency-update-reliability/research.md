# Research: Dependency update reliability (feature 117)

Every decision below was taken against the repository as it stood at `3678f41b` (main, 2026-12-13).
"Measured" means read from the file or run in this session. "To measure" means the number is not yet
known and a task must take it before relying on it.

## R1 — Where the checksum gap is, and how a bot update carries its checksum

**Measured.** Seven installers under `scripts/ci-install-*.sh` pin a `(version, sha256)` pair with a
`*_SHA256_FOR` line. `scripts/refresh-pinned-sha256.mjs` lists six of them in `PINS` (trivy,
rustup-init, cargo-audit, docker-compose, maestro, pwsh). **`scripts/ci-install-cargo-llvm-cov.sh` is
the one that is guarded but not refreshed**: its own `die` line tells a human to "read the new one from
the release's asset digest". Renovate manages its version through the `taiki-e/cargo-llvm-cov` custom
regex manager (which also matches `.devcontainer/toolchain.Dockerfile`). Item #1127 closed with
`--check` in guardrails' `renovate-config` job, and explicitly did not wire `--write` into Renovate.

**Decision.**

1. Add a `cargo-llvm-cov` entry to `PINS`. The publisher's checksum is the GitHub release-asset
   `digest` field, which cargo-audit's entry already reads, so the entry reuses that path.
2. Run `node scripts/refresh-pinned-sha256.mjs --write` as a Renovate `postUpgradeTasks` command on
   the package rules for every custom-regex installer pin, with `fileFilters: ["scripts/ci-install-*.sh"]`
   and `executionMode: "branch"`, so it runs once per grouped branch, after all members have bumped.
3. Allow that one command in the self-hosted runner: `RENOVATE_ALLOWED_COMMANDS` in
   `.forgejo/workflows/renovate.yml`, holding one anchored regex for the exact command line. Nothing
   else is allowed.
4. Make the coverage rule a check: `refresh-pinned-sha256.mjs --check` also scans `scripts/` for every
   `*_SHA256_FOR=` assignment and fails, naming the file, when that file has no `PINS` entry. It
   already runs on every PR in guardrails, so FR-003 needs no new job.

**Why it is safe.** `--write` downloads the artifact, hashes it, and writes nothing unless the hash
equals the publisher's stated checksum (its existing contract, covered by
`refresh-pinned-sha256.test.mjs`). If it cannot, it exits 1. Renovate then commits the version-only
change and flags an artifact problem on the PR. The stale `*_SHA256_FOR` turns the guard red, which is
the visible incomplete update FR-004 asks for. The script uses Node built-ins only, and the Renovate job
already has Node 26.

**Alternatives rejected.** A follow-up workflow that pushes the checksum onto the Renovate branch:
Renovate treats a branch someone else committed to as modified and stops rebasing it, which defeats
FR-037. A custom Renovate datasource that returns the digest: it cannot write a second line in the
same file, and per-tool publishers differ.

**To measure.** Whether the toolchain Dockerfile carries its own cargo-llvm-cov checksum. If it does,
it becomes a second `file` on the same `PINS` entry.

## R2 — Does any existing scheduled scan catch new advisories in the app's and agent's dependencies?

This was the open question the proposal and the spec left for planning.

**Measured: no.** `infra-image-scan.yml` (cron Tuesday and Friday 04:00 UTC) runs Trivy on infrastructure
*images* and checks allowlist *expiry*. It never reads `pnpm-lock.yaml`, `Cargo.lock` or `uv.lock`.
Dependency advisories are found only by `scripts/sast-scan.mjs` (cargo-audit, pnpm audit, pip-audit),
run by guardrails' `sast` job on `pull_request` (scope `changed`) and on `push` to main (scope
`full`). Nothing runs it on a schedule. An advisory published on a quiet day is therefore first seen by
whichever PR next touches a lockfile. In practice that is the bot's weekly batch, which is the failure
this feature exists to fix.

**Decision.** Add a new check rather than extend the image scan. The two have different inputs, tools
and allowlists (`security/infra-images/` and `security/sast/`), and mixing them would blur both
verdicts.

## R3 — How the advisory check runs daily *and* completes just before the weekly window

**Measured.** `renovate.yml` runs at `0 3,15 * * *` (security channel) and `0 7 * * 5` (the Friday
window), with `concurrency: renovate`. There is one runner.

**Decision.** Add an `advisory-check` job to `renovate.yml`. The `renovate` job declares
`needs: advisory-check` with `if: ${{ !cancelled() }}`, so:

- it runs on every scheduled Renovate run: twice daily, which meets "within 1 day" (FR-006) with a
  12-hour margin;
- on the Friday run it completes, by construction, minutes before Renovate starts. The "under 1 hour
  old" requirement (FR-028, SC-012) is then a property of job ordering, not of two crons racing for
  one runner;
- a red advisory check never stops Renovate (FR-028: the run still proceeds);
- its verdict is in the same run, so the Renovate verdict step and the weekly report can name it.

The job runs `scripts/dependency-advisory-check.mjs` (contract:
[contracts/dependency-advisory-check.md](contracts/dependency-advisory-check.md)). It runs
`sast-scan.mjs --scope full --only cargo-audit,pnpm-audit,pip-audit` and applies the existing gate
(`check-sast-findings.mjs`) unchanged, so the daily check fails on exactly what would fail every
lockfile-touching PR. Time-boxed acceptances in `security/sast/allowlist.yaml` are honoured because
the gate already honours them (FR-008). The script then:

- posts a **non-required** commit status `dependency-advisories` on the main head it scanned: `success`,
  `failure`, or `error` for "unable to check". `sast-scan.mjs` already fails closed when an advisory
  source is unreachable, and the script maps that exit to `error`, never `success`;
- for each blocking advisory, files one backlog item through `scripts/backlog.mjs create`, after
  searching open items for the advisory id. An open item means no new one (FR-007, AS 2.7);
- lets `ci-failure-digest.mjs` publish the failure, as every other workflow does.

**Alternatives rejected.**

- A separate workflow with a daily cron and a Friday 06:00 cron: freshness would depend on the runner
  picking up two schedules in order, which it does not promise, so SC-012 would be probabilistic.
- Running it on every Renovate run *and* a separate daily cron: double the runner time for no added
  coverage.

**To measure.** Wall-clock time of the SCA-only full scan on the runner. The estimate is 2 to 5
minutes, because pnpm audit reads only the lockfile and cargo-audit is a prebuilt binary. If it is over
10 minutes, the plan is revisited before the job is made a `needs:` of Renovate.

**Consequence to handle.** A red `advisory-check` job makes the `renovate.yml` *run* red.
`renovate-health.mjs` (the "no successful Renovate run in the window" absence check, item #1124) and
`renovate-verdict.mjs` must read the `renovate` job's outcome, not the run's conclusion. Otherwise a
known advisory would be reported as "Renovate did not run". Their tests are updated at that cause.

## R4 — Overrides without an upper bound

**Measured.** `scripts/check-override-consistency.mjs` (guardrails `naming` job, every PR) already
enforces the floor-equals-key rule and a cap of at most the next major on root `pnpm-workspace.yaml`
keyed floors. It reports, but passes, three uncapped keyed floors (`form-data@<4.0.6`,
`brace-expansion@<5.0.9`, `shell-quote@<1.9.0`) as "outside the cap rule". The catch-up's breaking
major came through exactly such an override (hono, fixed by PR #1222). Override locations it does
**not** read:

- `tools/openwiki-generator/pnpm-workspace.yaml` `overrides:` (all capped today);
- `agents/movie-assistant/pyproject.toml` `override-dependencies = ["pillow>=13.0.0", "filelock>=4.2.4"]`
  (both uncapped). `constraint-dependencies = ["anthropic<2"]` is a ceiling, not an override;
- `frontend/mcm-app/package.json` `overrides` (`react-dom` exact, `postcss` `>=8.5.10` uncapped).
  pnpm reads overrides only from the workspace root, so this block may be inert. A task verifies that
  and either removes it (inert config is a trap) or brings it under the rule.

**Decision.** Extend the existing gate. Do not add a second one.

1. Uncapped floors fail instead of being named (exit 1), unless the override key is listed in a new
   committed exemption file, `security/override-cap-exemptions.yaml`. Each entry carries `reason`,
   `reviewed` (a date) and `owner`, and the gate refuses an entry missing any of them (FR-010).
2. Plain pins written as `>=X` with no cap are uncapped too. Exact pins (`19.3.0`) are bounded.
3. The gate reads every override location above. Python `override-dependencies` entries need a `<`
   bound, or an exemption.
4. The three root floors and the two Python overrides are capped in the same PR as the rule change,
   each to below its next major, or exempted with a reason. Each cap is checked to leave
   the lockfile resolution unchanged (`pnpm install --frozen-lockfile` and `uv lock --check`), because
   the feature delivers a gate, not upgrades.

The existing selftest grows one fixture per new failure mode, following the gate's guard discipline
(AGENTS.md: a guard that fails because you changed what it protects is updated at the cause).

## R5 — Grouping to at most 5 routine PRs a week

**Measured.** `renovate.json` produces, in a normal Friday window, one PR per group: `docker base
images`, `ci actions`, `cargo deps`, `python deps`, `js patch/minor`, `nx monorepo`, `openwiki
generator`, `playwright pin`, `tamagui`, `pnpm pin`, `rust toolchain`, `uv pin`, `python toolchain`,
`docker digest pins`. Each custom-regex CI installer pin (trivy, pwsh, maestro, compose, rustup,
cargo-audit, cargo-llvm-cov, semgrep, pip-audit, renovate) gets its own ungrouped branch, plus
`lockFileMaintenance`. That is more than 20 possible routine PRs. `prHourlyLimit: 6` caps a week at 6
new PRs and lets the tail roll forward, which is the backlog growth the spec describes. Security PRs
come from `vulnerabilityAlerts`, which Renovate never groups (`groupName: null` in its defaults), so
FR-013 already holds and must stay true.

**Decision.** Four routine groups, named and ordered:

| order | group (`groupName` → branch) | members |
|---|---|---|
| 1 | `ci tooling` → `renovate/ci-tooling` | `github-actions`; every custom-regex installer pin under `scripts/ci-install-*.sh`; `semgrep` and `pip-audit` pins; `uv`; `renovate` version; `rust` toolchain (in `rust-toolchain.toml` and the devcontainer); `pnpm` pin |
| 2 | `docker images` → `renovate/docker-images` | docker non-major tag updates, plus digest and pinDigest updates |
| 3 | `patch and minor` → `renovate/patch-and-minor` | npm, cargo and pep621 patch and minor updates, including the lockstep sets (`nx` + `@nx/*`, `@playwright/test` with its E2E image pin, Tamagui) and the openwiki generator |
| 4 | lock file maintenance → `renovate/lock-file-maintenance` | unchanged; always last |

- **Lockstep is preserved.** Every lockstep set lands in one PR together, which is all the
  constitution's Dependency Security rule and `check-toolchain-consistency.mjs` require. Exact pins stay
  exact (`rangeStrategy: pin` for Tamagui is kept as a member-level rule without a `groupName`).
- **Held and approval-gated rules keep winning.** The `dependencyDashboardApproval` rules (cargo 0.x
  minors, copilotkit, held majors, database majors) come later in `packageRules`, so they still
  override the group and stay out of it. Renovate applies `packageRules` in order and the last match
  wins. The new group rules are therefore placed **before** every held rule, and a guard asserts that
  order.
- **Python toolchain image** (`python` docker, `<3.15`) joins `docker images`.
- `prConcurrentLimit` and `prHourlyLimit` stay as they are. With four routine groups both stop
  binding in a normal week, and they remain a backstop. The `renovate-workflow.guard.test.mjs`
  invariant (concurrent above hourly) still holds.

**Holding back one member (US 3, AS 5).** A grouped PR that fails names its failing member in the CI
digest. The person holds it with an `allowedVersions` or `enabled: false` package rule placed after
the group rules (or a dashboard approval rule), and the group regenerates without it on the next run.
This is the existing "hold rule" mechanism. FR-039 keeps it with a person, and the runbook gets the
recipe.

**Amended at implementation (T027, 2026-12-13): five routine PRs, not four.** Folding digest and pinDigest updates
into `docker images` would reintroduce a measured loss. Renovate de-duplicates a branch's upgrades on
`${packageFile}:${depName}:${currentValue}`, so a digest sharing a branch with the same image's version update is
dropped with an INFO log (items #308 and #350). `renovate-workflow.guard.test.mjs` already asserted that separation.
Digests therefore keep a fifth routine group, `digest pins`, which is still within SC-005's "at most 5". The lockstep
sets, the python interpreter, rust, uv and pnpm each keep a major-only group so their halves never split on a major.
With the group rules limited to patch and minor, `lockFileMaintenance` no longer inherits group names and is one branch.

**To measure.** On the first window after delivery, the actual routine PR count. The renovate-health
report prints it (R9), so SC-005 is checked from the report, not by hand.

## R6 — Where automatic merging runs, and why not Renovate's own `automerge`

**Measured.** Renovate on this forge runs only in `renovate.yml` (three scheduled runs a day). Its
`automerge` acts only while it is running, cannot order merges against each other, cannot stop after a
failed deploy, and cannot be paused without a config PR. Every group carries `automerge: false`, and
`docs/runbooks/renovate.md` states "Nothing auto-merges". `scripts/forge-pr.mjs merge` already merges
only when the PR head equals `--expect-head`, `ci-status status --sha` exits 0 (the branch-protection
required set, globs included), and the forge reports the PR mergeable. `scripts/ci-status.mjs watch`
already distinguishes mergeable (0), failed (1), still waiting (3) and "mergeable but the dispatched
deploy failed" (4).

**Decision.** A repository-owned controller, `scripts/dependency-automerge.mjs`, run by a new workflow
`.forgejo/workflows/dependency-automerge.yml` on `schedule: '*/30 * * * *'` and `workflow_dispatch`,
from the default branch only. Renovate keeps `automerge: false` everywhere, and the existing guard keeps
asserting it. A scheduled workflow always runs main's copy of itself, so a PR cannot change the
controller that merges it. A `pull_request`-triggered merger would run the PR's own workflow file
with a write token.

Each pass is short and makes at most **one** merge:

1. Read the ledger (R8). If it says paused or stopped, record nothing and exit 0.
2. If main's head has an app-ci run or a dispatched deploy still in progress, exit. A merge never
   lands while a deploy is in flight (edge case), and merges never cancel each other's main runs (the
   cancellation cost the spec measured).
3. If the last automatic merge's deploy outcome is not recorded yet, record it. A failed deploy sets
   **stopped** and reports. A later successful deploy of anything on main clears stopped (FR-034).
4. Run recovery (R7).
5. Take the open PRs, keep those the policy names as eligible (R10), order them by the policy, and
   merge the first green one through the same checks `forge-pr merge` makes, with the head sha it
   just read. The lock file maintenance PR is merged only when no other eligible routine PR is open
   and green or pending.

The pass is idempotent: every act is keyed in the ledger (a merge on the PR's head; a retry on the
PR's update set, see R7), so a pass that is interrupted and re-run does not merge or retry twice
(FR-021).

**Cadence and runner cost.** The pass needs Node built-ins only (no `pnpm install`) and should take well
under a minute. 48 short jobs a day queue behind long CI on the one runner and add their own duration
to the queue. That is accepted for "at any time" (FR-031). A batch of 4 merges, each waiting for its
main run and deploy, clears in about 4 to 6 hours, which meets "same day" (SC-008).

**To measure.** That the job really runs without `pnpm install`. `ci-status.mjs` is imported by
`renovate-health.mjs` today; a task confirms its import graph is built-ins only, or vendors the
pieces the controller needs into `scripts/lib/`.

**Credential.** One new Actions secret, `DEP_AUTOMERGE_TOKEN`, for a dedicated forge user. Its scopes:
`write:repository` (merge, dispatch `renovate.yml`) and `write:issue` (ledger, dashboard ticks,
advisory items). Merges then show that user as the merger, so the record is not ambiguous. The
operator creates the user and token and, if branch protection restricts who may merge, adds the user to
that list without changing the required contexts (FR-026, FR-030). This is an operator task, the same
shape as `CD_PUSH_TOKEN`. The owner approved the dedicated user and token on 2026-12-13.

**Alternatives rejected.**

- Forgejo's "merge when checks succeed": it cannot order merges, stop after a failed deploy, or keep
  a ledger.
- Renovate `automerge` plus `platformAutomerge`: same gaps. It also moves the policy into
  `renovate.json`, which the bot's own PRs edit.

## R7 — Telling "not caused by the change" apart, and recovering

**Measured.** There is no forge API to re-run a job, and a `workflow_dispatch` run posts no commit
status, so it cannot satisfy branch protection. Renovate's own retry mechanism is the
`rebase-branch=<branch>` checkbox in the Dependency Dashboard (#29), and the same box in each PR body:
on the next Renovate run it regenerates the branch, which produces a new head sha and a full CI pass
with statuses. `docs/runbooks/renovate.md` §2 documents the safe edit: read the body, assert the box
appears once and is unticked, then write a body exactly one character different. `ci-failure-digest.mjs`
and `ci-status.mjs failure` already extract the failing step and its log tail.

**Decision.**

- **Classification** is a committed, ordered table of failure signatures in
  `scripts/lib/failure-cause.mjs`. Each entry is a failing step name pattern plus a log-tail pattern,
  for example: an interrupted download (`curl: (18)`, `unexpected EOF` during an install step), a
  registry or advisory source answering 5xx, `sast-scan`'s existing "transient" class, or a runner
  that lost the job. A failure matching an entry is **not caused by the change**. Anything else,
  including a digest that cannot be read, is **caused by the change**, as the spec requires. The table
  starts with the signatures measured in the catch-up and grows only by PR.
- **Retry once** (FR-036): tick the PR's `rebase-branch=` box, dispatch `renovate.yml` with
  `dryRun=false`, and record `retried` against the PR's **update set** (a hash of its update rows),
  not its head. The tick regenerates the branch under a new head with the same update set, so a
  head-keyed retry would repeat on every failure. A PR whose update set was already retried for that
  cause is never ticked again. After the second failure it stays red and the ledger says so.
- **Conflict after an earlier merge** (FR-037): the forge reports the PR not mergeable. Tick
  `rebase-branch=` and dispatch Renovate, keyed on the head and capped at 3 per update set.
  `rebaseWhen: conflicted` stays as it is.
- **Shared cause fixed on main** (FR-038): the controller detects a *shared failure* when at least 2
  open Renovate PRs, and more than half of them, fail the same required context with a
  caused-by-change classification. It records the context. When that context next passes on main's
  head, or when the daily `dependency-advisories` status goes from failure to success, it ticks
  `rebase-branch=` on each affected PR and, on the dashboard, the waiting entries (`unlimit-branch=`
  and `unschedule-branch=`, read from the body at that moment, never from memory). It then
  dispatches Renovate once.
- **No loops** (AS 6.6): every automatic tick is keyed in the ledger (the per-kind keys in
  [contracts/automerge-ledger.md](contracts/automerge-ledger.md)), and each key is acted on once.
- **Kept with a person** (FR-039): the controller never edits `renovate.json`, an allowlist or an
  exemption, and never closes a PR.

These ticks are a second sanctioned writer of #29. `renovate-health.mjs` still never ticks, and its
header comment changes from "ticking is the only sanctioned interaction and this script does not
tick" to name the controller as the one automated ticker.

## R8 — The ledger: record, pause and stop

**Decision.** One backlog item, "Dependency automerge ledger", labelled `status/bot-managed`, is the
controller's state and record:

- **Pause** (FR-035) is one action: add the label `automerge/paused`. Resume: remove it. The
  Scrum Master sees it on the tracker without any tool, which matches the persona.
- **Stopped** (FR-034) is the label `automerge/stopped`, set by the controller after a failed deploy
  and cleared by it after the next successful deploy on main. A person may also clear it.
- **Record** (FR-033): one comment per action (`merged`, `deploy`, `retried`, `rebased`,
  `shared-failure`, `re-requested`, `paused-skip`), each with a machine-readable trailer
  ([contracts/automerge-ledger.md](contracts/automerge-ledger.md)), in the same style as the
  `pdlc-stage` trailers `backlog.mjs stage` writes.
- **Kill switch**: closing the ledger item stops the controller entirely, as closing #311 stops the
  health digest.
- **Who creates it**: an implementation task, run once with `backlog.mjs create` (the session's
  `MCM_FORGE_ISSUE_TOKEN`). Its number is written into the policy file as `ledgerItem`. The controller
  never creates the item itself: a missing item has to stay "off", or closing it would not work as a
  kill switch.

**Alternatives rejected.** An Actions variable for pause: the persona cannot see it on the tracker, and
it needs admin rights to change. A committed file: pausing would then need a PR and a CI pass, which
fails "one action".

## R9 — The weekly report (Story 8)

**Measured.** `scripts/renovate-health.mjs` (Friday 11:00 UTC, `renovate-health.yml`) posts the digest
to item #311. It already reads the dashboard, open Renovate PRs, branch protection's required set
(through `ci-status.mjs`'s `computeMergeVerdict`), and the newest scheduled infra-image-scan run.

**Decision.** Extend that digest with four sections, all pure functions with unit tests:

1. **Shared failure**: if at least 2 of the week's open Renovate PRs, and more than half of them,
   fail the same required context, say so first and name it (FR-023).
2. **Waiting**: the count of waiting updates on the dashboard (Rate-Limited, Awaiting Schedule,
   Pending Approval, Pending Status Checks), and the change since the previous digest. The previous
   digest carries the count in a trailer, so no other state is needed (FR-024).
3. **Pre-window advisory check**: the Friday run's `advisory-check` outcome, or "not available"
   if it did not finish, never shown as a pass (FR-028, edge case).
4. **Automerge**: this week's ledger `merged` and `deploy` records, and whether the ledger is paused
   or stopped (FR-040). It also prints the **routine PR count** for the window against the cap of 5,
   with the reason when it is exceeded (edge case).

The **weekly triage** (FR-025) is a short procedure in `docs/runbooks/renovate.md`: read the digest;
if it reports a shared failure, trace it, then fix it on main, accept it in the allowlist, or hold the
member; if it reports stopped, read the deploy record. It is written as about 15 minutes of work.

## R10 — The written policy

**Decision.** `.forgejo/dependency-automerge-policy.json`, validated against
[contracts/dependency-automerge-policy.schema.json](contracts/dependency-automerge-policy.schema.json)
by a guard test and by the controller at load time. A policy that does not validate makes the
controller merge nothing and fail loudly. It states:

- `eligible`: the branch names (`renovate/ci-tooling`, `renovate/docker-images`,
  `renovate/patch-and-minor`, `renovate/lock-file-maintenance`) and a security pattern
  (`renovate/*-vulnerability`, update types patch or minor only);
- `order`: security fixes first, then the routine groups in R5's order, with lock file maintenance last;
- `author`: the Renovate bot's login. A PR from anyone else is never eligible;
- `allowedPaths`: the globs a PR's changed files must all match (manifests, lockfiles,
  `scripts/ci-install-*.sh`, the pinned lines' files). A PR touching anything else is ineligible;
- `neverAutomerge`: paths that make any PR ineligible, including the policy file itself,
  `renovate.json`, `.forgejo/workflows/dependency-automerge.yml`, `scripts/dependency-automerge.mjs` and
  its `scripts/lib/` dependencies (FR-032);
- `neverPackages` (amended 2026-12-13, slice 5): packages whose ordinary minor needs a person, refused on any
  branch. It names both Langfuse images (ADR-0002). A path rule cannot do this: Langfuse's image refs share
  the observability compose files with images whose updates should merge. renovate.json also keeps Langfuse
  non-majors in their own reviewed `langfuse` group, so they never take `docker images` out of eligibility.
  Amended the same day by the owner's decision: Keycloak and Unleash join the list, and their non-majors get
  reviewed `keycloak` and `unleash` groups, for the same reason (each migrates its prod database on startup);
- `majors`: fixed to `never`. The schema allows no other value. Any row in the Renovate PR body's
  update table whose type is `major`, or a cargo `0.x` minor (Renovate's breaking class here), makes
  the PR ineligible (FR-029, SC-013).

The policy changes only through a PR a person merges. `neverAutomerge` enforces that, and CODEOWNERS
or review requirements are not needed for it.

## R11 — Mobile assistant flows: blocking or not

**Measured.** The web agent suite carries `@gate` or `@model-decision` on every test, chosen by
`E2E_TIER` in `playwright.config.ts`, and an unclassified test fails
(`openwiki/invariants/testing-tiers.md`). In `app-ci.yml` the model tier is skipped on `pull_request`,
runs on every main push and dispatch, and has `continue-on-error` with its counts published.
`scripts/ci-mobile-agent-flows.sh` runs a hand-ordered `flows=( … )` list, each flow up to 3 times,
and any final failure fails the step, so it fails `app-e2e`, turns main red and stops `trigger-cd`.
The emulator half of `app-e2e` runs only when the `mobile` path filter fires, on a PR or on a main
push.

**Decision.**

- Move the agent flow list into `scripts/mobile-flows.mjs` (already "the ONE place that decides which
  Maestro flows run where") as an ordered table of `{ flow, tier: 'gate' | 'model-decision' }`, with a
  new `ci-agent` subcommand that prints `flow<TAB>tier`. `ci-mobile-agent-flows.sh` reads it instead of
  its own array.
- A flow is `model-decision` when it asserts on content that a live model or the movie database
  decides; everything else is `gate`. This is the web rule. A guard test fails when a flow under
  `frontend/mcm-app/tests/e2e/mobile/` that the agent runner can run is in neither tier or in both
  (AS 4.1).
- Model-decision flows run under the same event rule as the web model tier: never on
  `pull_request`, always on main push and dispatch, inside the existing `mobile` path filter. A
  model-decision failure is written to the existing per-flow results file and published like the web
  model tier's counts, and it does not fail the step (FR-017). Gate flows fail the step as today
  (AS 4.4).
- **Staleness** (AS 4.5): the weekly digest reports the date of the newest main run that published
  mobile model-decision results, and flags it when it is older than 14 days.

**Owner decision (2026-12-13).** The spec says model-decision mobile flows run "at the same points" as
the web ones. The web model tier runs on *every* main push. Running the ~35-minute emulator half on every
main push would add a full emulator pass to every merge, which works against Goal 3. The owner confirmed
the reading this plan uses: **the same event rule, within the existing mobile path filter**. The
14-day staleness report covers the gap that leaves.

## R12 — The batch helpers

**Measured.** `forge-pr.mjs merge` is a correct single-shot merge with honest exits. `ci-status.mjs
watch` waits on a sha, includes the dispatched deploy row, and has a distinct "still waiting" exit (3)
and a "deploy failed" exit (4). What the catch-up rebuilt by hand was the loop around them and the
dashboard tick, and the hand-built versions broke twice and once reported success after merging
nothing.

**Decision.** One CLI, `scripts/dependency-batch.mjs`, with three subcommands built on those two
scripts and the dashboard-edit rule. The controller imports the same functions, so the hand path and
the automated path share one implementation:

- `select-waiting [--section rate-limited|awaiting-schedule|…] [--branch <b>]…`: ticks dashboard
  boxes using the §2 safe-edit rule, re-reading the body each time;
- `merge-when-green <pr> [--timeout <s>]`: waits on the PR's head and merges it through
  `forge-pr.mjs merge`'s checks. It exits non-zero if nothing was merged (AS 7.1);
- `wait-for-deploy (--sha <main-sha> | --pr <merged-pr>) [--timeout <s>]`: waits on the main commit's
  app-ci and dispatched deploy and reports the run that actually deploys (edge case).

All three use one exit contract, in [contracts/dependency-batch-cli.md](contracts/dependency-batch-cli.md):
`0` achieved, `1` failed, `2` usage, `3` auth, `4` timed out, kept distinct from both success and
failure (AS 7.4). Arguments go through `lib/argv-contract.mjs`, so a mistyped flag is refused and never
acted on (AGENTS.md instrument trap). Deploy-status parsing goes through `ci-status.mjs`'s structured
verdict, never through a log line, which removes the harmless-formatting false failure (AS 7.3).

## R13 — Constitution, coverage and documentation consequences

- **Coverage policy.** `scripts/` is not a project in `scripts/coverage-policy.json`. Guard tests are
  not measured. No floor changes.
- **Nx.** All new tooling lives under `scripts/` and is invoked with `node`, inside the constitution's
  sanctioned exception for repository CI and ops scripts.
- **Dependency Security.** The groups keep each lockstep set in one PR. Exact pins stay exact. The
  lockfile is still the pin. The scheduled advisory check *strengthens* "regularly scanned".
- **No security gate weakened** (FR-026). Branch protection and the required contexts are unchanged.
  The new `dependency-advisories` status is advisory. Mobile model-decision flows stop blocking, but
  they keep running and reporting (FR-027). This is the same decision the web suite already recorded,
  so it is not a new security decision.
- **Doc-impact sweep** (run at tasks time). Known hits: "Nothing auto-merges" in
  `docs/runbooks/renovate.md` and `openwiki/runbooks/renovate.md`; the `description` goal text in
  `renovate.json` ("never auto-merging"); the `renovate-health.mjs` header ("does not tick"); the
  comment in `forge-pr.mjs` saying that whether to merge is the operator's call (the policy is that
  call, written down); and the CI/CD pipeline canonical page. Every `openwiki/` page whose `resource`
  changes is refreshed in the same PR (okf V17).

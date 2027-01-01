---
type: Runbook
title: Renovate dependency bot
description: Operating the Renovate dependency bot — the security, lockfile-refresh, docker-base-image, docker-digest-pin and routine channels with their Friday-window versus 12-hourly security-cron cadences and the prPriority ranking (5/3/2/0, and -1 for the OpenWiki generator's lock refresh) that allocates the six in-window PR slots, the CVE sweep's Friday-and-Tuesday slots ordered strictly ahead of the window, the one-runner Friday cron ladder, the PR budget that binds before the schedule and blocks branch creation too, the dispatch-and-verify procedure with the renovate/mode status, the Dependency Dashboard tick reference, the version holds and approval gates (including the item 912 upload-artifact ceiling and the item 913 java-jdk regex hold), the pinned toolchains and the answered python re-lock question, the floating-tag cooldown treadmill, the uv lockfile cooldown (cargo an accepted residual), the silent failure modes (pinDigest collisions, timestamp-pending registries, unmatched files, rules with no extractor), the accepted residuals, and the two-place config validator that is deliberately not path-gated, and the version-pin guard that fails any pin no manager captures and no reasoned exclusion excuses, and the feature 117 automerge controller with its policy, ledger, pause and stop, and the weekly triage of the item 311 digest's feature 117 sections.
resource: docs/runbooks/renovate.md
resource-sha256: a69dbd25eea7a16c22f5fdf2fbe7d838c323d4a426cfd8715c7a65752e3496fe
tags: [renovate, ci, dependencies, runbook]
generated: { by: "openwiki/0.7.1", at: "2026-11-07T19:55:04.696Z" }
timestamp: 2027-01-01T23:08:31.183Z
---

# Renovate dependency bot

Renovate opens dependency-update PRs on a defined schedule and budget. The grouping, version locks,
and cooldown rationale lives in [renovate.json](../../renovate.json) (heavily commented). This page
covers the operating side: the schedule, forcing and verifying a run, reading the dashboard, and the
failure modes that produce absence instead of an error — see `docs/runbooks/renovate.md` for the full
procedures, measured evidence, and code citations behind every claim below.

## Channels, one budget

| channel | trigger | cadence / rank |
| --- | --- | --- |
| **security** — `vulnerabilityAlerts` + OSV | 12-hourly cron `0 3,15 * * *`, 12 h wait | schedule-exempt, unbudgeted |
| **lockfile refresh** — `lockFileMaintenance`, one branch | the window run | Friday, `prPriority: 5`, merged last |
| **routine** — `ci tooling` / `docker images` / `digest pins` / `patch and minor` | the window run | Friday only, `prPriority` 3 / 2 / 2 / 1 |
| **majors** — never in a routine group; the lockstep sets keep a major group each | the window run | Friday, `prPriority` 0; held ones need a tick |

**Since feature 117 (2026-12), routine work is at most five PRs a week**: the four groups above plus the lockfile
refresh. `ci tooling` takes Actions patch/minor, the checksum-pinned installers, the scanner pins, the renovate
version, uv (binary and image together), the rust toolchain and the pnpm pin — except anything in the controller's own
workflow, which gets a person-gated `automerge controller` PR (item #1300). `docker images` takes docker patch/minor,
with the python pin and images together. `patch and minor` takes npm, cargo and Python patch/minor, with each lockstep
set (nx, Playwright, Tamagui) in one PR. The openwiki generator (its manifest and the dev container's install) has a
reviewed `openwiki generator` group outside the routine ones since 2026-12-26: its version is pinned on purpose until a
person reviews a run, and inside `patch and minor` that pin held the whole group red (PR #1355). Digests keep their own `digest pins` group because a
digest sharing a branch with the same image's version update is silently dropped (items #308, #350); that is why it
is five, not research R5's four. The group rules come before every approval or `enabled: false` rule, so a hold wins.
To hold one member of a failing group, add an `allowedVersions`, `enabled: false` or dashboard-approval rule after the
group rules; the next run regenerates the group without it. The slot-allocation history below predates feature 117
and names the groups of that time.

Renovate never merges — every group carries `automerge: false`, so a tick or a dispatch gets you a PR,
never a merge. Since feature 117 a repository-owned controller merges the PRs a written policy names, once
every required check is green (see Automatic merging below); everything else still needs a person.

```mermaid
flowchart TD
    A[Friday window run starts] --> B{Is it security-class work}
    B -- yes --> C[Schedule-exempt and unbudgeted, lands on the 12-hourly security cron]
    B -- no --> D["Sorted by prPriority — lockfile 5, ci tooling 3, docker images and digest pins 2, patch and minor 1, majors 0"]
    D --> E{Is the hourly PR budget still unspent}
    E -- no --> F[No branch and no PR, nothing left behind to resume later]
    E -- yes --> G[Branch created inside the window]
    G --> H[PR opens and holds concurrent-limit headroom until it merges]
```

How one update is decided inside the Friday window: security-class work bypasses the window
entirely, everything else is sorted by `prPriority` and then gated by the hourly budget *before* a
branch exists.

## Scheduling and budget gotchas

- **The security cron is NOT the Friday window.** `.forgejo/workflows/renovate.yml` runs `0 3,15 * * *`
  (every 12 h, outside `renovate.json`'s permitted window — schedule-exempt security work only; with
  `vulnerabilityAlerts.minimumReleaseAge: 12 hours` a fix reaches a PR within ~24 h, item #1129 — it was
  nightly + 1 day, ~48 h, until 2026-12-05; 12 h rather than 6 h because item #925 measured the one runner
  over its queue thresholds on Fridays, follow-up item #1197; any security hour must stay outside the
  routine window, and the guard asserts it) and `0 7 * * 5` (Friday 07:00 UTC, inside the `* 7 * * 5`
  window, timezone `UTC`). The window is ONE clock hour since item #1338: `prHourlyLimit` is per hour and the
  controller dispatches runs inside the window, so the old three-hour New York window allowed up to 18 PRs
  against a budget of 6; the guard refuses a wider schedule. Outside the window Renovate returns `not-scheduled` before branch creation, so "it will
  sort itself out on the next run" is false for routine work — force it instead (see below).
- **A failed window run gets a catch-up (2026-12-25).** On that day the window run (11829) aborted after 26 s
  with `external-host-error`: `api.adoptium.net` answered 403 during a security incident, and Renovate's Adoptium
  client turns any error except a 404 into an abort of the whole repository. A third cron, `0 8 * * 5`, and a
  `catchUp` dispatch input now run `scripts/renovate-catch-up.mjs` in a `mode` job first. It skips when a run inside
  this week's window succeeded or is still running. Otherwise it forces the schedule open for that one run
  (`RENOVATE_FORCE`), with `prHourlyLimit` set to what the window left: the routine PRs the bot opened since the
  window are subtracted, and when none is left the catch-up is skipped, because 0 means unlimited. So one window
  still means one budget. The verdict judges a catch-up as a window run and names the host that aborted a run.
  `java-jdk` is `enabled: false`, so an Adoptium outage can no longer abort Renovate.
- **The CVE sweep's Friday run fires three hours BEFORE the window, on purpose (item #487).**
  `infra-image-scan.yml`'s sweep fires at `0 4 * * 5`; the Renovate window opens at `0 7 * * 5`. If
  the two ran together, `main`'s CVE posture would be unknown until after the very PRs the sweep is
  meant to gate already existed — measured on 2026-09-18, where PR #478 (node/rust/keycloak digest
  pins) was unmergeable from creation on an unrelated otel-lgtm CVE. The sweep is now **twice-weekly**
  — `0 4 * * 2` was added (item #642) so an advisory published mid-week is triaged before Friday —
  and the ordering assertion compares the *latest* sweep cron against the *earliest* window cron, so
  both sweep slots stay strictly ahead. Both crons are UTC so the 3h Friday gap is fixed; DST cannot
  narrow it. **Do not "tidy the crons together"** — a guard test asserts the ordering and a gap of at
  least two hours, sized for queue depth rather than for the sweep's own ~3 minutes.
- **Friday is a ladder on one runner, and that is what the gap is really sized for.** In UTC: 02:30
  the daily `branch-reaper` (`branch-reaper.yml`, also on every push to `main`), 04:00
  the twice-weekly CVE sweep (`infra-image-scan.yml`, Friday plus Tuesday), 06:00
  `devcontainer-image` (a heavy build with a 60-minute timeout), 07:00 the Renovate window, 11:00
  `renovate-health`. That script **posts a public comment when run bare**, on any host (the Windows host too since PR #1029), so run it locally with `--dry-run`. The reaper's daily 02:30 slot is deliberate: it
  is ahead of the 03:00 security run and the Friday window, so a merged `renovate/*` branch is gone
  *before* Renovate decides whether to reuse it. A second image build used to sit at 05:00 —
  `minio-image.yml`, for the from-source MinIO build — but feature 080 retired that build for the
  upstream `rustfs/rustfs` object store and deleted the workflow, so 05:00 is now free. The
  capacity-1 runner may also already be inside a ~35-minute `app-e2e`, which is why the ordering
  rule budgets hours rather than minutes.
- **The budget binds before the schedule.** `prHourlyLimit: 6` and `prConcurrentLimit: 7` in
  `renovate.json` (raised from 4/5 to 5/6 on 2026-10-02 for a fifth slot, and to 6/7 on 2026-11-12
  for a sixth); the guard test requires `prConcurrentLimit` to stay above
  `prHourlyLimit` or it becomes the binding constraint instead. Measured 2026-08-28: a window run
  created exactly 4 PRs — the hourly limit at
  the time, precisely — and deferred everything else a week. `handleConcurrentLimits()` checks the
  hourly limit for every key and blocks **branch** creation too, not just PR creation, and open PRs
  also eat `prConcurrentLimit` headroom — leaving four green Renovate PRs unmerged caps the next
  window at one new PR. **Merging promptly is a throughput lever.**
- **The run judges itself from Renovate's own JSON log (items #1125, #1124, #1123).** `renovate.yml`
  writes the log at debug level to `RENOVATE_LOG_FILE` — a **lowercase** path, because Renovate
  lower-cases every `LOG_*` value it reads — and `scripts/renovate-verdict.mjs` runs a token
  **preflight** before the run (a `401`/`403` on the user, repository, pulls or issues read names the
  missing scope; write scopes cannot be probed without writing; and since feature 118 a token whose `GET /user`
  login is not the policy's `accounts.dependencyBot` stops the job before Renovate runs) and a **verdict** after it. The verdict
  fails on no `Repository finished`, a result other than `done`, or any ERROR entry; on a live run
  inside the lockFileMaintenance window, on a lock-file branch that is `not-scheduled`, starved by a
  limit (a refresh `renovate.json` demotes below routine work, today the OpenWiki generator's, is
  reported as `deferred` instead: losing the slot is its design, and run #8584 went red on it), rejected (`already-existed`, a closed PR), `error`, or absent; and on a scheduled run, on a
  health digest on item #311 older than 8 days. `no-work` is "nothing to refresh" and passes. The one
  thing the run cannot report is that it did not happen, so `renovate-health` exits 1 when no
  scheduled run on `main` started inside the window in the last 8 days. This replaced
  `lockfile-refresh-check.yml`, which inferred the channel from PR timestamps, could not tell "nothing
  to refresh" from "dead", never failed, and had switched itself off when item #218 closed.
- **Why `docker base images` carries `prPriority: 3` (item #486), and why the ranking must not be
  inverted.** With one in-window run a week, `prHourlyLimit` *is* the weekly throughput, and the three
  `lockFileMaintenance` channels at `prPriority: 5` already claim three of the slots every week by
  construction. Before #486, `docker base images` — the channel carrying the same base-image security
  bumps the CVE sweep blocks merges over — sorted with every other routine channel and had not
  received a slot since PR #289, a roughly six-week wait while the sweep kept gating on those images.
  It now ranks at `prPriority: 3`: ahead of every routine channel, deliberately behind
  `lockFileMaintenance`'s 5. That ordering is not an accident to be tidied — lockfile refresh is first
  precisely because it is the channel that clears a CVE finding the manifest range already permits,
  and raising docker above it would trade one starvation for another. **Any later docker `packageRules`
  entry that takes a `groupName` away from a prioritised group must set an explicit `prPriority`** —
  Renovate merges rules in order and a later rule overrides only the keys it sets, so an unreset rule
  silently inherits the priority and competes for the slot it exists to secure. Since feature 117 the
  prioritised docker group is `docker images` (2) and the claimants are the docker majors rule and the major
  groups (`langfuse major`, `python major` and the rest) and the reviewed `langfuse`, `keycloak` and
  `unleash` groups, each 0; before it they were `python toolchain`,
  `langfuse` and `uv pin` (0) and `docker digest pins` (2) against `docker base images` (3). A guard test (#486)
  fails if a new claiming rule appears without one. This does not remove rate-limiting entirely: if
  `docker base images` itself carries more than a window's worth, tick its `unlimit-branch=` checkbox
  rather than waiting for a deterministic slot.
- **The fifth slot, and `docker digest pins` at 2 (amended 2026-10-02).** At four slots the allocation
  was 3 lockfile + 1 `docker base images`, which left `docker digest pins` no slot at all — the
  2026-10-02 dashboard listed it under Rate-Limited while it carried the caddy rebuild for its
  curl/c-ares Highs. `prHourlyLimit` is now 5 (`prConcurrentLimit` 6, kept above it) and
  `docker digest pins` carries `prPriority: 2` — still below `docker base images` (3) and
  `lockFileMaintenance` (5), so the ranking above is unchanged; the extra slot goes to a digest
  refresh, i.e. an upstream rebuild of a version already running, the lowest-risk security fix there
  is, ahead of every routine channel. The cost is one more PR's CI per week on the capacity-1 runner.
  Note what changed about the *reset* role: this rule is no longer a reset-to-0 — it carries its own
  explicit number, which is what still stops the last rule in the file (docker datasource,
  `pinDigest`/`digest`, no `groupName` and no `prPriority`) from carrying `docker base images`' 3
  through.
- **A fourth lockfile channel demoted, and a sixth slot (2026-11-12).** The OpenWiki generator's
  standalone workspace became a fourth `lockFileMaintenance` channel at 5, and the 2026-11-06 window
  went 4 lockfile + 1 `docker base images`, leaving `docker digest pins` slotless again. Its refresh
  now sits at `prPriority: -1`, below every routine channel, via a rule narrowed by `matchFileNames`
  to `tools/openwiki-generator/package.json` (`matchPackageNames` cannot match a lock refresh). It stays
  enabled, because a manual rebuild installs from that lockfile, but it will rarely get a slot: tick its
  `unschedule-branch=` checkbox before a rebuild. `prHourlyLimit` went to 6, so the allocation is now
  3 lockfile + `docker base images` + `docker digest pins` + 1 routine.
- **Docker majors and `uv pin` reset to 0 as well (2026-11-12).** Both inherited `docker base images`'
  3 without taking a `groupName` from it by datasource, so the guard missed them. The major branch keeps
  the group name and is split off only by `separateMajorMinor`, and `uv pin` names the uv image by
  package. Three branches at 3 would have pushed digest pins out of Friday's six. **Renovate ranks a
  mixed branch by its FIRST upgrade, not its highest:** renovate@44's `generateBranchConfig` takes
  `prPriority` from `upgrades[0]` after sorting by `depName`. Every half of a group must therefore
  resolve the same priority, which the guard now checks for each dependency.
- **A pin on a floating tag is on a cooldown treadmill — pin by full version.** Renovate can only
  offer the *current* digest of a floating tag (`langfuse/langfuse:4@sha256`, `node:24-bookworm`),
  aged against that tag's own `tag_last_pushed`. An upstream that repushes more often than
  `minimumReleaseAge` (3 days) therefore never clears the cooldown at a Friday window, and **no bump
  is ever proposed** — the same "absence reads as health" shape as everything below, with the
  cooldown as the cause. Measured on Langfuse: `:4` was repushed six times between 2026-09-23 and
  2026-10-01 while a Critical (GHSA-vcvr-r3jv-pc5j) sat on our pin and reddened `infra-image-scan`
  for every PR; the identical shape hit `node:24-bookworm`. Pin by **full version**
  (`4.35.0@sha256`) so each release ages on its own tag and Renovate offers the newest one that has
  cleared the cooldown. This is the one hold-shaped failure where the fix is a *more* specific
  version, not a ceiling.

## Forcing a run, and verifying what it actually did

Dispatching is `POST .../actions/workflows/renovate.yml/dispatches` with `inputs.dryRun`. Tick
everything wanted on the dashboard first, then dispatch once — ticks and the dispatch compose, and one
dispatch is one runner slot.

- **`dryRun` defaults to `true` and must be set explicitly.** The default is correct (an accidental
  live run is the worse failure) but it means a forced dry run looks exactly like a forced live run —
  nothing moves, no error. Run 5963 (2026-08-14) was mis-recorded as "the schedule beat a dashboard tick"
  when it had simply been a dry run.
- **A dispatch now publishes its resolved mode as a `renovate/mode` commit status before Renovate
  runs — but the empirical check remains mandatory (item #268).** Every introspective route is dead on
  this Forgejo build: the step name renders the raw uninterpolated `${{ … }}` expression, `/actions/runs/{id}/jobs`
  404s, and there is no log endpoint. The status is built only from proven parts (env-var resolution in
  `run:` blocks plus the statuses endpoint) and reads `"LIVE"` or `"DRY RUN (creates nothing)"`. Read
  it, then still apply the empirical check — `git ls-remote origin 'refs/heads/renovate/*'` before and
  after, plus whether dashboard ticks reverted from `- [x]` to `- [ ]`. Heads moved *and* ticks consumed
  ⇒ it ran live. Note the `dryRun: "false"` string form: it resolves live only because Forgejo coerces
  it against the input's declared `type: boolean` — under plain GitHub expression semantics a non-empty
  string is truthy and would select a dry run. That is a property of this forge build, not a guarantee,
  which is exactly why the empirical check stays mandatory rather than advisory. The status step is
  `always()`-guarded, so a dispatch whose toolchain setup dies still records its mode — an unrecorded
  dispatch mode is the same absence item #268 exists to end.
- **A dispatch returns HTTP 204 immediately but only queues — apply the empirical check only after the
  run starts.** A queued run is invisible in `/actions/tasks` (that endpoint lists jobs, and a job row
  does not exist until the job starts); use `/actions/runs?event=workflow_dispatch` to confirm the run
  exists, then poll until `status` leaves `waiting`. Measured 2026-08-29: a dispatch was written up as
  "did nothing" because `/actions/tasks` showed nothing new, when the run had simply been queued ~24
  minutes behind a long `app-e2e` job.

## Renovate PRs and branches — what not to do

- **Never hand-close a Renovate PR** — it marks the update rejected and Renovate stops proposing it
  until a dashboard tick revives it. If queued CI is in the way, cancel the runs instead; leave the PR
  for Renovate's own autoclose.
  **Measured exception, narrow: closing a `lockFileMaintenance` PR does NOT mark the channel rejected**
  (item #290, verified against renovate@44.52.0's dist) — `recreateClosed` is `true` for that class
  (`workers/repository/updates/generate.js`), so `check-existing.js` never looks for a closed PR. Act on
  this exception only deliberately; it does not generalize to any other channel.
- **Never hand-push to a Renovate branch.** Renovate detects the modification and can stop managing the
  branch. Use a `rebase-branch=` tick plus a dispatch instead.
- **After landing a `main`-side fix for a gate, tick `rebase-branch=` on every open Renovate PR that
  failed that gate, then dispatch once** — for an eligible PR the controller now does it (item #1300). `rebaseWhen: "conflicted"` means a fix landed on `main` never
  reaches a Renovate branch that does not conflict, so the PR keeps failing on something `main` already
  resolved. Measured 2026-10-09: #696 (a Python-only lock refresh) failed `sast` on an advisory `main`
  had allowlisted three days earlier, because its base was five days old. Compare
  `git merge-base origin/main origin/renovate/<branch>` against the fix's commit. The setting stays:
  rebasing every branch on every `main` merge would cost a ~35-minute `app-e2e` cycle per branch on the
  one runner.
- **A surviving `renovate/*` branch is not evidence of pending work — check ancestry before ticking.**
  `renovate.json` sets `rebaseWhen: "conflicted"`, which skips the `isBranchBehindBase` guard entirely;
  an already-merged branch is not conflicted either, so Renovate reuses it and opens a PR from the stale
  commit verbatim — and a reused branch also bypasses the branch budget, which is gated on
  `!branchExists`. Verify with `git merge-base --is-ancestor origin/renovate/<branch> main`, **not**
  `git diff --stat main...branch`, which prints nothing for an already-merged branch and reads as "no
  changes" rather than "already in main". `default_delete_branch_after_merge` (enabled 2026-08-29,
  item #290) removes most stale branches now, but only for merges through the UI button — an API-driven
  merge that omits `delete_branch_after_merge: true` can still leave one behind. That is exactly what
  happened on 2026-10-30: PRs #832–#835 were API-merged without the flag, their four
  `lock-file-maintenance*` heads came back as empty PRs #874–#877, and all four went red on `sast`.
  Since **item #879** the **branch reaper** (`.forgejo/workflows/branch-reaper.yml`, daily 02:30 UTC
  and on every push to `main`) deletes merged branches that head no open PR, so a stale ref should not
  survive to a window. It never touches a branch that heads an open PR — an empty PR still needs a
  `rebase-branch=` tick, as it did that day. The reaper fails closed (an unreadable open-PR listing
  deletes nothing, and unanswerable ancestry keeps the branch), leases each delete to the exact sha it
  classified, and leaves `main`, `openwiki-maintenance` and any tip younger than a 6-hour grace period
  alone.
- **`renovate/lock-file-maintenance` is hard-exempt from Renovate's own pruning, by exact name** —
  `finalize/prune.js` filters it out before `cleanUpBranches` ever sees it, so Renovate will never
  remove it, and `default_delete_branch_after_merge` plus the item #879 branch reaper are the only
  mechanisms that do (the one stale copy predating that setting had to be deleted by hand). The
  comparison is exact-name, so the **suffixed** group
  branches this repository actually produces — `renovate/lock-file-maintenance-cargo-deps`,
  `renovate/lock-file-maintenance-python-deps` — are **not** exempt; they are prunable by autoclose like
  any other branch.
- **Merging past a pending `renovate/stability-days` check needs all three conditions, and defaults to
  HOLD (item #298).** Branch protection treats the check as advisory, so the forge permits merging past
  it — this rule says when that is acceptable: (1) the wait *cannot* satisfy it (the pending state is
  structural — something resets the clock faster than it can run down — not temporal, where waiting
  works); (2) the posture has been measured first with the gate's own criteria and recorded on the PR
  (images: the `--severity CRITICAL --ignore-unfixed` recipe in
  [infra-image-scanning](./infra-image-scanning.md); packages: the SAST/audit gates on the PR); and (3)
  the update has security value now — it clears a live finding or unblocks a red gate on `main`.
  Impatience does not qualify. Use a **two-dot** diff (`git diff main branch`, not `git diff
  main...branch`) to see what a PR would still change — the three-dot form is against the merge base and
  lists changes `main` already has by another route.
- **Autoclose needs every dependency in a group satisfied — a hand-carry that is one version short does
  not close the PR, it silently shrinks or rebases it instead.** `finalize/prune.js` only ever considers
  a branch for the `- autoclosed` path once every upgrade in it is satisfied on `main`; a single
  unsatisfied member keeps the branch alive. Measured on PR #557 (2026-09-26): a hand-carry landed six
  of seven images at the exact digests proposed but left `ollama/ollama` one patch short with no
  recorded rationale, so the next dispatch **rebased** #557 into a fresh one-line PR instead of closing
  it. Verify a predicted autoclose with `git merge-tree --write-tree main <branch>` — a residual conflict
  names exactly the lines that still disagree — never by trusting a commit message's claim about its own
  content.
- **Clearing a conflicted Renovate PR does not have to wait for Friday.** `updateNotScheduled` (default
  `true`) gates **branch creation** only; `update/branch/index.js` bails on it solely there. An
  out-of-window run still *updates* a branch that already carries an open PR, and with `rebaseWhen:
  "conflicted"` a conflicted branch regenerates from scratch on that same out-of-window run. A
  `rebase-branch=` tick is still the deterministic route (it leaves a consumed-tick trace to read), but
  the window is not the obstacle it looks like.

## Dashboard checkbox reference (item #29)

Renovate rewrites the dashboard body on a schedule. Never edit its prose, retitle it, relabel it, or
close it — ticking a checkbox is the one sanctioned interaction, for a person and for the automerge controller alike.

| section | checkbox | what ticking does |
| --- | --- | --- |
| Pending Approval | `approve-branch=` | **required** — `dependencyDashboardApproval` groups are never proposed otherwise |
| Awaiting Schedule | `unschedule-branch=` | creates it on the next run, ignoring the Friday window |
| Rate-Limited | `unlimit-branch=` | creates it despite the PR budget |
| Pending Status Checks | `unpend-branch=` | opens the PR now, skipping the `minimumReleaseAge` cooldown — otherwise let it age out into Awaiting Schedule |
| Open | `rebase-branch=` | rebases/regenerates that branch on the next run — not schedule-gated |
| Other Branches | `other-branch=` | forces a PR for a branch that has none |
| Repository Problems | — | **read this** — Renovate reporting its own errors; the toolchain-missing warning appears here |

**Repository Problems is fed by WARNs, so a permanent expected WARN is remapped, not tolerated.**
`renovate-health.mjs` treats that section as its channel-death signal, so a WARN that fires every run
by design — the one `minimumReleaseAgeBehaviour: "timestamp-optional"` emits — would either train
readers to ignore the section or redden the digest weekly. `renovate.json`'s `logLevelRemap` demotes
that one message to `info`; the pattern matches the message, not the whole class, so a *different* WARN
still surfaces.

**Re-read the dashboard immediately before ticking — section and checkbox names change between runs.**
The same update has moved from `unlimit-branch=` under Rate-Limited to `unschedule-branch=` under
Awaiting Schedule to `other-branch=` under Other Branches across three runs in one day. A tick is a
one-character edit: read the body first, assert the target checkbox appears exactly once and is
untenanted, and assert the resulting body differs by exactly the number of characters intended.
The automerge controller is the one automated ticker (`rebase-branch=` for a retry or rebase, and
`unlimit-branch=` / `unschedule-branch=` after a shared failure is fixed); it ticks through
`scripts/lib/renovate-dashboard.mjs`, which enforces exactly that rule, and `dependency-batch.mjs
select-waiting` is the same tick for a person. A shared failure opened while the advisory check was failing counts as
fixed only when that check passes or a **newer** `main` commit is green on the context: `main`'s older green predates
the advisories. Each branch is re-requested once per `main` commit, at most 3 times per cause and update set (item #1383).

**A database MAJOR waits in Pending Approval, and ticking it is the migration decision.** Majors of
`postgres`, `mongodb/mongodb-community-server`, `redis`, `clickhouse/clickhouse-server`,
`opensearchproject/opensearch` and `langfuse/*` all carry `dependencyDashboardApproval`; the clickhouse
25.12 → 26.6 and redis 7 → 8 majors for the production Langfuse stack merged on a green CI on
2026-10-09 (PR #698), and `app-e2e` never starts the observability stack — so green said nothing about
either, and the four database images have required a tick on a MAJOR ever since. Before ticking, name
the stack the image runs in and how its data survives the move; the within-major patch stream stays
automatic, so only the major is gated. The observability postgres — one digest backing both Langfuse
and Unleash — used to be the exception: it was hard-held below 17 so a postgres major could not migrate
Unleash as a side effect, which kept it off this list entirely. Spec 081 US8b moved both databases to 18
together, discharged that hold, and left that pin resolving exactly like keycloak's and agent-db's
postgres, so no postgres is special any more — see
[ADR-0002](../decisions/adr-0002-stateful-major-upgrades.md). MongoDB had a `<9` hard hold for one
day (added 2026-10-23, item #819) and then the same treatment: spec 081 US8a removed the
ceiling, moved every mongo pin to 9.0, and left the major-approval gate in its place, so 8 → 9 is now a
tick like any other datastore major — see
[prod data tier auth](./prod-data-tier-auth.md) for the migration itself.

MongoDB is also the sharpest example of what "how its data survives the move" means for an *image*
major: 9.0's `mongod` runs as uid 1000 where 8.0.8's ran as 998, so a volume written by the older image
is foreign-owned and 9.0 refuses to start (`Unable to read the storage engine metadata file …
storage.bson`). Every MongoDB service that mounts `/data/db` now starts as root only to re-own that
directory and then drops to the image's `mongod` user with `setpriv` before `mongod` runs; the
`mongo-data-owner` wrapper is byte-identical in all four compose files and is covered by its own guard
test, which executes it against stubs so the assertion is about what it does rather than how it is
spelled.

**Which credential does what (measured 2026-10-09).** Ticking edits item #29, which needs the
issue-scoped token (`MCM_FORGE_ISSUE_TOKEN`). The `git credential fill` token answers `token does not
have at least one of required scope(s): [read:issue]`, and through `jq .body` that reads as a `null`
dashboard rather than a refusal. That second token is the one that dispatches `renovate.yml` and merges
PRs. One session, two tokens: pick by endpoint.

**Whose token is whose (feature 118).** The automated side has three accounts, each named once in the
automerge policy's `accounts`: `mcm-renovate` (`accounts.dependencyBot`, secret `RENOVATE_TOKEN`: a restricted
account, Write on this repository only, off `main`'s push whitelist, a token with `read:user`,
`read:organization`, `write:repository`, `write:issue`), `mcm-automerge` (`accounts.automerge`,
`DEP_AUTOMERGE_TOKEN`) and the CI digest poster (`accounts.ciDigest`, `CI_DIGEST_TOKEN`, still the owner: item
#1260). A session's own tokens are the owner's, not any of these.

## Pinned toolchains (item #307)

A floating reference means no version, no classification, no reproducibility; a pin with nothing
maintaining it just trades a floating reference for a rotting one. Every pin below is exact, the same
at every site, and tracked by something that will move it.

| tool | the pin lives in | how Renovate sees it | grouped? |
| --- | --- | --- | --- |
| **Rust** | `rust-toolchain.toml` (`channel`) + devcontainer `--default-toolchain` arg | built-in `rust-toolchain` manager + a customManager for the devcontainer half (same depName/datasource) | yes — `ci tooling` (`rust major` for majors) |
| **semgrep** | `scripts/sast-scan.mjs` (`SEMGREP_PIN`) | customManager, `pypi` | no |
| **cargo-audit** | `scripts/ci-install-rust-audit.sh` (`CARGO_AUDIT_VERSION=`, sha256 beside it, item #1114, moved in the same branch by the checksum refresh) and the toolchain image | customManager, `github-releases` `rustsec/rustsec` | no |
| **rustup-init** (every CI job) | `scripts/ci-install-rustup.sh` (`RUSTUP_VERSION=`, sha256 beside it; items #1114, #1119) | customManager, `custom.rustup-dist` | no |
| **pip-audit** | `scripts/sast-scan.mjs` (`PIP_AUDIT_PIN`, item #1120) | customManager, `pypi` | no |
| **python** (interpreter minor) | `agents/movie-assistant/.python-version` — docker `allowedVersions` ceiling is derived from it | 1 pin + 8 image refs share depName/datasource with pyenv; `requires-python` floors and 4 lockfiles ride other paths | yes — `docker images` (`python major` for majors; `python toolchain`, item #366, before feature 117) |
| **uv** | one version string repeated at every site (3 install-script URLs + 6 `setup-uv` inputs + 4 image tags) | customManager (`github-releases`) for script/action shapes; built-in docker manager for image tags | yes — `ci tooling` (`uv major` for majors) |
| **docker compose**, **PowerShell** (dev container) | `.devcontainer/toolchain.Dockerfile` (`DOCKER_COMPOSE_VERSION`, `POWERSHELL_VERSION`) | the annotation-driven customManager reading `# renovate: datasource=… depName=…[ extractVersion=…]` | no |
| **gradle**, **Android command-line tools**, **Spec Kit**, **ccusage** | `.devcontainer/toolchain.Dockerfile` and `scripts/lib/cc-usage/write-oracle.mjs` | deliberately not managed, each with a written reason in `.forgejo/version-pin-exclusions.json` | — |

**The advisory check runs first (feature 117).** `renovate.yml`'s `advisory-check` job scans main with
the SCA scanners and the `sast` gate, posts the non-required `dependency-advisories` status, and files
one backlog item per blocking advisory. `renovate` needs it but runs whatever it concludes, so on the
Friday run the check is minutes old when the window opens. A red advisory job reddens the run, so
`renovate-health.mjs` judges the window run by its `renovate` job, paging the repository-wide job rows until
it reaches them (one page missed them after a busy window, item #1295).

**Checksum-pinned installers carry their checksum (feature 117).** Seven `scripts/ci-install-*.sh`
(Trivy, rustup-init, cargo-audit, Docker Compose, Maestro, PowerShell, cargo-llvm-cov) pin a
`(version, sha256)` pair whose `*_SHA256_FOR` names the version the hash was taken for, and their
managers move the version alone. One packageRule gives every installer-pin dep a `postUpgradeTasks`
step, `node scripts/refresh-pinned-sha256.mjs --write`, run once per branch and committing only the
installers; `RENOVATE_ALLOWED_COMMANDS` in the workflow allows that command and one other (the digest
restamp, feature 121). The script writes a
hash only when the download equals the publisher's; otherwise it writes nothing, Renovate flags an
artifact error, and the stale `*_SHA256_FOR` keeps the PR red. `--check` (guardrails) also fails on a
pinned installer missing from the script's `PINS`, and the workflow guard derives the installer deps
from `customManagers` so none can lack the step.
Each is proposed only from a source listing RELEASED versions (item #1337): rustup from
`custom.rustup-dist` (`release-stable.toml`, since rustup tags before it publishes the checksum),
cargo-audit from `rustsec/rustsec` GitHub releases (crates.io can list a version first), the rest from
`github-releases`; `checksum-pin-datasource.guard.test.mjs` refuses `github-tags` and `crate`.
`--check` reads the GitHub releases API with `RENOVATE_GITHUB_COM_TOKEN` (anonymous 60/h is shared by every
job on the runner's IP, and ran out on 2026-12-24, item #1342); a rate-limited request prints "not checked,
which is not a checksum disagreement" and exits 3, which still fails the check — re-run after the reset.

**The Renovate run pins its own runtime, and that pin is not about `engines`.** The runner's
`ubuntu-latest` container ships Node 22; renovate 44.14.12 raised `engines.node` to `^24.11.0` *inside*
the pinned major, so from 2026-08-09 every run logged `npm warn EBADENGINE` and then `ERROR:
Unsupported node environment detected` and exited 1 — this was the only workflow in the repository with
no `setup-node`, which is exactly why it inherited a runtime nobody had chosen. `renovate.yml` now pins
the same Node every other job runs (26 since item #992), and that step must stay **before** the pnpm
install (`scripts/install-pnpm.sh`, formerly `corepack enable`), because npm installs pnpm into whichever
Node is on PATH at the time. A guard test asserts both
the pin and the ordering, and `check-toolchain-consistency.mjs` validates the version against
`engines.node`. A Node bump can still arrive as three PRs (workflow `node-version` entries ride
`ci tooling`, the controller workflow's rides `automerge controller`, a Dockerfile `FROM node` rides `docker images`). A patch/minor split is harmless; a
**major** split fails the gate (item #992 — one Node major across the images, every setup-node and the
Playwright image), so each Renovate major half arrives red on purpose: hand-write the major as ONE
change that supersedes both branches.

**Rust: the devcontainer needs an image rebuild after any toolchain bump.** `cargo`, `rustc`, and
`nx test mc-service` fail in the dev container immediately after a bump lands, because rustup keys
toolchains **by name** — the image installs one named `stable-…`, and a file naming an exact version
asks for a different toolchain, even though the underlying compiler bytes are identical — and
`static.rust-lang.org` is not on the dev container's egress allowlist, so the resulting fetch cannot
succeed. The fix ships automatically: the same Renovate PR (`ci tooling`, or `rust major`) moves `rust-toolchain.toml`
**and** `.devcontainer/toolchain.Dockerfile` together (that is what the grouping rule is for), and
`devcontainer-image.yml` is path-triggered on the Dockerfile, so merging the PR rebuilds the image with
a matching toolchain name. **The only manual step is pulling the rebuilt image.** CI is unaffected — it
installs rustup fresh with `--default-toolchain none` on a runner with open egress.

**Python (history): until feature 117 the `python toolchain` rule's POSITION in `packageRules` was
load-bearing.** Feature 117 removed the rule — the python pin rides `docker images` and digests keep their own
`digest pins` branch, which the guard pins. It had to sit **after** `docker base images` and **before**
`docker digest pins`. Measured across local dry-run
lookups: placed after `docker digest pins`, all eight digest refreshes silently migrate onto
`renovate/python-toolchain`, sharing a branch and upgrade key with the eight minor updates — the
`#308/#350` silent-drop shape, which left the python base-image digest never refreshing. The
`requires-python` floors (`>=3.13`) are deliberately excluded from the group: they are compatibility
ranges the code already supports, not deployment pins, and joining them would turn a range into a
decision. A guard test asserts both the ordering and the exclusion.

**Python: does an interpreter minor need the four `uv.lock` files regenerated? No — and no check needs
adding.** A uv lock is *universal* across its `requires-python` range, and that range already admits the
new minor, so the existing lock resolves unchanged. (Renovate would produce no lockfile update for such
a move in any case: it re-locks only manifests it has itself edited, and this move edits none.) **The
check that fails if the interpreter and the locks ever disagree already runs**: `uv sync --frozen
--no-dev` inside all four image builds — `--frozen` means *do not update the lockfile; error if it is
out of date* — via `scripts/agent-stack.mjs` (which names all four Dockerfiles) under `pnpm nx up-agents-prod`
in `app-ci`. Verified on the 3.13 → 3.14 move: all four images built, `Installed 44/44/47/169 packages`.
Do **not** check this with `docker build -q`: it suppresses the output and leaves exit 0 as the only
evidence, which cannot distinguish "uv resolved N packages" from "a cached layer replayed". Use
`--progress=plain`, and `--no-cache` when the layers are warm.

**uv: one version string, one source of truth, deliberately not a shared file.** The string is
repeated at every site (install-script URL path, six `setup-uv` inputs each marked with a
`# uv-version` comment so the manager's matchString claims only that key, and four image tags), held
together by one customManager plus the uv packageRule (`ci tooling`, and `uv major` for majors; the `uv pin`
group before feature 117), and asserted equal across every site by
`renovate-workflow.guard.test.mjs`. It is not a shared file because `astral-sh/setup-uv`'s `version:`
input is an Actions expression and cannot read a repository file — a file would leave the five action
sites unpinned, reproducing the exact drift the pin exists to prevent.

## Version holds, permit-lists and approval gates

A hold is expressed as `allowedVersions`, **never** `enabled: false`, because the digest refresh of the
tag we already run is the security patch stream for that image: disabling the dep would strand it, while
a ceiling blocks only the version move and leaves the dep in its group. What a hold cannot express —
"not never, but not by accident" — is `dependencyDashboardApproval` instead.

| dep | hold | why |
| --- | --- | --- |
| `hashicorp/vault` | **none** — a major now takes `dependencyDashboardApproval` | the `<1.19` ceiling ran 2026-08-30 → 2026-10-20 and is discharged: the refs moved to `2.2`, which scans with zero fixable Criticals (1.21 added two pgx ones on top of the libcrypto3/grpc pair), and the three `vault:1\.18` allowlist entries were deleted in the same change, so the scan gate alone now blocks a worse image |
| `python` | `<3.15`, derived from `agents/movie-assistant/.python-version` | the interpreter minor is a toolchain decision, not a base-image sweep; the guard derives the ceiling from the pin for **both** managers and fails when they disagree, so raise them together |
| `openpolicyagent/opa` | permit-list `/^\d+\.\d+\.\d+(-debug)?$/` | OPA publishes thousands of tags including `-dev`, `-rootless` and `-static`; a denylist goes stale the moment upstream invents a fourth, so the list of what IS allowed is closed |
| `postgres`, `mongodb/mongodb-community-server`, `redis`, `clickhouse/clickhouse-server` | major only, `dependencyDashboardApproval` | added 2026-10-09: PR #698 merged clickhouse 25.12 → 26.6 and redis 7 → 8 on a green CI that never starts the observability stack, so a database major became a tick. The observability postgres, once hard-held below 17, now rides this rule like keycloak's and agent-db's; MongoDB's one-day `<9` hold (added 2026-10-23, item #819) was discharged into this gate by spec 081 US8a. Patches, minors and digest refreshes stay automatic |
| `opensearchproject/opensearch`, `langfuse/langfuse`, `langfuse/langfuse-worker` | major only, `dependencyDashboardApproval` | the ceilings were lifted (features 071/072) once the gate cleared, and what replaced them is a tick — see [ADR-0002](../decisions/adr-0002-stateful-major-upgrades.md) |
| `@babel/core`/`@babel/runtime`, `typescript`, `@react-native-async-storage/async-storage` | major only, `dependencyDashboardApproval`, **one group per hold** | feature 081 US5: each major is pinned by something outside its own ecosystem — the Expo SDK's transpiler preset, the lint parser's `typescript` peer range, and `bundledNativeModules.json` for the native module (the `jest`/`babel-jest`/`@types/jest` hold of the same shape was lifted at the SDK 58 move, feature 087). A branch's approval is `upgrades.some(...)`, so a held major left inside `js majors` would put every js major behind one tick and release them all together |
| majors of the keyed `pnpm-workspace.yaml` overrides | `enabled: false` | a keyed security override's value is a floor **capped at its own major**; Renovate reads that value as a direct range and widens the cap to the newest major, handing a dependent a major it never declared. A rejection, not a hold: patches and minors stay open, and `check-override-consistency.mjs` fails any value cap past `<key major + 1>` as the second line |
| `actions/upload-artifact` | `<4` (item #912) | this forge's runner refuses v4+ before it uploads anything (`GHESNotSupportedError`), measured on both runner labels — the fourth measurement of the same fact |
| `java-jdk` (from `actions/setup-java`) | `/^17\./` (item #913) | an Android toolchain decision: the JDK must match the Expo SDK's Gradle/AGP template, and SDK 58's React Native gradle plugin still builds with `jvmToolchain(17)` (re-checked 2026-11-07) |
| `@copilotkit/*` (minor + major) and 0.x Cargo minors | `dependencyDashboardApproval` | a breaking upgrade cannot be made green by config, so without approval it arrives red every week and crowds out routine work; **patch stays routine** so a security patch is never gated behind a human tick |

**The pnpm hook needs `allowScripts`.** Renovate passes `--ignore-pnpmfile` unless its global `allowScripts`
is on, and CI then rejects its lockfiles (`ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`), so the Run Renovate step sets
`RENOVATE_ALLOW_SCRIPTS: 'true'`. Package install scripts stay off through `ignoreScripts`, which defaults to true and
must stay so. Item #1223 removes the hook and the setting together.

**A hold can be discharged, and a discharged hold is replaced rather than deleted.** Five ceilings have
now gone this way — vault (`<1.19`), opensearch (`<3`), langfuse (`<4`), the `matchFileNames`-scoped
observability postgres (`<17`) and MongoDB (`<9`, held for one day) — and in each case the successor is
a `matchUpdateTypes: ["major"]` + `dependencyDashboardApproval` rule, because the real requirement was
"not by accident", not "never". A hold someone deleted and a hold deliberately discharged look identical
from the absence of `allowedVersions`, which is exactly why the guard test asserts the successor gate and
the reasoning, not just the missing ceiling. A discharged ceiling left behind is worse than a missing one:
a stale `<17` blocks the version actually deployed, and a stale `<9` would make Renovate propose a
MongoDB *downgrade*.

**The `java-jdk` ceiling is a regex on purpose, and that is the one hold shape worth copying.** This dep
uses `semver-partial` versioning, and Renovate tries the dep's own versioning before npm semver:
`semver-partial` *coerces* `<18` to `18.0` and matches only `18.0.x` — so the intuitive
`allowedVersions: "<18"` admitted exactly JDK 18.0 and blocked 17, and the 2026-10-17 dashboard proposed
`java-jdk 17 -> 18` straight through the hold. A regex is evaluated before any versioning, so `/^17\./`
means what it says. The guard models `semver-partial`'s own matcher and asserts both halves: 17.x
patches still flow, and 18.0.2/21/25 are refused. **Item #913 also fixes where it moves**: the JDK is an
Android toolchain pin that has to match what the Expo SDK's Gradle/AGP template asks for, so it moves in
the Expo SDK PR that changes `jvmToolchain`, never with `actions/setup-java` — re-check at each SDK move
and lift only when that plugin leaves 17.

**`actions/upload-artifact` stays below v4 (item #912), and the measurement is a probe, not a release
note.** v4+ refuses any non-github.com server before it uploads anything, so a Forgejo release note
claiming support does not lift the hold. The measurement is a two-label probe — the same job, same
payload, `upload-artifact@v3` as the control — and the error text was read by running the v4+ dist
against this forge's server URL, because the forge serves no job log. Lift it by re-running that
two-label probe and reading the step outcome, never by reading a changelog. A digest refresh within v3
is still wanted, which is why this is `allowedVersions` and not `enabled: false`.

**Both CI-action holds must stay AFTER the `ci tooling` group rules**, because the last matching rule
wins: placed earlier, the group rule pulls the dep back out and the ceiling stops applying. The guard
asserts the ordering, that neither hold strands the dep out of its group, and — as the control — that
neither ceiling leaks onto `actions/checkout`, `setup-node`, `astral-sh/setup-uv` or `node` on the
`node-version` datasource.

**Tamagui is the lockstep-pin case the broad npm rules would otherwise split.** Every `tamagui` /
`@tamagui/*` specifier in both workspace manifests (`frontend/mcm-app/package.json` and
`packages/design-system/package.json`) is an exact version and both manifests agree, with one
group per track (`patch and minor` off the major track, `tamagui major` on it) and `rangeStrategy: pin`. Measured 2026-10-16: an open
`@tamagui/font-inter >=2.0.0` range let a lock regeneration pull `@tamagui/core@3.0.13` into the lock
beside 2.7.7 with no PR and no review — which is why the rule carries no `matchUpdateTypes` and must be
ordered after `patch and minor` and `js majors`. The guard resolves each update through the **same**
`resolvedGroupName()` model `renovate-workflow.guard.test.mjs` uses
(`scripts/lib/renovate-package-rules.mjs`), so "one group" means the group Renovate actually resolves,
not a rule that merely names the package.

The guard has since grown two invariants beyond the pin itself. A declared tamagui
`peerDependencies` range must be bounded to the installed major (`>=3.0.0 <4`) — an open peer range
admits the next major without review. And the lock must hold exactly **one instance**, not merely one
version: pnpm gives each peer-context suffix (`@tamagui/web@3.0.18(aaa)`) its own snapshot directory,
so two peer contexts of the *same* version are two style registries at runtime — the blank page the
Tamagui guide warns about. That check counts `snapshots:` keys only, so `pnpm dedupe` is the fix; it
fails on zero matches too, so a parser that stops reading the lock cannot pass silently.

## Silent failure modes

None of these produce a red build or a searchable error. They produce absence, and absence reads as
"nothing to do."

- **A channel whose toolchain is missing dies silently.** Renovate shells out via `execa` to
  regenerate a lockfile; if the binary is not on PATH, `execa` rejects and Renovate suppresses it to one
  `WARN: execa promise rejection suppressed` line under Repository Problems — no PR, ever. Measured
  2026-08-28 (item #218): the `pep621` channel created nothing for weeks until `uv` was added to
  `renovate.yml`'s toolchain steps. Rule out "nothing to refresh" by running the tool by hand
  (`uv lock --upgrade --dry-run`, `cargo update --dry-run`) before believing a channel is idle. A new
  manager means a new toolchain step: the job provisions pnpm (`scripts/install-pnpm.sh`), Rust (rustup) and uv.
- **The health digest used to read "Healthy" from the wrong signal, twice (items #485, #563, now
  folded together).** It originally read only the advisory `renovate/stability-days` column, which
  missed both red **required** PRs (2026-09-04) and a red main CVE sweep (2026-09-18: the digest posted
  Healthy while `main` had been failing the weekly sweep for five hours and PR #478 was unmergeable on
  exactly that failure). It now also checks branch protection for any open Renovate PR blocked by a
  required context, and the CVE posture of `main`. A second defect (#563) then surfaced: it read only
  the newest **scheduled** sweep run, so a fix that merged and passed on `main` between crons still read
  as red for up to six days. It now reads the newest run of that workflow on `main` by schedule **or**
  push, names which event it read, and uses `prettyref` (not `head_branch`, which is `null` on every run
  this build returns) as the branch discriminator so a red push run on a Renovate branch is never
  offered as `main`'s posture.
- **The release-age cooldown does not cover transitives dragged in by a lockfile regen.**
  `minimumReleaseAge: 3 days` gates the package Renovate proposes, not what pnpm 11 independently
  verifies at install. Measured on PR #263: a compliant dependency bump resolved a transitive published
  1.7 hours earlier and reddened six required contexts at `pnpm install`, none about the actual change.
  **Handling: wait** — the transitive ages past the cutoff and a re-run passes. **Decided (item #271):
  this friction is accepted, not mitigated** — it is infrequent, fails loudly and safely, and is a
  two-minute diagnosis with this runbook. **The same cutoff also DELAYS a fix, silently**, which is the
  direction that has no error: measured 2026-10-09, a refresh forced ~24h after a fix landed resolved
  the release *before* it and left the vulnerable version in place, while the same refresh re-forced at
  13:41Z picked the fix up. So check the fix's publish time (`npm view <pkg> time`) before forcing a
  refresh, and **confirm the resolution in the regenerated lockfile** — a refresh that merely ran is not
  proof it resolved the fix.
- **uv now holds the same 3-day cutoff; cargo does not (item #1187).** Until 2026-12-05 only pnpm
  (`minimumReleaseAge: 4320`) enforced it at resolution: the 2026-12-04 refreshes locked 29 Python
  releases (one ~3 h old) and 14 crates younger than 3 days. Each uv project's `[tool.uv]` now sets
  `exclude-newer = "3 days"`, recorded in `uv.lock` as `exclude-newer-span = "P3D"`, so every `uv lock` —
  Renovate's too, which runs the same pinned uv — honours it, and `uv lock --check` stays stable over time.
  Adding it moved 18 locked packages back one release (pip-audit clean). The guard finds every committed
  `uv.lock` via git and fails on a missing, shorter or un-relocked setting. A uv security fix younger than
  the cutoff gets a per-package `exclude-newer-package` exception with the advisory named — never delete
  the setting; the 12 h security wait being shorter than 3 days means such a PR can fail its `uv lock`
  until then. Cargo has no publish-time filter and is an accepted residual (below).
- **A group rule governs UPDATES, not lockfile re-resolution — so lockstep packages are pinned
  EXACTLY.** `lockFileMaintenance` re-resolves every manifest **range** and no `groupName` applies to
  it, so a ranged member of a lockstep pair moves alone on a refresh and the group rule never sees it.
  Measured 2026-10-09: PR #695 moved `@playwright/test` (declared `^1.59.1`) to 1.64.0 while the app-ci
  image stayed on `v1.63.0-noble`, and `app-e2e` ran **zero tests** — the `#199` shape, from the one
  channel the Playwright grouping rule (then `playwright pin`) cannot govern; an earlier refresh had already left three Nx versions
  on one tree with nothing checking it. `nx`, every `@nx/*` and `@playwright/test` are now pinned
  exactly in every manifest and every `@nx/*` must equal `nx`, with `check-toolchain-consistency.mjs`
  (in `guardrails / naming`) failing on a range or a disagreeing plugin — so loosening a pin back to `^`
  is caught at review rather than on the next refresh.
- **Extraction is not grouping.** A `customManagers` entry makes Renovate *see* a second copy of a
  version; it does not make both copies move in one PR. Paid for three times: nx, the Playwright image
  tag, and the pnpm/Dockerfile pins — each needed its own `packageRule` matching both managers, ordered
  after the broad rules. The guard test asserts the *resolved* group for each pair, since a rule that
  merely mentions the package passes a weaker check. The newest instance is the OpenWiki generator's own
  tree (item #704): a customManager extracts the `openwiki` pin from `.devcontainer/toolchain.Dockerfile`
  while the npm manager reads `tools/openwiki-generator/package.json`, so one rule pair (the reviewed `openwiki generator` since 2026-12-26,
  and `openwiki generator major` for majors) has to join them on every version track — with a control asserting that `mermaid` in the app
  manifest and `yaml` in the root manifest are not swallowed, that the generator manifest is not
  hidden by an `ignorePaths` glob, and that the Dockerfile matchString hits exactly once.
- **A pinDigest colliding with a version update on the same branch is DROPPED, silently (item #308,
  widened by #350).** `branchify.js` de-duplicates upgrades per branch on
  `${packageFile}:${depName}:${currentValue}`; a second update for that key with a different `newValue`
  is dropped outright, at INFO, with no dashboard trace. Every docker update shared one branch, so a
  version bump and a digest pin of the same image collided and the pin lost. Fixed with a separate
  `docker digest pins` packageRule scoped to `pinDigest` — then widened to `["pinDigest", "digest"]`
  once a routine `digest` **refresh** was found colliding the same way (a refresh always shares its key
  with any version update of the same image, so it needs the same separate namespace as the initial
  pin).
- **A release with no `releaseTimestamp` is pending FOR EVER under any cooldown, and a mixed group
  drops it silently.** `minimumReleaseAgeBehaviour` defaults to `timestamp-required`; the docker
  datasource supplies a real timestamp only for Docker Hub, so every ghcr.io/quay.io tag and every
  `pinDigest` is permanently pending under a cooldown. When a group mixes a non-pending half with a
  pending one, Renovate ships the ready half and silently strands the rest every run. **Fixed for `uv
  pin` via `minimumReleaseAge: null`** on the rule that groups both halves; **fixed for ghcr.io/quay.io
  generally via `minimumReleaseAgeBehaviour: "timestamp-optional"`** (items #349/#350). **Docker Hub
  deliberately keeps `timestamp-required`**, since its timestamps are real and widening the rule there
  would silently disable the cooldown for the one registry it actually works on.
- **Docker Hub's anonymous tag API 403s from page 11, and one 403 discards every timestamp for that
  image.** Renovate's default `dockerMaxPages` (20) reaches page 11 on any image with enough tags on a
  cold cache, gets a 403, and the entire timestamped result is discarded in favor of the (timestamp-less)
  registry tag list — permanent "Pending Status Checks" that reads exactly like a cooldown that never
  elapses. **Fixed by capping `RENOVATE_DOCKER_MAX_PAGES: '10'`** on the Run Renovate step (`dockerMaxPages`
  is `globalOnly`, so it cannot live in `renovate.json`; a guard test asserts ≤ 10). **Reproduction trap:**
  Renovate keeps a 30-minute package cache — a local re-check right after a failed fetch can serve the
  stale failure from cache and hide the fix; point `RENOVATE_CACHE_DIR` at a fresh directory for any
  re-measurement.
- **A DIGEST-class update ages against the wrong timestamp entirely (item #412).** `pinDigest` and
  `digest` updates are aged against `newestMatchingVersionTimestamp` — the timestamp of the newest
  release matching the *current* value from the **version** lookup — not the tag's own
  `tag_last_pushed`. Images with tags far outside the newest-1000-tag window `dockerMaxPages` allows, or
  tags that are not versioned releases at all, never get a timestamp from that lookup and so never get
  their digest refreshed. Diagnose by reading the resolved `minimumReleaseAgeBehaviour` in a debug run's
  logged object, not by counting `no releaseTimestamp to age against` lines — that line fires under
  both `timestamp-required` and `timestamp-optional` and says only that a timestamp was absent, not that
  anything stalled. Since feature 121 the `timestamp-optional` exemption no longer reaches a digest refresh in
  a Dockerfile or compose file (next entry); it covers first pins and digests elsewhere.
- **A tag rebuilt faster than the 3-day cooldown never refreshes its pin (feature 121, item #1313).** Renovate
  sees only a tag's current digest, so every rebuild restarts the clock. A step of `renovate.yml` before
  Renovate (`scripts/digest-recorder.mjs record`) now writes each pinned tag's digests to the bot-only data
  branch `renovate-digest-record`: an append-only `history`, and a `releases` list of the ones still served, each
  aged from the later of its push time and the moment it was first seen. The step is `continue-on-error`, so a
  failure shows in its log and in the weekly health digest's "Matured digests" section, which also reports missed
  runs and each pin's age. It writes nothing at all once somebody other than the bot has committed to that branch. A regex manager serves the record as releases, so Renovate proposes the newest digest that has
  aged 3 days, on the `digest pins` branch; the docker managers move tags only. Each pin carries its digest's
  time on a `# renovate-matured:` line directly above it: after changing a pin by hand, run
  `node scripts/digest-recorder.mjs restamp --write`. A pin without a stamp fails
  `scripts/check-matured-digest-coverage.mjs` in guardrails, because nothing would refresh it. A dispatched run
  cannot test these rules on a branch, since Renovate reads `renovate.json` from `main`; the runbook has the
  local dry run that can. A pin whose current digest the record does not list as served shows as a lookup
  warning on the dashboard; it blocks nothing, and for a new pin it ends at the next recorder run. **The datasource
  (format and URL) lives only in `renovate.yml`**: Renovate merges `customDatasources` one level deep, so a
  `digest-record` entry in `renovate.json` replaces it whole and every lookup answers `no-result`. That is why no digest
  pin was proposed from 2026-12-21 to 12-26 (27 such dashboard lines), and the coverage gate now fails such an entry.
  **Renovate reads the record at the commit the recorder verified, never by branch name (item #1336).** The step
  outputs `ref`, and `renovate.yml` puts it in the record's URL. After a foreign commit, or when any record file is
  not JSON or breaks the contract, there is no ref (`unverified`), so Renovate reads no record that run. The author
  check is only as strong as the branch protection, so the weekly digest checks the live rule. It marks ⚠️ unless
  push is `mcm-renovate`'s alone, admins included (`apply_to_admins` was off when measured on 2026-12-24).
- **A manager that matches no FILES is indistinguishable from one with no work (item #412).**
  `docker:pinDigests` sat in `extends` while a family of compose files went un-pinned for a year, because
  the docker-compose manager's basename regex requires the file to start with `compose` or
  `docker-compose` — this repository's `<thing>.compose.yaml` files never matched. Diagnosable by
  grepping a debug run for a known image reference from that file: zero hits means the file was never
  seen, which is a different question from "why no update." Fixed by adding a top-level `docker-compose`
  key, not by renaming the files (a rename just moves the trap).
- **A packageRule can target packages that NOTHING EXTRACTS (item #560).** A rule can resolve cleanly
  and its guard test can pass against a synthetic dependency while the rule proves nothing, because no
  customManager exists to feed it real data — the minio `MINIO_TAG`/`MC_TAG` case sat unbumped for a
  year with a green guard the whole time, because the guard asserted the rule's resolution, not whether
  Renovate had ever extracted the dependency. The fix is to read the Dependency Dashboard's *Detected
  Dependencies* counts, not the config, and a guard needs to assert visibility, not configuration. That
  case ended with feature 080, which retired the from-source build for the upstream `rustfs/rustfs`
  object store — a digest-pinned Docker Hub pull in three compose files — and the guard now asserts that
  every file pinning it is **extracted**, not merely that a rule names it.
- **`cmd1 && cmd2` under `bash -e` hides the second command's failure-to-run (item #562).** A step body
  of two gate commands reports one outcome; if the first throws, `bash -e` never runs the second, and
  that looks identical to "both ran and found nothing." This hid an entire expiry-check tier for two
  weeks. Reproduce a CI step exactly (`bash -e -c 'cmd1 && cmd2'`), not each command in isolation, and
  test against a clean checkout — gitignored local state can mask the defect that only a fresh checkout
  exposes.

## The config validator — a different failure class than the guard test

**A local Renovate install takes `npm_config_ignore_scripts=true` (item #1334).** On the dev container's glibc 2.36,
re2's prebuilt binary does not load, and the fallback compiles it with one compiler per CPU. That measured 5.2 GB
at 20 CPUs; with the flag it peaked at 1.3 GB with no compiler. Without re2, Renovate uses JavaScript regexes, so CI,
which keeps the real install, is the authority on regex validity. The runner image (`node:22-bookworm`, also glibc
2.36) presumably compiles too: the validator step's p50 is 64 s against a 27 s cold run in August. That cost is
accepted, because the step takes about a minute and has a 10-minute timeout.

`renovate-config-validator` catches unknown or renamed keys — the class no guard test can, because
nothing has fired yet to enumerate. It only catches that class with **both** `--strict` and
`--no-global`: without `--no-global` the file validates as a *global self-hosted* config (the wrong
shape entirely), and without `--strict` a needed migration is a warning, exit 0, on precisely the class
the check exists to catch. It runs in two places on the EXACT release the live run uses: a required,
unconditional job in `guardrails.yml` on every PR — including the PR that bumps the Renovate version,
which therefore validates the config with the new release before it merges — and a pre-run step in
`renovate.yml` as the backstop. Every `renovate@` call reads `.forgejo/renovate-version` (item #1126),
and a guard test fails on any other `renovate@` literal, so the validator can never certify a config
against a grammar the run does not use. The validator job also pins the **same Node** as the run
(a guard test asserts the two `node-version` pins are equal), because renovate@44 raised `engines.node`
inside the pinned major and a validator on a different runtime would be certifying a config against a
runtime the run does not have. **Exact-patch pinning was tried once and reverted**
(item #631): both invocations were pinned to `renovate@44.131.0` from 2026-10-02 to 2026-10-10 because
renovate 44.131.1–44.132.1 depended on a `@yarnpkg/core` published with a Yarn-only `patch:` spec that
npm cannot install (`EUNSUPPORTEDPROTOCOL`) — under `npx` that failure exits 1 printing nothing but the
path to npm's log. Every release from 44.132.2 on is back on `@yarnpkg/core` 4.9.1, so the pin went
back to the major on 2026-10-10 (44.149.2 installed). Since item #1126 the pin is exact again, but
managed: Renovate proposes each release (3-day `minimumReleaseAge`), and an uninstallable one fails its
own bump PR's validator instead of a live run. It does not replace the guard test — the two
catch different failure classes: the validator catches a key Renovate does not know at all; the guard
test catches a key Renovate knows but ignores depending on where it is written (for example,
`prPriority` set inside `lockFileMaintenance` instead of at the packageRule level).

**The validator job is deliberately NOT path-gated, and that reverses the proposal that created it.**
The plan assumed the ~240 MB `npx` pull was too heavy to run on every PR; measured, a **cold** run took
**27 s** wall-clock, in a workflow whose `naming` job already runs `pnpm install --frozen-lockfile`. A
path filter would have bought seconds and cost the property that matters — that a green board means the
validator *ran*. The guard test asserts the job carries no `if:` and no `needs:`, so a future "make it
conditional" edit reddens rather than going quiet.

## The version-pin guard (item #1128)

A pin no manager sees ages silently. Before this guard, every such pin was found by someone reading
the right file, and two (docker compose, PowerShell) carried `# renovate:` annotations that no
manager read. `node scripts/check-version-pins.mjs` runs in guardrails' `renovate-config` job (required,
unconditional, offline, Node built-ins only) and fails a PR adding a pin nothing accounts for. It
prints every pin with its manager or reason, on green runs too.

- **Scanned** (tracked files only): workflows; `scripts/**/*.{sh,mjs,ps1}` except `scripts/__tests__/`;
  Dockerfiles; `.devcontainer/**`. Never `*.md`, `specs/`, `docs/`, fixtures or `*-lock.json`. Manifests,
  `FROM` and `uses:` are left to Renovate's built-in managers.
- **Three shapes**: `assignment` (an UPPER_SNAKE name with a whole `VERSION`/`PIN` token, and a dotted
  value; a digits-only value counts outside JS, which catches build numbers but not format versions);
  `action-input` (a `version`/`*-version` key in a step's `with:`, block or flow form); `command-spec`
  (`tool@1.2.3` / `tool==1.2.3`, in shell contexts only). A version inside a URL path is out of sight.
- **Managed** means a customManager's `matchStrings` **captures `currentValue` on that line**: a file
  pattern alone is the nx #194 shape and does not count. setup-node/python/go and setup-uv inputs count
  via Renovate's built-in github-actions table, which is re-read on a Renovate major. An unsupported
  manager feature exits 3 rather than guessing.
- **Remedies**, in order: annotate a Dockerfile `ARG`/`ENV` with
  `# renovate: datasource=<d> depName=<n>[ extractVersion=<e>]`, or add a customManager. Otherwise add
  `{file, name, reason}` to `.forgejo/version-pin-exclusions.json`: exact names, and a reason of 20+
  characters saying why a manager is wrong (something else owns the version, or the upgrade is a
  reviewed procedure). "Not worth a manager" is not a reason.
- **Exclusions cannot rot**: a stale entry (no pin), a redundant one (the pin is now managed) or an
  invalid one (a wildcard, a short reason, a duplicate) fails the check. Exit 3 means the check could
  not run, and is never reported as a finding.

## Automatic merging (feature 117)

`scripts/dependency-automerge.mjs pass`, run every 30 minutes from `main` by
`.forgejo/workflows/dependency-automerge.yml` as the `mcm-automerge` bot (`DEP_AUTOMERGE_TOKEN`, Write, not on
the push whitelist), merges at most one PR per pass:

- **Eligible** only when the PR is authored by `accounts.dependencyBot` (`mcm-renovate`) *and* carries
  Renovate's footer; a look-alike by anyone else, the owner included, never is. Its branch and every update row match an `eligible` entry of
  `.forgejo/dependency-automerge-policy.json` (security fixes and the routine groups; never a major, nor a cargo
  `0.x` minor), no update row carries a version change of a `neverPackages` package (a same-tag digest refresh
  is not held and merges with `digest pins`, item #1294; both Langfuse images, ADR-0002, plus Keycloak
  and Unleash: each minor migrates a prod database, so their non-majors also keep reviewed `langfuse`,
  `keycloak` and `unleash` groups outside the routine five; a new stateful image needs both halves),
  every file is under `allowedPaths` and none under `neverAutomerge` (the controller, its policy,
  workflow and imports, `scripts/lib/**`, `security/**`), and the gate is mergeable on that exact head.
- **Paced**: nothing while `main`'s CI is in flight; the lockfile refresh last; each merge's deploy recorded
  before the next. A failed deploy adds `automerge/stopped` and merging halts until a later good deploy on
  `main` clears it — fix forward, don't remove the label.
- **Recovers**: a failure matching a measured not-caused-by-the-change signature is retried once per update
  set; a conflict is rebased up to 3 times; a context failing on most open Renovate PRs is recorded as a shared
  failure, and once it is green on `main` the affected and waiting boxes are ticked and Renovate dispatched once.
  A red eligible PR no retry covers gets one `failed` record per head (listed in the weekly digest) and, when
  `main` has moved past its base, a rebase once per main sha within the same cap; a refused merge leaves one
  `skipped` record per head with the reason (item #1300). A red lock-file refresh also gets a PR comment ranking
  the packages each lockfile moved, direct dependencies and majors first (item #1304).
- **Ledger** item #1253 records every act as a comment with a `dep-automerge` trailer. Label it
  `automerge/paused` to pause, close it to switch the controller off; the policy itself only changes through a
  human-merged PR.
- **Trusts by author (feature 118).** A trailer counts only from `accounts.automerge`, a CI failure digest
  only from `accounts.ciDigest`; anything else is logged and listed as ignored, never counted. The policy
  (version 2) refuses a `dependencyBot` that doubles as either, and also holds `dashboardItem` (29).
- **Keeps a person's fix (feature 118).** A bot PR carrying any commit `mcm-renovate` did not both author and
  commit is labelled `automerge/non-bot-work` and gets no `rebase-branch=` tick of any kind (a Renovate
  rebuild would drop the commit); it still merges when green. The runbook §11 covers clearing the label and
  rotating `RENOVATE_TOKEN` (new four-scope token, swap the secret, read the preflight's identity line,
  revoke the old). A bot must commit with the email the forge holds for its account (an unmapped email reads as a
  person's commit): Renovate takes it from `GET /user`, so `gitAuthor` stays unset (item #1283).
- **Required checks from branch protection, or nothing (item #1283).** `/branch_protections` is admin-only and
  `mcm-automerge` is a Write collaborator, so the pass reads it with the owner's `CI_DIGEST_TOKEN` (that one read
  only; never make `mcm-automerge` an admin) and logs `required checks: from branch protection`. An unreadable
  protection is never replaced by ci-status's built-in list (it lacked `app-ci / coverage*`): the pass merges
  nothing, posts one `skipped` record (`protection-unreadable`) per state change and fails. Prove a window with a
  dispatched `dry_run` while a bot PR is open, under the production secrets.

## Weekly triage (feature 117)

The #311 digest now leads with a **shared failure** (a required context failing on more than half of 2 or
more open Renovate PRs, judged by the same function the controller uses) and adds a block for the week: the
waiting count on the dashboard and its change since the previous digest's `renovate-health: waiting=… routine=…`
trailer, the pre-window advisory check (never a pass when unavailable), routine PRs against the cap of 5 (since
item #1338 every bot-authored PR of the most recent window except security fixes and majors, a deleted branch read
from `head.label`, with a **Window: still draining** line naming the PRs still open), mobile
model-decision freshness (stale after 14 days), and the week's automatic merges with their deploys, paused and
stopped included. The runbook's weekly triage (about 15 minutes) says what to do with each: trace a shared failure
once, then fix it on `main`, accept it in `security/sast/allowlist.yaml`, or hold the group member back; fix
forward on a stop; find the reason for a pause; and treat a growing waiting count as updates not being merged.
Since feature 118 two lines are always present: **Ignored for who posted them this week** (ledger records and
digests from the wrong account; anything but `none` means someone wrote in the controller's voice) and **Bot
pull requests carrying non-bot work** (nothing rebuilds them, so a conflict there needs a person).
Since item #1283 it also counts the week's **automerge controller passes** (failed passes, the longest run of
failures, and any gap of more than 3 hours between passes). Failures that each recovered on the next pass are only a
warning (item #1321); two in a row, or a failed newest pass, make the week unhealthy. The controller posts no commit status and records a
repeated state once, so this is the only place a controller failing every pass shows up.

## Accepted residuals — decided, not overlooked

Each of these was *seen* and *decided* rather than overlooked, so the next reader does not rediscover it
as a suspected defect:

- **`Cargo.lock` refreshes are not held to the 3-day cooldown (item #1187).** Stable cargo has no
  publish-time filter; exact-pinning every transitive would freeze security fixes too, and replaying
  refreshes 3 days late discards the gate-greening channel. What remains: Renovate's `minimumReleaseAge`
  on proposed crates, crates.io yanks, `cargo-audit` in `sast`, and reading a refresh PR's crate list
  for anything only hours old. Revisit if cargo gains such a filter.

- **`engines.node` is a FLOOR, not a pin, and it stays one.** Every pin runs 24.x; the floor states
  compatibility, not reality. `check-toolchain-consistency.mjs` checks *satisfaction*, deliberately.
  Raise the floor only when a tool requires it.
- **Node rides three Renovate groups.** Workflow `node-version` entries ride `ci tooling`
  (github-actions manager), the controller workflow's rides `automerge controller`; a Dockerfile `FROM node`
  rides `docker images`. A Node bump can
  therefore arrive as three PRs, and the pins already differ between the workflows and the app
  Dockerfile. Accepted **while the gate floor-checks** — none of this can merge unsafe. If Node drift
  ever bites for real, the fix is the nx/playwright/pnpm pattern: one group, one guard.
- **`runs-on: ubuntu-latest` is extracted** by the github-runners manager. On this forge's act_runner
  the label maps to a runner-side container, so a "bump" of it would be meaningless — if such a
  proposal ever appears, close it as not applicable. It is not a `lockFileMaintenance` PR, so the
  never-hand-close rule's measured exception does not cover it; the intent here is exactly to close it.
- **Renovate's own version is visible to Renovate since item #1126.** It was `npx --yes renovate@44`
  in shell text, invisible to every manager. It is now one exact line in `.forgejo/renovate-version`,
  tracked by a customManager on the npm datasource, so the bot proposes its own upgrades. A bump PR
  runs guardrails' strict validator with the new release; check a new release's `engines.node` against
  `setup-node` when reviewing it, since the validator says nothing about the runtime.
- **`curl https://sh.rustup.rs | sh` stays an unversioned script piped to `sh` in the toolchain image
  only.** Every CI job (`sast` in item #1114, then `mc-service-checks` and `renovate.yml` in item #1119)
  bootstraps through `scripts/ci-install-rustup.sh`, a sha256-verified `rustup-init`. They all run on
  the amd64 runner, which reaches `static.rust-lang.org`. The Semgrep rule no longer accepts
  `sh.rustup.rs`, and a guard fails any workflow that pipes it into a shell. The rest of this entry
  is about the image. What it installs is `rustup`, a bootstrapper; the thing that decides which
  compiler runs — the toolchain — is pinned by `rust-toolchain.toml`, so a change in rustup cannot
  change the compiler. Both pinnable alternatives cost more than they buy: the archive **binary**
  hard-codes the architecture, which would break a non-amd64 devcontainer build, and the archive
  **script** path cannot be verified from the dev container at all because `static.rust-lang.org` is not
  on its egress allowlist. Revisit if rustup itself is ever implicated.
- **`backend/mc-service/Dockerfile` still builds `FROM rust:alpine3.21@sha256:…`** — a version-LESS
  tag, so Renovate can only churn its digest and can never propose a classified update. Re-tagging it is
  a change under `backend/`, which is SDD-gated, so it is an accepted divergence recorded in
  `rust-toolchain.toml` and in the rust packageRule (`ci tooling`; `rust major` for majors). A guard test asserts the toolchain
  group does **not** claim it — the failure that would matter is Renovate proposing a Rust *release*
  number as a *docker tag*.

## Related

- [CI self-serve diagnostics](./ci-diagnostics.md) — reading a CI failure without log access
- [The agent-driven backlog](./backlog.md) — item #29 and the `status/bot-managed` dashboard convention
- [Infra image scanning](./infra-image-scanning.md) — the twice-weekly CVE sweep whose timing this page's
  scheduling gotchas are built around, and the scan recipe used to satisfy stability-days criterion 2
- [Devcontainer sandbox](./devcontainer-sandbox.md) — the egress allowlist that governs whether a local
  Renovate lookup can see Docker Hub timestamps at all
- [CI/CD pipeline](../projects/ci-cd-pipeline.md) — where a Renovate PR's gates run once it exists
- [Pull-request batching](../process/pull-request-batching.md) — why the three lockfile channels are
  split rather than grouped into one PR, which is what leaves three of the six slots spoken for
- [Package-manager enforcement](../invariants/package-manager-enforcement.md) — why the pnpm version is
  declared exactly once in the root manifest, which is what keeps one Renovate dependency from becoming
  two on separate major tracks
- [ADR-0002: stateful major upgrades](../decisions/adr-0002-stateful-major-upgrades.md) — why a
  database major waits in Pending Approval, and why `langfuse` takes its own `groupName` (and its
  explicit `prPriority` reset) rather than riding `docker images` (`docker base images` before feature 117)
- [Prod data tier auth](./prod-data-tier-auth.md) — the MongoDB 8 → 9 and observability postgres 16 → 18
  migrations whose ceilings this page's approval gates replaced
- [SAST and SCA scanning](./sast-scanning.md) — the gate that consumes the semgrep and cargo-audit pins
- [Wiki maintenance](./wiki-maintenance.md) — the OpenWiki generator tree whose pins this repository
  groups as one PR (`openwiki generator`, or `openwiki generator major` for a major)

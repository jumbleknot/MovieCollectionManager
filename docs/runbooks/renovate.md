# Renovate — operating the dependency bot

How to drive Renovate here, and how to tell the difference between "it is waiting", "it did nothing"
and "it is broken" — which look identical from the outside and have cost this repository several
sessions of misdiagnosis.

The **configuration** rationale lives in `renovate.json`, which is heavily commented and is the source
of truth for grouping, version locks and cooldowns. This runbook is the **operating** half: the
schedule, the dashboard, forcing a run, and the failure modes that are silent by construction.

---

## 1. The three channels and their cadences

`renovate.json`'s own description states the goal: keep the dependency surface patched enough that the
repository's gates stay green before a human notices, while Renovate itself never auto-merges (§11) and never swamps the
single CI runner.

| channel | trigger | schedule |
| --- | --- | --- |
| **security** — `vulnerabilityAlerts` + OSV | 12-hourly cron `0 3,15 * * *`, 12 h wait | schedule-**exempt**, unbudgeted, never grouped |
| **lockfile refresh** — `lockFileMaintenance` | the window run | Friday, created first (`prPriority: 5`), merged **last** |
| **routine** — `ci tooling`, `docker images`, `digest pins`, `patch and minor` | the window run | Friday only, `prPriority` 3 / 2 / 2 / 1 |
| **majors** — never in a routine group | the window run | Friday, `prPriority` 0; the held ones need a dashboard tick |

### Routine groups since feature 117 (2026-12)

Routine work arrives as at most **five** PRs a week (spec 117 SC-005): four groups and the lockfile refresh.

| group → branch | members |
| --- | --- |
| `ci tooling` → `renovate/ci-tooling` | Forgejo Actions patch/minor; every checksum-pinned installer under `scripts/ci-install-*.sh`; the semgrep and pip-audit pins; `.forgejo/renovate-version`; uv (binary pins **and** the `ghcr.io/astral-sh/uv` image, together); the rust toolchain (both halves); the pnpm pin |
| `docker images` → `renovate/docker-images` | every docker patch/minor tag update, the python interpreter pin and images together (the `<3.15` hold still caps them); **not Langfuse, Keycloak or Unleash**, whose minors migrate a prod database (ADR-0002 for Langfuse) and keep reviewed `langfuse`, `keycloak` and `unleash` groups outside the five |
| `digest pins` → `renovate/digest-pins` | every `digest` / `pinDigest` refresh, across datasources. For an image in a Dockerfile or compose file the refresh comes from the digest record (`custom.digest-record`, [below](#matured-digests-serving-the-record-feature-121)), aged 3 days |
| `patch and minor` → `renovate/patch-and-minor` | npm, cargo and Python patch/minor, including the lockstep sets (nx + `@nx/*` + nx.json, `@playwright/test` + its image tag, Tamagui) — **not the openwiki generator** (below) |
| lock file maintenance → `renovate/lock-file-maintenance` | one branch, merged after the others |

Not routine: **`automerge controller` → `renovate/automerge-controller`** (item #1300) takes every patch, minor and
digest update in `.forgejo/workflows/dependency-automerge.yml`, its Node pin included. That path is in the policy's
`neverAutomerge`, so this PR always waits for a person. Before the split, a Node patch in that one file made all of
`ci tooling` manual every week (#1289); an Action digest there would do the same to `digest pins`.

Not routine either: **`openwiki generator` → `renovate/openwiki-generator`** (2026-12-26) takes the patch and minor
updates of `tools/openwiki-generator/package.json` (openwiki, mermaid, jsdom) and the dev container's global openwiki
install, together. openwiki is 0.x and `wiki-maintain.guard.test.mjs` pins its version on purpose: a bump lands only
after its changes are read and one dispatched wiki-maintain run is reviewed, and the same PR moves that pin. Inside
`patch and minor` the pin made the whole group red (PR #1355: openwiki 0.9.0 → 0.11.0 held Playwright 1.66.1). The
policy does not admit the branch, so it always waits for a person.

- **Why five, not research R5's four.** R5 folded digests into `docker images`. Renovate de-duplicates a branch's
  upgrades on `${packageFile}:${depName}:${currentValue}`, so a digest refresh sharing a branch with the same
  image's version update is dropped with only an INFO log (items #308 and #350, measured as eight collisions a run).
  `digest pins` keeps its own branch; `renovate-workflow.guard.test.mjs` pins the separation.
- **Order.** The group rules come before every `dependencyDashboardApproval` and `enabled: false` rule, so a hold
  always wins (the last matching rule wins). Majors never ride a routine group: the lockstep sets keep a major group
  of their own (`nx major`, `playwright major`, `tamagui major`, `openwiki generator major`, `python major`,
  `rust major`, `uv major`, `pnpm major`, `langfuse major`), and other majors are proposed one by one.
- **Merge order.** Merge the groups first and the lockfile refresh last, so no other routine PR needs a rebase
  because of it (spec 117 FR-014).
- **Hold one member back.** A grouped PR that fails names its failing member in the CI digest
  (`node scripts/ci-status.mjs failure --pr <n>`). Add a rule **after** the group rules: an `allowedVersions`
  ceiling to keep it below the breaking version, or `enabled: false` (or `dependencyDashboardApproval: true`) to
  take it out. The next run regenerates the group without it. Lift the hold once the cause is fixed. This stays a
  person's decision (spec 117 FR-039).
- `prConcurrentLimit` and `prHourlyLimit` are unchanged. With five routine branches neither binds in a normal week;
  they remain the backstop the next sections explain.

The allocation history below (items #218, #486 and the 2026-10/11 slot changes) predates feature 117 and names the
groups of that time. Its mechanisms still hold; its group names do not.

**Renovate never merges.** Every group carries `automerge: false`, so a tick gets you a PR, never a merge. Since
feature 117 a repository-owned controller merges the PRs the written policy names (the routine groups and
security fixes, never a major) once every required check is green, one at a time: §11. Everything else still needs
a person.

### The window is Friday, and the security cron is NOT it

`.forgejo/workflows/renovate.yml` has three crons doing different jobs:

- `0 3,15 * * *` — every 12 h, **outside** `renovate.json`'s permitted window, deliberately. Only
  schedule-exempt work (security PRs) lands here. With `vulnerabilityAlerts.minimumReleaseAge: 12 hours`, a fix
  reaches a PR within ~24 h. Until 2026-12-05 this was nightly with a 1-day wait, up to ~48 h (item #1129). It runs
  every 12 h, not every 6 h, because item #925 measured the capacity-1 slot over its queue thresholds on Fridays
  (follow-up: item #1197). An extra run costs ~2 min of the slot and opens no extra PRs, only earlier ones. Any new hour
  must stay outside the routine window (Friday 07:00–07:59 UTC since item #1338),
  or that run does routine work ahead of the CVE sweep below: `0 */6 * * *` and `0 3,9,15,21 * * *` both fail
  this, and `0 5,11,17,23 * * *` passes. `renovate-workflow.guard.test.mjs` asserts it.
- `0 7 * * 5` — Friday 07:00 UTC, **inside** the `* 7 * * 5` window (timezone `UTC`).
- `0 8 * * 5` — Friday 08:00 UTC, the **catch-up** (§3). Outside the window, and skipped in its `mode` job unless
  no run inside this week's window succeeded.

> **The window is ONE clock hour, in UTC (item #1338).** `prHourlyLimit` is a budget per clock hour, and the
> controller dispatches `renovate.yml` inside the window to finish retries, so the old three-hour `* 2-4 * * 5`
> (New York time, widened to cover both DST offsets of the fixed UTC cron) gave each hour that held a run a
> fresh budget: up to 18 PRs against a budget of 6. In UTC the cron and the window are the same instant all
> year, so no widening is needed and every run in the window shares one budget. Window runs measured
> 2026-11-13 to 12-18 started at 07:00 and ended by 07:10. The cost, accepted: a refresh crowded out of the
> hour waits for next Friday. `renovate-workflow.guard.test.mjs` refuses a schedule of more than one hour on
> one weekday.

> **The CVE sweep runs at 04:00 UTC on Fridays, three hours BEFORE this window, on purpose (item #487).** It also runs
> on Tuesdays at 04:00 (`infra-image-scan.yml`, item #642), so it is twice weekly, not weekly.
> `infra-image-scan.yml`'s sweep decides whether an infra-touching PR can merge; running it at the
> same minute as the run that *creates* those PRs meant `main`'s CVE posture was unknown until after
> the PRs it would block already existed. On 2026-09-18 `main` had been failing its weekly gate for
> 44 minutes before anyone could know, and PR #478 (node/rust/keycloak digest pins) was unmergeable
> from creation on an otel-lgtm CVE with no bearing on its diff. Both crons are UTC, so the 3h gap is
> fixed and DST cannot narrow it. Do not "tidy the crons together" — a guard test asserts the
> ordering.

> ⚠️ **Routine branch work does not happen on the security runs.** Outside the window Renovate returns
> `not-scheduled` *before* branch creation. This has been got wrong repeatedly, including by readers of
> this repository's own notes: "it will sort itself out tonight" is false for anything except a
> security PR or an explicit dashboard request. If you want routine work now, you must force it (§3).

### The budget binds before the schedule does

`prConcurrentLimit: 7`, `prHourlyLimit: 6` (raised from 5/4 on 2026-10-02 and to 7/6 on 2026-11-12 —
see the end of the next section). Measured 2026-08-28: the window run created **exactly 4** PRs — the hourly limit at the
time, precisely. Everything else deferred a week.

`handleConcurrentLimits()` checks the hourly PR limit for *every* key, so spending it also blocks
**branch** creation, not just PR creation. And open PRs consume concurrency: leaving four green
Renovate PRs unmerged caps the next window at one new PR. **Merging promptly is a throughput lever.**

### How the weekly slots are allocated, and why docker outranks the rest (item #486)

With one in-window run a week, `prHourlyLimit` **is** the weekly throughput: **6** since 2026-11-12,
5 from 2026-10-02, and 4 when the windows below were measured (the fifth and sixth slots are explained
at the end of this section).
There are **three** `lockFileMaintenance` channels (`pnpm`, `cargo-deps`, `python-deps`) and they
carry `prPriority: 5` — so three of the slots are spoken for before anything else is considered,
every week, by construction. Measured over three consecutive windows, each one exactly at the limit
of 4:

| window | PRs created | of which `lockFileMaintenance` |
| --- | --- | --- |
| 2026-09-04 | #344, #345, #346, #347 | 3 |
| 2026-09-11 | #414, #415, #416, #419 | 3 |
| 2026-09-18 | #475, #476, #477, #478 | 3 |

The one remaining slot used to go to whichever routine channel sorted first, and **`docker base
images` — the channel carrying base-image security bumps, for the same images `infra-image-scan`
blocks merges over — was sixth in the rate-limited queue.** It had not received a window slot since
PR #289 (2026-08-30); #362 existed only because a dispatch force-created it. At one non-lockfile slot
a week behind five other channels, that is a **~six-week wait** for a base-image bump while the
weekly CVE sweep gates merges on those same images.

It now carries `prPriority: 3`: ahead of every routine channel (all default to 0), deliberately
**behind** `lockFileMaintenance`'s 5. That ranking is not an accident to be inverted — lockfile
refresh is first precisely because it is the channel that keeps the gates green, and raising docker
above it would trade one starvation for another.

> ⚠️ **Any later docker `packageRules` entry that takes a `groupName` away from a prioritised group must
> set `"prPriority"` explicitly.** Renovate merges rules in order and a later rule overrides only the
> keys it *sets*, so an unreset rule silently inherits the priority and competes for the very slot it
> exists to secure. Since feature 117 the prioritised docker group is `docker images` (2), and the rules
> that take updates away from it are the docker majors rule, the major groups (`langfuse major`,
> `python major` and the rest) and the reviewed `langfuse`, `keycloak` and `unleash` groups, each at 0.
> Before feature 117 they were `langfuse`, `uv pin`, `python toolchain` and `docker digest pins`, against
> `docker base images` (3). `renovate-workflow.guard.test.mjs` (#486) fails if a new one appears without
> the reset.

**A fifth slot, 2026-10-02.** At four slots the allocation was 3 lockfile + 1 `docker base images`,
which left **`docker digest pins` no slot at all**: the 2026-10-02 dashboard listed it under
Rate-Limited while it carried the caddy rebuild for its curl/c-ares Highs. `prHourlyLimit` is now 5
and `docker digest pins` carries `prPriority: 2` — still below `docker base images` (3) and
`lockFileMaintenance` (5), so the ranking above is unchanged; the extra slot goes to the lowest-risk
security fix there is (an upstream rebuild of a version already running) ahead of routine work. The
cost is one more PR's CI per week on the capacity-1 runner.

**A fourth lockfile channel, and a sixth slot, 2026-11-12.** The OpenWiki generator's standalone
workspace (`tools/openwiki-generator/`, item #704) became a **fourth** `lockFileMaintenance` channel,
inheriting `prPriority: 5`. The 2026-11-06 window spent its five slots on #946–#949 (four lock
refreshes) and #950 (`docker base images`) — `docker digest pins` got none again, and no routine
channel had had a slot since 2026-10-02. Two changes, together:

- The generator's lock refresh is **demoted to `prPriority: -1`**, below every routine channel, by a rule
  narrowed with `matchFileNames` to `tools/openwiki-generator/package.json`. It is the one lockfile
  channel that can wait: since feature 098 the generator runs only on manual dispatch, so its refresh
  keeps no gate green on a cadence. It stays **enabled** — the next rebuild installs from that lockfile.
  Expect it to get a slot rarely; if a rebuild is due, tick its `unschedule-branch=` checkbox first.
- `prHourlyLimit` 5 → **6** (`prConcurrentLimit` 6 → 7, kept above it). The allocation is now
  **3 lockfile + `docker base images` + `docker digest pins` + 1 routine**.

**Two priority leaks that would have broken that allocation, closed the same day.** `docker base
images`' `prPriority: 3` matches the whole docker datasource, so two branches inherited it:
`renovate/major-docker-base-images` (a major keeps the group name and is split off only by
`separateMajorMinor`; on 2026-11-12 it carried node 24 → 26) and the image half of `uv pin`. With three
branches at 3, Friday's six slots would have gone 3 lockfile + three at priority 3, and digest pins would
have been left out again. Docker majors now resolve `prPriority: 0` (a rule directly after `docker base
images`) and `uv pin` sets 0 explicitly. **How Renovate ranks a mixed branch:** renovate@44's
`generateBranchConfig` copies branch-level keys, `prPriority` among them, from `upgrades[0]` after
sorting the branch's upgrades by `depName`. It does **not** take the highest of them. So a group whose
halves resolve different priorities ranks by whichever half sorts first. `uv pin` happened to land on 0
(`astral-sh/uv` < `ghcr.io/astral-sh/uv`), but only for that reason, and a week in which only the image
moved would have carried 3. The guard test now asserts the resolved priority per dependency, not per rule.

**Floating tags and the cooldown treadmill.** A pin on a floating tag (`langfuse/langfuse:4@sha256`,
`node:24-bookworm`) can only be offered `:4`'s *current* digest, aged against `:4`'s own
`tag_last_pushed`. An upstream that repushes more often than every 3 days never clears
`minimumReleaseAge` at a Friday window, so no bump is ever proposed — Langfuse repushed `:4` six times
between 09-23 and 10-01 while a Critical sat on our pin. Pin by full version (`4.35.0@sha256`) so each
release ages on its own tag and Renovate offers the newest one past the cooldown.

**The Friday step this does not remove.** `docker images` (`docker base images` then) can still be rate-limited when it
carries more than a window's worth. If the weekly sweep is blocking on an image that channel holds,
tick its `unlimit-branch=` checkbox on the dashboard (§2) rather than waiting — a deterministic
fourth slot is one PR a week, not all of them.

**What the 2026-09-18 window does and does not prove.** That week's sweep went red on
`grafana/otel-lgtm:0.32.1` and the waiting bump would **not** have helped: `0.33.1@sha256:d6c52678`
carries the same `amqp091-go v1.12.0`, so PR #483 allowlisted instead. The harm was nil; the *shape*
is the finding, and it will not stay nil.

---

## 2. Reading the Dependency Dashboard (item #29)

Item #29 carries `status/bot-managed`. Renovate rewrites its body on a schedule. **Never edit its
prose, retitle it, relabel it or close it.** Ticking a checkbox is the one sanctioned interaction, for a
person and for the automerge controller alike (below, and §11) — that is the bot's own input mechanism, not prose.

> ⚠️ **Re-read the dashboard before ticking. The sections and the checkbox names change.** The same
> update moved from `unlimit-branch=` under **Rate-Limited** to `unschedule-branch=` under **Awaiting
> Schedule** to `other-branch=` under **Other Branches** across three runs on one day. Ticking a
> checkbox name from memory writes a box Renovate does not read, and you then report a diagnostic that
> never ran.

| section | checkbox | what ticking does |
| --- | --- | --- |
| Pending Approval | `approve-branch=` | **required** — `dependencyDashboardApproval` groups are never proposed otherwise |
| Awaiting Schedule | `unschedule-branch=` | creates it on the next run, ignoring the Friday window |
| Rate-Limited | `unlimit-branch=` | creates it despite the PR budget |
| Pending Status Checks | `unpend-branch=` | opens the PR now, **skipping the `minimumReleaseAge` cooldown** — the same bar as §4's stability-days rule; otherwise let it age out, after which it moves to Awaiting Schedule |
| Open | `rebase-branch=` | rebases/regenerates that branch on the next run — **not** schedule-gated |
| Other Branches | `other-branch=` | forces a PR for a branch that has none |
| Repository Problems | — | **read this.** Renovate reporting its own errors; see §5 |

**Two automated tickers (feature 117).** `renovate-health.mjs` ticks nothing. The automerge controller
(§11) is the one script that writes this body: `rebase-branch=` on an eligible PR it retries or rebases, and,
after a shared failure is fixed on `main`, `unlimit-branch=` and `unschedule-branch=` on the waiting boxes. It
ticks through `scripts/lib/renovate-dashboard.mjs`, which applies the safe-edit rule below and refuses an absent,
ambiguous or already-ticked box. `node scripts/dependency-batch.mjs select-waiting` is the same tick for a person.

The Pending Status Checks key was recorded here as `approvePr-branch=` until 2026-11-16, when the live
dashboard read `unpend-branch=` — the drift the warning above describes. Take the key from the body, not this table.

**Editing the body safely.** A tick is a one-character edit. Read the body immediately before writing,
assert the target checkbox appears exactly once and is untenanted, and assert the resulting body
differs by exactly the number of characters you intended and is the same length. Anything less risks
clobbering a concurrent bot rewrite.

**Which credential does what (measured 2026-10-09).** Ticking edits item #29, which needs
`MCM_FORGE_ISSUE_TOKEN`. The `git credential fill` token answers `token does not have at least one of
required scope(s): [read:issue]`, and through `jq .body` that reads as a `null` dashboard rather than a
refusal. The credential token is the one that dispatches `renovate.yml` (§3) and merges PRs. One
session, two tokens: pick by endpoint.

**Whose token is whose (feature 118).** Three automated accounts touch dependency updates, each with one job,
named once in `.forgejo/dependency-automerge-policy.json` `accounts` (§11):

| account (policy key) | Actions secret | its job |
| --- | --- | --- |
| `mcm-renovate` (`accounts.dependencyBot`) | `RENOVATE_TOKEN` | Renovate: opens and rebuilds the `renovate/*` PRs and rewrites item #29. A restricted account, Write on this repository only, not on `main`'s push whitelist; its token has `read:user`, `read:organization`, `write:repository`, `write:issue` |
| `mcm-automerge` (`accounts.automerge`) | `DEP_AUTOMERGE_TOKEN` | the automerge controller: merges, writes the ledger #1253, ticks item #29, dispatches `renovate.yml` |
| the owner, today (`accounts.ciDigest`) | `CI_DIGEST_TOKEN` | posts CI failure digests and the weekly health digest. A dedicated account is item #1260 |

Your session's `MCM_FORGE_ISSUE_TOKEN` and credential token are the owner's, not any of these.

**A database MAJOR waits in Pending Approval, and ticking it is the migration decision.** Majors of
`postgres`, `mongodb/mongodb-community-server`, `redis`, `clickhouse/clickhouse-server`,
`opensearchproject/opensearch` and `langfuse/*` all carry `dependencyDashboardApproval`. The last two
since features 071/072; the first four since 2026-10-09, after PR #698 merged clickhouse 25.12 -> 26.6
and redis 7 -> 8 for production Langfuse on a green CI. **app-e2e never starts the observability
stack**, so green said nothing about either. Before ticking, name the stack the image runs in and how
its data survives the move. The observability postgres (shared by Langfuse and Unleash) was held below 17
outright until spec 081 US8b moved both databases to 18 together; it now rides this tick like every other
postgres.

> ⚠️ **A `renovate/*` branch that already exists is not evidence of pending work — check ANCESTRY
> before ticking it.** A merged Renovate PR used to leave its branch behind; Renovate keeps listing
> that branch on the dashboard, and a tick opens a PR for content `main` already has.
>
> **`default_delete_branch_after_merge` is now `true`** (item #290 — verified against the repository
> API on 2026-08-30, and the last stale ref was removed the same day). Keep this ancestry check
> anyway, for two reasons that outlive the setting:
>
> 1. **The repo default covers the UI merge button only.** A merge through the API leaves the branch
>    unless the request passes `delete_branch_after_merge: true` **explicitly** — so an agent- or
>    script-driven merge can still create a stale ref while the setting reads `true`.
> 2. A branch can predate the setting, or be pushed by hand.
>
> Reason 1 is what bit the 2026-10-30 window: PRs #832–#835 were API-merged without the flag, and their
> four `lock-file-maintenance*` heads came back as empty PRs #874–#877, all red on `sast`. Since item
> #879 the **branch reaper** (`.forgejo/workflows/branch-reaper.yml`, daily 02:30 UTC and on every push
> to `main`) deletes merged branches that head no open PR, so a stale ref should not survive to a
> window. It never touches a branch that heads an open PR — an empty PR still needs a `rebase-branch=`
> tick, as it did that day. [ci-diagnostics.md § Deleting the branch on merge](./ci-diagnostics.md)
> has the rules.
>
> Measured 2026-08-29 (item #290, PR #288). `renovate/lock-file-maintenance-cargo-deps` was merged as PR #260
> and `renovate/lock-file-maintenance` as PR #261; both refs survived. An `unschedule-branch` tick on
> the cargo one produced an **empty PR** that then queued a full CI cycle ahead of real work.
>
> ```bash
> git merge-base --is-ancestor origin/renovate/<branch> main && echo "EMPTY — already in main"
> ```
>
> Do **not** substitute `git diff --stat main...branch` for this. For an already-merged branch it
> prints **nothing**, which reads as "no output" rather than "no changes" — that is exactly how this
> was missed, in a survey where the one real branch printed a stat and the two empty ones printed
> blanks. `--is-ancestor` answers the question rather than leaving it to be inferred from silence.
> (§4's two-dot warning is the sibling check, asking what a NON-empty branch would still change.)

**The mechanism, from renovate@44's own dist** (`workers/repository/update/branch/reuse.js`,
`shouldReuseExistingBranch`) — this is a config interaction, not a bug:

- **No branch** → `Branch needs creating` → `reuseExistingBranch: false`, and Renovate regenerates the
  content from scratch. This is the healthy path.
- **Branch exists** → the `isBranchBehindBase` guard, the one thing that would notice the branch is
  already in `main`, runs **only** when `rebaseWhen` is `behind-base-branch` or a `keepUpdatedLabel`
  is set. `renovate.json` sets **`rebaseWhen: "conflicted"`**, so it is skipped outright
  (`Skipping behind base branch check due to rebaseWhen=conflicted`). An already-merged branch is an
  *ancestor* of `main`, so it is not conflicted either — control falls through to
  `reuseExistingBranch = true` and Renovate opens a PR from the **stale commit verbatim**.

Corroborated on PR #288: its head is still `c4d4a5e4`, dated 2026-08-28 07:03. The 21:43Z run that
opened it created no new commit — it did not regenerate, did not rebase, and did not notice.

A surviving branch distorts one more thing: `branch/index.js` gates the branch budget behind
`!branchExists`, so a reused branch **bypasses the branch limit** (§1) entirely.

> ✅ **Renovate does NOT need a merged branch to survive — proven by symmetry.** When PR #276 merged,
> `renovate/lock-file-maintenance-python-deps` **was** deleted (that merge passed
> `delete_branch_after_merge`); the python channel is nonetheless listed on the dashboard under
> **Awaiting Schedule**, exactly like the js one whose branch survived. Dashboard tracking comes from
> Renovate's own update computation, not from branch existence. So the surviving branch buys nothing
> and costs an empty PR.

> ⚠️ **`renovate/lock-file-maintenance` is HARD-EXEMPT from Renovate's own pruning — by exact name.**
> `finalize/prune.js` filters it out before `cleanUpBranches` ever sees it:
>
> ```js
> const lockFileBranch = `${config.branchPrefix}lock-file-maintenance`;
> renovateBranches = renovateBranches.filter((branch) => branch !== lockFileBranch);
> ```
>
> So Renovate will **never** clean that branch up, and after a merge it lingers for ever. Enabling
> **`default_delete_branch_after_merge`** (done 2026-08-29, item #290) is therefore not merely tidier
> — it is the *only* mechanism that removes this particular branch, and the one stale copy that
> predated the setting had to be deleted by hand.
>
> Note the comparison is `!==` on the exact name, so the **suffixed** group branches this repository
> actually produces — `renovate/lock-file-maintenance-cargo-deps`,
> `renovate/lock-file-maintenance-python-deps`, created because the cargo and python groups carry
> their own `groupName` — are **not** exempt. They are prunable, which is why leaving PR #288 for
> autoclose is the right call rather than merging an empty PR: `cleanUpBranches` closes the PR
> (retitling it `- autoclosed`) and deletes the branch, provided `isBranchModified` is false — which
> it is, for any branch nobody hand-pushed to (§4).

> ⚠️ **Deleting a branch that is an OPEN PR's head closes that PR** — treat it as hand-closing and
> apply §4's rule and its measured exception. It is safe for `lockFileMaintenance`; assume it is not
> safe for anything else.
>
> Measured for `lockFileMaintenance` on 2026-08-30 (item #290): `renovate/lock-file-maintenance-cargo-deps`
> was deleted and PR #288 closed with it, and the channel was **not** marked rejected (§4 has the code
> path). An earlier version of this rule forbade the deletion for exactly that channel, giving the wrong
> reason — a comment standing in for a check, the shape this repository has been bitten by before
> (#194, #204, and §2's own `--is-ancestor` note).

---

**A green Keycloak bump does not prove production survives it.** CI imports a fresh realm, and production
upgrades an existing one, so the two can differ. Keycloak 26.8.2 is the measured case: fixing the realm
file would turn CI green, while an upgraded realm still answers 401 until
[the script](../../infrastructure-as-code/docker/keycloak/README.md) has run. Before merging a Keycloak
bump, start the old version, upgrade its data to the new one, and call the Admin API.

## 3. Forcing a run

```
POST /api/v1/repos/{owner}/{repo}/actions/workflows/renovate.yml/dispatches
{"ref":"main","inputs":{"dryRun":"false"}}
```

> ⚠️ **`dryRun` defaults to TRUE and must be set explicitly.** The default is correct — a dispatch that
> creates PRs by accident is the worse failure — but it means a forced run that did nothing looks
> exactly like a forced run that worked. This has already produced one wrong recorded conclusion:
> run 5963 (2026-08-14) was written up as *"the schedule beats a dashboard unlimit tick"* when it had
> simply been a dry run.

Ticks and the dispatch compose: tick everything you want in one pass, then dispatch once. Independent
channels cannot confound each other, and one dispatch is one runner slot.

### Catching up a missed window (`catchUp`, 2026-12-25)

A live dispatch outside the window does no routine work (§1). When the window run itself failed, use:

```
POST /api/v1/repos/{owner}/{repo}/actions/workflows/renovate.yml/dispatches
{"ref":"main","inputs":{"dryRun":"false","catchUp":"true"}}
```

The `mode` job (`scripts/renovate-catch-up.mjs`) decides first, and prints why:

| this week's window | the catch-up |
| --- | --- |
| a run that started inside it **succeeded** | skipped: nothing to catch up |
| a run inside it is still running or waiting | skipped: it does not race it |
| no run succeeded (failed, cancelled, or none started) | runs, with `RENOVATE_FORCE={"schedule":["at any time"],"prHourlyLimit":<n>}` |

`<n>` is what the window left of its budget: `prHourlyLimit` minus the dependency bot's PRs created since the
window opened, `security` PRs not counted. So the window and any number of catch-ups together open at most one
week's budget (item #1338). When nothing is left the catch-up is skipped, because `prHourlyLimit: 0` means
*unlimited* to Renovate. `force` is re-applied after every config merge (`mergeChildConfig`, renovate 45.39.0), so it
also opens `lockFileMaintenance`'s own schedule, and the verdict judges the run as a window run: it says
`a CATCH-UP run` in its report. The dispatch status reads `LIVE, CATCH-UP`. With `dryRun: "true"` the catch-up shows
what it *would* open.

The `0 8 * * 5` cron does the same thing automatically, one hour after the window. It covers a short outage only:
on 2026-12-25 `api.adoptium.net` was down from before 03:05 until some time before 15:00, so an 08:00 catch-up would
have failed too. For a longer outage, dispatch the catch-up by hand once the host answers again. The failed verdict
names the host (§9).

**Why the window run failed on 2026-12-25.** Runs 11800 (03:00) and 11829 (the window run) ended after 26 s with
`result=external-host-error`, exit 7. `api.adoptium.net` answered 403 ("temporarily offline … security incident") to
the `java-version` lookup of `java-jdk`, from `actions/setup-java`'s `java-version: '17'`. Renovate's Adoptium client
(`modules/datasource/java-version/adoptium.js`) turns every error except a 404 into an `ExternalHostError`, which
aborts the whole repository before any branch work. Most datasources do that only on a 429 or a 5xx
(`Datasource.handleGenericErrors`). `java-jdk` is now `enabled: false` (renovate.json, the java-jdk rule). The
lookup produced nothing anyway: `'17'` never changes on a patch, and the hold is re-checked by hand at each Expo
SDK move. Since #1350 the steps use `distribution: zulu`, which the extractor skips anyway: it looks up only
`temurin` and `adopt`.

### Reading the run's mode — the status, then the empirical check

Item #268. Every **introspective** route is dead on this Forgejo build:

- the step name renders the **raw uninterpolated** `${{ … }}` expression on the run page;
- `/actions/runs/{id}/jobs` → `404 page not found`;
- there is no log endpoint.

`event_payload.inputs` works, but only echoes what you **sent** — not what the expression resolved to.

**A dispatched run now publishes its RESOLVED mode itself**, as a commit status on the dispatched
sha, posted *before* Renovate runs (so a LIVE dispatch is recognisable early enough to abandon):

```bash
curl -sS -H "Authorization: token $TOKEN" "$API/commits/<dispatched sha>/status" \
  | jq '.statuses[] | select(.context=="renovate/mode") | .description'   # "LIVE" or "DRY RUN (creates nothing)"
```

It is built only from proven parts (env-var resolution in `run:` blocks, and the statuses endpoint
the failure digest already writes with `github.token` — guardrails #1627), **not** from `run-name:`,
which is the same expression class the step name already failed on.

> ✅ **VERIFIED on this forge, run 2397 (2026-08-30), item #268 closed.** A dispatch with
> `dryRun: "true"` against sha `95d1371c` posted `renovate/mode` = **"DRY RUN (creates nothing)"**
> at 22:37:35Z — **13 seconds** after the run started (22:37:22Z), against a 2m42s run. Note *what
> that reading proves*: the step is `if [ -n "$RENOVATE_DRY_RUN" ]`, so it prints `LIVE` whenever
> the job-level expression fails to resolve. Seeing "DRY RUN" is therefore positive evidence that
> the `${{ }}` resolved — a failure to interpolate could not have produced it.

The status answers the mode; the empirical check below remains the authority on what the run
*did*. Read both, and mind the empirical check's own limit: **outside the Friday window a LIVE run
also creates nothing** for routine work, so unmoved heads are *consistent with* a dry run there
rather than decisive.

**The signal that does work is empirical**, because a live run moves things and a dry run cannot:

```bash
git ls-remote origin 'refs/heads/renovate/*'          # before, and after
node scripts/backlog.mjs show 29 | grep -E '^\s*- \[x\]'   # ticks consumed == live
```

Heads moved **and** ticks consumed back to `- [ ]` ⇒ it ran live.

**Wait for the run to actually START before applying that check — and do not look for it in
`/actions/tasks`.** The dispatch returns `HTTP 204` immediately, but the run only *queues*: there is
one runner, and it may already be inside a ~35-minute `app-e2e`.

Measured 2026-08-29. A dispatch at 21:19Z returned 204; `/actions/tasks?limit=50` listed 75 renovate
rows whose newest was **eight hours old**, and no new one — which reads exactly like "the dispatch did
nothing", and was written up that way before being corrected. **`/actions/tasks` lists JOBS, and a job
row does not exist until the job starts.** The run was there the whole time, under a different
endpoint:

```bash
# does the run EXIST? (a queued run appears here and nowhere else)
curl -sS -H "Authorization: token $TOKEN" "$API/actions/runs?event=workflow_dispatch&limit=5"
# then poll it until status leaves `waiting`
curl -sS -H "Authorization: token $TOKEN" "$API/actions/runs/<id>"
```

The string form in the recipe above is confirmed to resolve **live** (run 2285, 2026-08-29: heads
moved, ticks consumed, PRs #288/#289 created). Do not read that as "the string form is safe by
construction" — it is not. `renovate.yml` computes
`(github.event_name == 'workflow_dispatch' && inputs.dryRun) && 'full' || ''`, and under GitHub
expression semantics a non-empty string `"false"` is **truthy**, which would select `'full'` — a dry
run. It ran live only because Forgejo coerced the value against the input's declared `type: boolean`.
That coercion is a property of this forge build, not of the recipe, which is exactly why the
empirical check below is mandatory rather than advisory.

Two traps in that payload: the run's `event` field renders as the **empty string** for a dispatch
(the `?event=workflow_dispatch` filter still matches it, so filter — do not read the field), and
`status` sits at `waiting` for as long as the queue is deep. The run above waited ~24 minutes, then
ran for ~3.

So a 15-minute poll of heads-and-ticks times out on **queue depth alone** and proves nothing about the
mode. Sequence it: confirm the run exists → wait for `status` to leave `waiting` → *then* read heads
and ticks. Anything else re-derives the item #268 mistake with a new cause.

---

## 4. Renovate PRs — what not to do

**Never hand-close a Renovate PR.** Closing one marks that update *rejected*: Renovate stops proposing
it until a human ticks the dashboard to revive it. Closing `js-patchminor` would silently block every
JS patch/minor update.

**Never hand-push to a Renovate branch** to resolve a conflict. Renovate detects the branch was
modified and can stop managing it. Use `rebase-branch=` + a dispatch instead.

**An EMPTY PR from a stale branch is still a Renovate PR — prefer leaving it.** Renovate autocloses
this class itself, and letting it do so costs nothing but a week. If the queued CI is genuinely in the
way, CANCEL the runs rather than closing the PR — that frees the runner without touching the PR.

> ✅ **MEASURED EXCEPTION, verified against renovate@44.52.0's own dist (item #290, 2026-08-30):
> closing a `lockFileMaintenance` PR does NOT mark the channel rejected.** The suppression this
> section warns about is gated on `recreateClosed`, and that flag is assigned per upgrade shape in
> `workers/repository/updates/generate.js`:
>
> ```js
> upg.recreateClosed = upg.recreateWhen === "always";                       // :137  the DEFAULT
> if (upg.isLockFileMaintenance) upg.recreateClosed = upg.recreateWhen !== "never";  // :150
> ```
>
> `recreateWhen` defaults to `"auto"` and is not set anywhere in this repository's `renovate.json`
> (verified: no top-level key, no packageRule). So the default is `false` — the rule above is right
> for an ordinary update — while `lockFileMaintenance` resolves to **`true`**, and
> `update/branch/check-existing.js` then returns before it ever looks for a closed PR:
>
> ```js
> if (config.recreateClosed) { logger.debug("recreateClosed is true. No need to check for closed PR."); return null; }
> ```
>
> With `existingPr` null, `update/branch/index.js:116`'s `"already-existed"` skip is unreachable.
> Three GROUPED shapes get the same exemption (`:188` single-update group, `:196` multi-version
> group, `:200` multi-value digest group) — so the blanket rule is more conservative than the code in
> several cases. **Keep it blanket anyway**: knowing which shape a given PR resolved to means reading
> Renovate's resolution, which is not a thing to do at merge time. The exception is documented so a
> future reader can act on it deliberately, not so the rule gets relaxed by default.
>
> ⚠️ **This was found the wrong way round.** PR #288's branch was deleted on 2026-08-30 *before* this
> block had been read, in violation of the rule as it then stood; the code was read afterwards and
> happened to vindicate the action. That is luck in ordering, not method — had the rule been right,
> the deletion would have disabled the channel that had just silently cleared the `image-size`
> advisories (item #303). Read §2 and §4 in full before touching a Renovate branch.
>
> **Falsifiable prediction, recorded 2026-08-30:** the cargo lockfile channel is unharmed, so
> Renovate's next in-window run (Friday 2026-09-04, 06:00–08:00 UTC) should list
> `renovate/lock-file-maintenance-cargo-deps` on the Dependency Dashboard again — alongside
> `renovate/lock-file-maintenance` and `-python-deps`, both of which are already listed as awaiting
> schedule **with no branch on `origin` at all**, which is independent evidence that the dashboard
> listing comes from Renovate's update computation rather than from branch existence. If it does not
> reappear, this correction is wrong and the blanket rule should be restored without the exception.
>
> ✅ **CONFIRMED 2026-09-04.** The window run created PR #344 from `renovate/lock-file-maintenance-cargo-deps`
> (merged the same day). The channel was unharmed; the exception stands.

### Merging past `renovate/stability-days` — the rule (item #298)

The check enforces `renovate.json`'s `minimumReleaseAge: 3 days` — feature 034's control against a
compromised just-published release. Branch protection treats it as advisory, so the forge *permits*
merging past it; this section says when that is acceptable, so the answer stops depending on who is
at the keyboard.

**Default: HOLD.** Merging past a pending `stability-days` is permitted only when **all three** hold:

1. **The wait cannot satisfy it** — the pending state is *structural*, not *temporal*. Temporal:
   the release ages past a knowable date and the check goes green (the PR #263 zod case — wait).
   Structural: something resets the clock faster than it can run down (measured pre-#297: floating
   base-image tags rebuilt upstream re-pinned the digest weekly, so the 3-day clock never survived
   a regeneration).
2. **The posture has been measured first**, with the gate's own criteria, and recorded on the PR —
   for images, the `--severity CRITICAL --ignore-unfixed` recipe in
   [infra-image-scanning](infra-image-scanning.md); for packages, the SAST/audit gates on the PR
   itself.
3. **The update has security value now** — it clears a live finding or unblocks a red gate on
   `main`. Impatience does not qualify; that reasoning is the one `pnpm-workspace.yaml` records for
   rejecting `minimumReleaseAgeExclude` as a convenience lever.

Applied to the two cases that prompted the rule: **#263 was correctly parked** (temporal — the zod
transitive aged out at a knowable instant) and **#289 was acceptably merged** (structural at the
time — pre-#297 floating tags meant no wait would ever satisfy it — and its posture was scanned
first). They were both right, and the distinguishing fact is criterion 1.

**Post-#297 the structural case should no longer exist for the docker group**: the eight images are
version-tagged, so a proposal is a discrete release event and the cooldown is satisfiable. The
observation protocol in `specs/063-infra-image-version-pins/quickstart.md` (T014) confirms or
refutes this on the next `docker base images` PR — if `stability-days` is observed settling
unaided, criterion 1 should essentially never hold again and the whole rule collapses to **wait**.
(The one residual, a rebuilt tag's digest-only refresh resetting the clock, is closed since feature 121: such a
refresh now takes the newest digest that has already aged 3 days, from the
[digest record](#matured-digests-serving-the-record-feature-121).)

**Autoclose is normal and is not a failure.** When a bump is already satisfied on `main`, Renovate
closes the PR itself and deletes the branch — the title gains `- autoclosed`. Measured on PR #262
after a lockfile refresh had already delivered its content.

> ⚠️ **Use a TWO-dot diff to ask "what would this still change on `main`".** `git diff main...branch`
> is against the *merge base* and shows what the branch adds relative to a common ancestor — it will
> happily list changes `main` already has by another route. On PR #262 that misread produced "three
> version moves remain unique to this PR" when the two-dot diff showed it would have *downgraded*
> crates. `git diff main branch` is the honest question.

> ⚠️ **Autoclose needs the bump satisfied for EVERY dependency in the group — a hand-carry that is one
> version short does not close the PR, it SHRINKS it.** `finalize/prune.js` computes
> `remainingBranches = renovateBranches.filter((branch) => !branchList.includes(branch))`, and
> `cleanUpBranches` — the `- autoclosed` path — only ever sees those. A single unsatisfied upgrade keeps
> the branch in `branchList`, so the PR is never a candidate for closing at all.
>
> **Measured 2026-09-26 on PR #557** (renovate@44.115.10's own dist). Commit `3e7d257e` hand-carried
> the 2026-09-25 `docker base images` window under the heading "The bump (identical to PR #557)" and
> predicted in its own message that "PR #557 autocloses once this is on `main`". Six of the seven
> images landed at the digests PR #557 proposed, exactly; **`ollama/ollama` landed on `0.34.2` while
> PR #557 targeted `0.34.3`** — one patch short, with no rationale recorded anywhere in the commit and
> no allowlist entry that needed a version key, so it reads as a transcription slip rather than a
> decision. The dispatched run (4094, `renovate/mode` = LIVE) therefore **rebased** #557 instead of
> closing it: new head cut from current `main`, one file, `+1 −1`, retitled
> `chore(deps): update ollama/ollama docker tag to v0.34.3`, `mergeable` false → true, and a full CI
> cycle queued from scratch. It merged as that one-line PR at 03:17Z on 2026-09-27.
>
> **The check, before predicting an autoclose:** `git merge-tree --write-tree main <branch>`. A
> residual conflict names exactly the lines that still disagree — here it printed
> `dev-ollama.compose.yaml` and nothing else, which located the mismatch in one command against a
> 112-file two-dot diff that showed nothing useful. Compare per dependency against the branch: a
> commit message's claim about its content is not its content. (§2's `--is-ancestor` asks whether a
> branch is already wholly in `main`; the two-dot note above asks what a non-empty branch would still
> change; this asks whether a carry you believed was complete actually was.)
>
> **When hand-carrying a bot PR's content, derive the lines from the branch, never retype them** —
> `git diff $(git merge-base main <branch>) <branch>` is the authoritative list, and after the carry
> every `+` line in it must be findable verbatim on `main` (`git grep -F` each one). A carry is
> complete when `merge-tree` is clean, not when the commit message says it is.

> ⚠️ **Clearing a conflicted Renovate PR does NOT have to wait for Friday.** §1's "Renovate returns
> `not-scheduled` *before* branch creation" governs **creation** only. `updateNotScheduled` defaults
> to **`true`** (`config/options/index.js`) and `update/branch/index.js` bails solely when it is
> `false`, so an out-of-window run still *updates* a branch that already carries an open PR — and with
> `rebaseWhen: "conflicted"` a conflicted branch is regenerated from scratch. Run 4094 was dispatched
> at 23:50Z on a **Saturday**, ran at 00:00Z on the Sunday, and rebased #557 with no tick at all. A
> `rebase-branch=` tick (§2) is still the deterministic route, and it is the one that leaves a
> consumed-tick trace to read; this note only records that the window is not the obstacle it looks
> like.

---

## 5. The silent failure modes

These are the ones worth internalising, because none of them produces a red build or an error you can
search for. They produce **absence**, and absence reads as "nothing to do".

### A channel whose toolchain is missing dies silently

Renovate shells out through `execa` to regenerate a lockfile. If the binary is not on PATH, execa
rejects, Renovate **suppresses** the rejection to a single line on the dashboard:

```
## Repository Problems
 - ⚠️ WARN: execa promise rejection suppressed
```

and the channel simply never appears. No PR, no error, nothing to notice — every run, for ever.

Measured 2026-08-28 (item #218): with the schedule *and* budget taken out of the picture by an
`unschedule-branch` tick, the `pep621` channel still created nothing, because `renovate.yml` installed
pnpm and Rust and nothing for Python. The symmetry was the proof — the two channels with a toolchain
on PATH both produced PRs; the one without never had.

**So: a new manager means a new toolchain step in `renovate.yml`.** It currently provisions pnpm
(`scripts/install-pnpm.sh`, at the `packageManager` version — Node 26 has no corepack), Rust (rustup)
and uv (`astral-sh/setup-uv`).

**Rule out "nothing to refresh" before believing a channel is idle** — run the refresh by hand
(`uv lock --upgrade --dry-run`, `cargo update --dry-run`) and see whether work exists.

### "✅ Healthy" was decided without looking at anything that blocks a merge (item #485)

**Fixed 2026-09-19 — recorded because the shape recurs and the fix is narrow.**

The health digest read exactly one context, `renovate/stability-days`, which is **advisory**. On
2026-09-18 at 11:57:15Z it posted:

```
### Weekly Renovate health digest
✅ **Healthy.** No repository problems, no empty-PR or stale `renovate/*` branches.
…
| PR | created | stability-days |
| #478 — chore(deps): pin dependencies | 2026-09-18T07:02:16Z | success |
```

At that moment the weekly sweep on `main` had been **red since 07:02:22Z — five hours** — and #478
was **unmergeable on exactly that failure**, listed under a column whose only verdict reads
`success`. The digest was not wrong about what it looked at. It looked at the wrong thing.

**This was the second occurrence with a different cause.** It previously reported Healthy with two
red Renovate PRs on 2026-09-04; that one was about *PRs* being red, this one about **`main`** being
red. Neither fix covers the other, so the digest now does both reads:

- branch protection → any open Renovate PR blocked by a **required** context is named;
- the newest **scheduled** `infra-image-scan` run → `main`'s CVE posture.

Three things fail **closed**: an unreadable branch-protection payload, an unknown sweep verdict, and
a sweep run it could not find are each an anomaly, never a pass. Absence must not read as health —
that is the fault this whole digest exists for, and it had reproduced it one layer up.

> ⚠️ **The `stability-days` column is advisory and always was.** A `success` there says nothing about
> whether the PR can merge. The required set is reported above it in the digest.

### The release-age cooldown does not cover transitives

`renovate.json`'s catch-all `minimumReleaseAge: 3 days` gates the package Renovate **proposes**. It
does nothing about what a lockfile regeneration **drags in**, and pnpm 11 independently verifies the
lockfile against supply-chain policies on install:

```
✗ Lockfile failed supply-chain policy check (2494 entries in 10.8s)
[ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION] zod@4.5.1 was published at 2026-08-28T17:56:29Z,
within the minimumReleaseAge cutoff (2026-08-27T19:35:05Z)
```

Measured on PR #263: a fully compliant `@ag-ui/client 0.0.58 -> 0.0.59` resolved `zod@4.5.1`, published
1.7 hours earlier, and **six required contexts went red at `pnpm install`** — none of them about the
change. The tell is the breadth: when `okf` and `sast` fail together, suspect the install, not the code.

**Handling: wait.** The transitive ages past the ~24h cutoff and a re-run passes. Do **not** add it to
`pnpm-workspace.yaml`'s `minimumReleaseAgeExclude` — that list is for security-floor exceptions, and
using it here spends a security mechanism on impatience.

**The same control on the other two lockfile ecosystems (item #1187).** pnpm's `minimumReleaseAge: 4320`
(in `pnpm-workspace.yaml` and `tools/openwiki-generator/pnpm-workspace.yaml`) is enforced when pnpm resolves.
Nothing covered uv or cargo until 2026-12-05. The 2026-12-04 refreshes locked 29 Python releases (PR #1182,
among them `cryptography` 51.0.1, about 3 h old) and 14 crates (PR #1180) that were younger than 3 days.

- **uv: covered.** Each uv project's `[tool.uv]` sets `exclude-newer = "3 days"`, a relative duration that
  uv records in `uv.lock` as `exclude-newer-span = "P3D"`. Every `uv lock` honours it: a developer's, and
  Renovate's, which runs the same pinned uv from `setup-uv` (`binarySource: global`). `uv lock --check`
  stays stable as time passes, so `--locked`/`--frozen` installs are unaffected. Adding the setting
  re-resolved the four locks and moved 18 packages back to their previous release. That is the control
  working, and pip-audit was clean on the result. `renovate-workflow.guard.test.mjs` finds every committed
  `uv.lock` through git and fails if its project lacks the setting, uses less than 3 days, or the lock
  was not regenerated.
- **A uv security fix younger than 3 days** is the same case as pnpm's `minimumReleaseAgeExclude`: name
  that one package in `[tool.uv] exclude-newer-package` (e.g. `{ cryptography = false }`) with a comment
  that gives the advisory. Never delete `exclude-newer`. Remove the exception once the release has aged.
  The 12-hour `vulnerabilityAlerts` wait (item #1129) is shorter than this cooldown. So a Python security
  PR for a very new release can fail its `uv lock` artifact step until the release is 3 days old, or
  until it gets this exception.
- **cargo: an accepted residual**, recorded in §7.

> **DECIDED 2026-08-28 (item #271): this is ACCEPTED, not mitigated.** It is infrequent, it fails
> loudly and safely — a red gate, never a silent bad merge — and with this runbook it is a two-minute
> diagnosis. Mitigations were considered and rejected as costing more than the friction: shifting the
> Renovate window to dodge fresh publishes trades a certain constraint for a probabilistic one, and
> pinning the verify-time policy explicitly re-opens the cold-`--frozen-lockfile` question feature 034
> already settled. **If you are here because a PR is red on this: re-run after the cutoff. That is the
> whole procedure.** Revisit only if it starts blocking multiple PRs a week.

**The same cutoff also DELAYS a fix, silently.** The failure above is loud; this direction is not. A
lockfile refresh forced within ~24h of an upstream fix resolves the release *before* the fix, without
any error. Measured 2026-10-09: `graphql-yoga` 5.24.4 moved to the patched `@graphql-tools/utils` ^12
(item #674) at 2026-10-08 13:38Z. A refresh forced at ~12:00Z the next day resolved 5.24.2, leaving the
vulnerable 11.2.2 in place. The same refresh re-forced at 13:41Z resolved 5.24.4 and dropped it. So
**before forcing a refresh to pick up a fix, check the fix's publish time** (`npm view <pkg> time`)
and wait out the cutoff. Then **confirm the resolution in the regenerated lockfile**: a refresh that
merely ran is not proof that it picked up the fix.

### Extraction is not grouping

A `customManagers` entry makes Renovate *see* a second copy of a version. It does **not** make both
copies move in one PR — a later broad rule (`patch and minor`, `js majors`) will claim one half and
strand the other. Every such pair needs a `packageRule` matching **both** managers, ordered **after**
the broad rules.

This has been paid for three times: nx (PRs #141 and #193, both half-bumps *with* the manager already
in place), the Playwright image tag (#204), and the pnpm/Dockerfile pins (#225).
`renovate-workflow.guard.test.mjs` asserts the *resolved* group for each pair, because a rule that
merely mentions the package passes a weaker check.

### Grouping is not lockfile-proof: lockstep packages are pinned EXACTLY

A group rule governs **updates**. `lockFileMaintenance` is not an update of any one package: it
re-resolves every manifest **range**, and no `groupName` applies to it. So a ranged member of a
lockstep pair moves alone on a lockfile refresh, and the group rule never sees it.

Measured 2026-10-09:
- PR #695 moved `@playwright/test` (declared `^1.59.1`) to 1.64.0 while the app-ci image stayed on
  `v1.63.0-noble`. app-e2e ran **zero tests**: the #199 shape, from the one channel the `playwright pin`
  rule cannot govern.
- An earlier refresh had already moved `@nx/playwright` (declared `^22.6.3`) to 22.7.12, beside `nx`
  22.7.10 and `@nx/expo` 22.6.3. That was three Nx versions on one tree, and nothing checked it.

**The rule: `nx`, every `@nx/*` and `@playwright/test` are pinned exactly in every manifest, and every
`@nx/*` equals `nx`.** An exact pin leaves a refresh nothing to move, and turns the next version into an
ordinary update that the group rule *does* govern; for example, `renovate/playwright-pin` appeared on
the dashboard as soon as #699 pinned it. `check-toolchain-consistency.mjs` (the lockstep check, in
`guardrails / naming`) fails on a range or a disagreeing plugin, so loosening a pin back to `^` is
caught at review rather than on the next refresh.

### A pinDigest that collides with a version update on the same branch is DROPPED, silently

`docker:pinDigests` sits in `renovate.json`'s `extends`, and for `python:3.13-slim` it did nothing
at all for as long as it had been there. Not deferred — **discarded, every run.**

Measured 2026-08-30 (item #308) with `RENOVATE_PLATFORM=local RENOVATE_DRY_RUN=lookup` over the four
app Dockerfiles. Renovate logged this **eight times**, once per reference:

```
INFO: Ignoring upgrade collision (branch=renovate/docker-base-images)
      depName=python currentValue=3.13-slim previousNewValue=3.14-slim thisNewValue=3.13-slim
```

**The mechanism**, from renovate@44.52.0's own dist (`workers/repository/updates/branchify.js`,
`branchifyUpgrades`) — upgrades are de-duplicated **per branch** on
`` `${packageFile}:${depName}:${currentValue}` ``, and a second update for that key with a different
`newValue` is dropped outright:

```js
const upgradeKey = `${packageFile}:${depName}:${currentValue}`;
const previousNewValue = seenUpdates[upgradeKey];
if (previousNewValue && previousNewValue !== newValue) {
  logger.info({ … }, 'Ignoring upgrade collision');
  return false;                       // ← the pin is gone
}
```

`matchDatasources: ["docker"] → groupName: "docker base images"` puts *every* docker update on one
branch, so `3.13-slim → 3.14-slim` (version) and `3.13-slim → 3.13-slim@sha256:…` (pinDigest)
collide there and the **pin** loses.

> ⚠️ **The asymmetry was the tell, and it is worth recognising directly.** The 2026-08-30 docker PR
> added digests to `rust:alpine3.21` and `ghcr.io/astral-sh/uv:latest` **in the same files** while
> leaving `python:3.13-slim` bare. That looks like a budget deferral and is not: `alpine3.21` and
> `latest` carry no parseable version, so neither has a competing version update to collide with.
> A deferred update comes back; this one could not, ever.

It logs at **INFO**, never reaches the Dependency Dashboard, and produces no Repository Problem — so
it is this section's own theme once more: a setting that is present, doing nothing, reporting
nothing.

**The fix is a separate branch, not a hand-pin**: a `docker digest pins` packageRule scoped to
`matchUpdateTypes: ["pinDigest", "digest"]`, ordered after `docker base images`. A separate branch is a
separate `upgradeKey` namespace. **Verified rather than assumed** — re-running the identical lookup
with the rule present took the collision count from **eight to zero**, and the guard test asserts it.

It claims the digest *refresh* (`digest`) as well as the initial pin (`pinDigest`) because a refresh
is the one docker update that *always* shares its key with any version update of the same image. It
was scoped to `pinDigest` alone until 2026-09-04 (item #350): once `python:3.13-slim` carried a digest
(feature 063), its weekly refresh collided with the `3.14-slim` version update on the same key, eight
times per run, measured with the identical lookup, while the version update it lost to sat pending.
The python digest **never refreshed** — the #303 class reopened for python, reported nowhere. Widening
the rule took python's collision count 8 → 0, verified the #308 way, and the guard's control was
reversed to match.

### A release with no timestamp is pending FOR EVER — and a mixed group drops it silently

Measured 2026-09-04 on PR #347 (`renovate/uv-pin`), with the `uv pin` group rule in place and correct:
the eight github-releases sites moved to 0.12.8 and the four `ghcr.io/astral-sh/uv` image tags stayed
at 0.12.7. The guard test went red, as designed — a half-bump with the grouping rule present, which
§5's "extraction is not grouping" entry does not explain.

**The mechanism**, from renovate@44.62.0's own dist and a local `RENOVATE_PLATFORM=local
RENOVATE_DRY_RUN=lookup LOG_LEVEL=debug` over the dockerfile and regex managers:

1. `minimumReleaseAgeBehaviour` defaults to **`timestamp-required`** (`config/options`, added
   2025-10 as PR renovatebot/renovate#38363). `util/minimum-release-age.js`: a cooldown is set, the
   release has no `releaseTimestamp` → `isPending: true`.
2. The **docker datasource has timestamps only for Docker Hub** (`tag_last_pushed`; the datasource's
   own `releaseTimestampNote` says so). Every ghcr.io and quay.io tag, and every `pinDigest`, is
   therefore pending under any cooldown — not for 3 days, **for ever**. The log line is
   `Marking N release(s) as pending, as they do not have a releaseTimestamp and we're running with
   minimumReleaseAgeBehaviour=timestamp-required`, at DEBUG.
3. `updates/generate.js` `generateBranchConfig`: **if any upgrade in a branch is not pending, the
   pending ones are REMOVED** (`Branch is not pending, removing pending upgrades`). A group that mixes
   a Docker Hub or github-releases half with a ghcr.io/quay.io half ships the first and silently
   strands the second, every run. If *every* upgrade is pending the branch goes to **Pending Status
   Checks** on the dashboard instead — which is where `docker digest pins` sat, permanently, in 2026-09 (since
   feature 117 that group is `digest pins`).

So the two uv halves could never agree under a cooldown: github-releases picks the newest release
past 3 days, ghcr.io can never pass 3 days. **Decided 2026-09-04: the `uv pin` rule sets
`minimumReleaseAge: null`**, on the same rule that groups both halves (a later re-grouping would
inherit the catch-all), and the guard test asserts both halves resolve to no cooldown. The trade —
uv bumps skip feature 034's cooldown — is recorded on the rule itself.

**Not fixed by that decision, and worth knowing before reading the dashboard as healthy:**

- `quay.io/keycloak/keycloak` rides `docker base images` beside Docker Hub images, so its updates
  are dropped by step 3 whenever the rest of the group is ready. A keycloak security release is
  never proposed, and nothing reports it.
- `docker digest pins` (item #308) is all `pinDigest`, all timestamp-less, so it is pending for ever
  and the initial pins can only land from a dashboard tick.
- python's `digest` refresh collides with its `3.13-slim → 3.14-slim` version update on
  `docker base images` (the #308 collision, updateType `digest` this time — that rule only separates
  `pinDigest`), logged eight times per run at INFO and dropped.

**DECIDED 2026-09-04 (items #349, #350), both in `renovate.json`:**

- **Registries that cannot supply a timestamp do not wait for one.** A packageRule on
  `matchDatasources: ["docker"]` for `ghcr.io/` and `quay.io/` sets
  `minimumReleaseAgeBehaviour: "timestamp-optional"` — a release *with* a timestamp is still aged,
  one *without* proceeds. **Docker Hub deliberately stays `timestamp-required`**: its tags and digests
  carry `tag_last_pushed`, so the cooldown there is temporal and real; widening the rule to all of
  docker would silently disable feature 034's control for the images it actually works on. Add a
  registry to the rule only after checking the datasource still cannot time-stamp it. The guard test
  asserts both halves. Renovate WARNs once per run under this setting, and WARNs are what
  **Repository Problems** (and the item #311 health digest) are built from, so a top-level
  `logLevelRemap` demotes that one message to `info` — a *different* WARN still surfaces.
- **`docker digest pins` claims `digest` as well as `pinDigest`** — see the collision entry above.

Verified with the local lookup before and after: python collisions 8 → 0; `quay.io/keycloak/keycloak`
no longer appears among the releases marked pending for want of a timestamp. Those two runs could
*not* show the Docker Hub half: `hub.docker.com` was not on the dev container's egress allowlist
then, so locally every Docker Hub tag also lacked a timestamp and read as pending. **Allowlisted
2026-09-05** (`.devcontainer/egress-allowlist.json`; on the sandbox platform the operator must also
apply the host-side rule, see devcontainer-sandbox.md §4) — and observing it found the REAL Docker
Hub cause, which is not a cooldown at all:

> ⚠️ **Docker Hub's anonymous tag API returns 403 from page 11, and one 403 costs every timestamp.**
> `/v2/repositories/<repo>/tags?page_size=100` answers 200 for pages 1–10 and **403 Forbidden** from
> page 11 (measured 2026-09-05; `page_size=1000` is silently capped to 100). `library/node` has 9080
> tags. Renovate's default `dockerMaxPages` is **20**, so on a cold cache — every CI run — it asks for
> page 11, gets the 403, and `_getDockerHubTags` returns `null`: the *whole* timestamped result for
> that image is discarded and the registry tag list, which has no timestamps, is used instead. Under
> `timestamp-required` that is pending for ever, for node, python, postgres, redis, mongodb, opa,
> clickhouse and langfuse alike — the permanent "Pending Status Checks" on `docker base images`
> and `docker digest pins`, which read exactly like a 3-day cooldown that never elapsed.
>
> **Fixed 2026-09-05: `RENOVATE_DOCKER_MAX_PAGES: '10'` on the Run Renovate step** (`dockerMaxPages`
> is globalOnly, so it cannot live in `renovate.json`); the guard test asserts ≤ 10. Ten newest-first
> pages reached back to 2025-11 for node, so every live candidate has a timestamp. Verified: the same
> lookup then logged **zero** "no releaseTimestamp" markings, and the pending members were exactly the
> ones pushed inside the last three days (curl 8.22.0, otel-lgtm 0.32.1, mongodb 8.3.8, opa 1.20.2) —
> temporal, as designed. A candidate older than the 1000 newest tags would still lack a timestamp; the
> `Marking N release(s) as pending … timestamp-required` DEBUG line is how that would show.
>
> **Reproduction trap, paid for once:** Renovate keeps a 30-minute package cache at
> `/tmp/renovate/cache`. A local lookup made right after a failed Docker Hub fetch served that failure
> from cache and made *no* Hub requests at all — the run looked identical to the broken one and would
> have "disproved" the fix. Point `RENOVATE_CACHE_DIR` at a fresh directory for any re-measurement. This is also why the item #298 observation in §4 cannot yet be read as "the structural
case is gone": it moved from tag churn to timestamp availability.

### A DIGEST-class update is aged against a timestamp it often cannot have (item #412)

The section above is about a release with no timestamp. This is its sharper edge: for `pinDigest` and
`digest` updates renovate does **not** age against the tag's own `tag_last_pushed` at all. It ages
against **`newestMatchingVersionTimestamp`** — the timestamp of the newest release matching the
*current* value, taken from the **version** lookup
(`workers/repository/process/lookup/index.js`, `applyMinimumReleaseAgeToDigestUpdate`).

Two unrelated situations produce the same `undefined`, and both were live here until 2026-09-12:

| ref | why there is no timestamp |
|---|---|
| `mongodb/mongodb-community-server:8.0.8-ubi9` (125,788 tags) | the pinned tag is far outside the newest-1000-tag window `dockerMaxPages: 10` allows, so the version lookup has no release for it |
| `clickhouse/clickhouse-server:24.3` (2,483 tags) | same |
| `rust:alpine3.21` | the tag is not a *versioned* release, so no version matches it — even though the tag itself has a fresh `tag_last_pushed` (page 1) |

Under the default `timestamp-required` that is `isPending: true` **for ever**, and
`generateBranchConfig` then drops the pending upgrade from a branch holding a ready one. Logged at
**DEBUG** only. Net effect: `clickhouse` and `mongodb` were never digest-pinned at all, and `rust` —
already pinned — never had its digest **refreshed**, which is the item #303 class (advisories a
refresh would clear) silently reopened.

Raising `dockerMaxPages` is **not** the fix: Docker Hub 403s from page 11 anonymously (item #349), and
1,258 pages is not a cap. The fix is a rule scoped to `pinDigest` + `digest` on the docker datasource
running `timestamp-optional`. That is not a weakening — a pinDigest adopts **no new content**, it
records the digest of the tag we already pull, so there is nothing for a supply-chain cooldown to soak,
and the alternative on offer is not "wait 3 days" but "never". Docker Hub **version** updates keep
`timestamp-required`, where the timestamp is real; `renovate-workflow.guard.test.mjs` asserts both
halves so neither can drift into the other.

> **Narrowed by feature 121.** For an image in a Dockerfile or compose file, `digest` refreshes no longer come from the
> docker managers: the digest record serves them, every recorded digest has a time, and the 3-day wait applies on every
> registry. `timestamp-optional` still covers a first pin (`pinDigest`) and a digest outside those files.

Diagnose it with the local lookup, and read the RESOLVED BEHAVIOUR, not the message:

```bash
RENOVATE_PLATFORM=local RENOVATE_DRY_RUN=lookup LOG_LEVEL=debug RENOVATE_DOCKER_MAX_PAGES=10 \
RENOVATE_CACHE_DIR=$(mktemp -d) RENOVATE_ENABLED_MANAGERS=docker-compose,dockerfile \
npm_config_ignore_scripts=true npx --yes renovate@"$(cat .forgejo/renovate-version)" 2>&1 | grep -A 4 'no releaseTimestamp to age against'
```

> **Every local Renovate install takes `npm_config_ignore_scripts=true` (item #1334).** Renovate depends on `re2`.
> Its install script downloads a prebuilt binary, and for re2 1.27.2 on Node 26 linux-x64 that binary needs glibc
> 2.38. The dev container image is Debian 12, with glibc 2.36, so the binary fails to load and the script falls back
> to `node-gyp -j max rebuild`: **one C++ compiler per CPU the cgroup allows.** Measured 2026-12-24 in a throwaway
> container of the dev container image (Renovate 45.39.0):
>
> | | `--cpus` | compilers | peak memory | time |
> | --- | --- | --- | --- | --- |
> | plain install | 4 | 4 | 2.0 GB | 138 s |
> | plain install | 20 (what the dev container sees) | 20 | **5.2 GB** | 131 s |
> | `--ignore-scripts` | 20 | 0 | 1.3 GB | 40 s |
>
> The build finished under a 6 GB cap, so in the dev container's 10 GiB it completes. But it takes half the cap,
> and the cap is shared with every other session in the container. BELAY's container has a 5 GiB cap; there the
> kernel killed `npm` and left the compilers thrashing for an hour (BELAY item #179). Without the native module,
> Renovate prints a stack trace about the missing re2 binary and falls back to JavaScript regexes, which may accept a
> pattern that re2 would reject. **CI stays the authority for regex validity**, so CI keeps the real install.
> The runner image, `node:22-bookworm` with setup-node's Node 26, has the same glibc 2.36, so CI presumably compiles
> too. This was not confirmed in a log, because job logs cannot be read on this forge (item #268). But guardrails'
> `renovate-config-validate` step has a p50 of 64 s over the last 10 runs, against 27 s for a cold run on 2026-08-30.
> That cost is accepted: the step takes about a minute, with a 10-minute timeout, on the runner's own memory and not
> the dev container's.
> Runaway compile: [the dev container runbook](devcontainer.md#a-runaway-native-compile-node-gyp--j-max).

> ⚠️ **Do not count the `no releaseTimestamp to age against` lines.** That debug line is emitted under
> **both** behaviours — it says a timestamp was absent, not that anything stalled. Counting it reads
> the fix as a regression: the count here went 3 → 6 *because the fix also made a previously invisible
> file visible*. The signal is the `minimumReleaseAgeBehaviour` field in the object logged beside it —
> `timestamp-required` stalls for ever, `timestamp-optional` proceeds.

### Matured digests: the recorder (feature 121, item #1313)

Renovate knows only a tag's **current** digest and ages a refresh from that digest's push time. A tag rebuilt more
often than the 3-day cooldown restarts the clock every time, so its pin is never refreshed. Registries do not list a
tag's past digests, so they have to be written down as they appear.

**What it does.** The step `Record the pinned images' digests` in `renovate.yml` runs
`scripts/digest-recorder.mjs record` before Renovate on every live run. It reads every image pinned by tag and digest
in a Dockerfile or compose file (`scripts/lib/digest-pins.mjs`; `docs/` and test fixtures are not read), asks the
registry for the tag's current index digest, and appends an unseen one to that tag's record. Images listed in
`.forgejo/matured-digest-exclusions.json` are skipped.

**Where.** The data branch `renovate-digest-record`, one file per tag at `records/<registry>/<repository>/<tag>.json`.
Its history is its own, not a branch of `main`; never merge it. The recorder creates it on its first live run.

- `history` is append-only: an entry is never changed or removed.
- `releases` is rebuilt each run from the `history` entries whose digest the registry still serves.
- An entry's `version` is its age reference, `YYYYMMDDHHMMSS` UTC: the **later** of the registry's push time and the
  moment the recorder first saw the digest. So a digest starts ageing when it is first recorded, even if it was pushed
  days before.

**Renovate reads the commit the recorder checked, never the branch by name (item #1336).** The step outputs `ref`, and
`renovate.yml` puts it in the record's URL (`RENOVATE_CUSTOM_DATASOURCES`, so `renovate.json`'s manager names no URL).
A commit pushed after the check is not read. When there is no verified commit, the URL's ref is `unverified` and
Renovate reads no record that run: every record lookup fails on the dashboard, and no digest is proposed from the
record. This happens after a foreign commit, or when any record file on the branch is not valid JSON or breaks the
contract. One bad file withholds them all, because the commit the run writes still holds it. The log line
`no verified commit … — Renovate reads no record this run` names the file. Fix or remove it, and the next run
serves again.

**The author check is only as good as the branch protection.** The recorder checks the account the forge attributes
each commit to, which anyone with write access can imitate by committing under the bot's email. Branch protection is
what stops that: push to `renovate-digest-record` restricted to `mcm-renovate`, with no teams, no deploy keys, and
admins included. The weekly digest's **Matured digests** section checks the live rule with its admin token (the
recorder's own token gets 403) and marks anything else ⚠️, an unreadable rule included. This forge build has no
force-push setting. Forgejo refuses a non-fast-forward push to a protected branch, as read in its pre-receive hook; it
was not tested live. Measured 2026-12-24: push restricted to `mcm-renovate`, no deploy keys, **`apply_to_admins` off**.

**Why a failure does not stop Renovate.** The step is `continue-on-error`: a security update must not wait for a
registry hiccup. An image that fails is reported and skipped, the others are recorded, and the next run (at most 12 h
later) tries again. The cost of a missed run is that a digest starts ageing later, or that one replaced within the gap
is never seen.

**Reading a failure.** The step's log has one line per image, `recorded|unchanged|error <image> <digest> <stamp>`, and
a `::warning::digest-recorder:` line per failure:

| warning | what to do |
|---|---|
| `<image>: … → 429` or `→ 5xx` | the registry refused or was down; nothing, unless it repeats |
| `<image>: … tags/<tag> → 404` | upstream removed the tag; move the pin to a tag that exists |
| `<image>: … breaks the record contract` | the file on the data branch was damaged; look at that branch's history |
| `recent commits are not all mcm-renovate's` | somebody else wrote to the data branch. The recorder writes nothing until those commits are gone, and Renovate reads no record meanwhile. Read them, then remove them (this needs the branch protection lifted) |
| `writing … → 409` or `→ 422` | something changed the branch during the run; the next run starts from the new state |

**In the weekly health digest.** Each run also logs itself in `records/_runs.json` on the data branch (outcome, failed
images; the last 30 runs). The digest's **Matured digests** section reads it and lists this week's failed or partial runs
and every hole over 18 hours, which is one missed run. A run that could not write to the branch at all shows as such a
hole. Below that, one row per pinned image: the pin's digest, the newest recorded one, and the newest one that has aged
3 days, with their ages. A row marked ⚠️ has a pin over 10 days old although a newer digest is ready: look at the open
`digest pins` PR, or at the rule that holds the image.

Check it from a checkout at any time, writing nothing: `node scripts/digest-recorder.mjs record --dry-run` (without
`RENOVATE_TOKEN` it compares with an empty record, so every image prints `recorded`).

### Matured digests: serving the record (feature 121)

A regex manager in `renovate.json` reads each pinned tag's record as a list of releases, and Renovate's own 3-day
`minimumReleaseAge` picks the newest one that has aged. The datasource itself, `format` and URL, is defined **only** in
`renovate.yml` (`RENOVATE_CUSTOM_DATASOURCES`), because its URL names the forge and the verified ref. Never add a
`digest-record` entry to `renovate.json`: Renovate merges `customDatasources` one level deep, so it would replace the
workflow's entry whole, and every record lookup answers `no-result`. That is how no digest pin was proposed from
2026-12-21 to 12-26 (27 `custom.digest-record … no-result` lines on the dashboard); `check-matured-digest-coverage.mjs`
now fails such an entry. Its refreshes join `digest pins`: same branch, same required
scans, same automerge policy. The docker managers still move tags; they no longer refresh a digest under an unchanged tag.

**The stamp.** A digest cannot be ordered, so each pin carries its digest's time on the line **directly above** it:

```dockerfile
# renovate-matured: 20261219173903
FROM node:26-bookworm@sha256:46b147…
```

It equals that digest's `version` in the record, or the image's build time while the digest is not recorded yet.
Renovate moves the stamp and the digest together.

**Changing an image pin by hand, or adding one:** edit the `image:tag@sha256:…` line, then

```bash
node scripts/digest-recorder.mjs restamp --write   # only changes `# renovate-matured:` lines; needs origin and the registry
```

When Renovate moves an image to a new tag it runs the same command itself (`postUpgradeTasks`), so that PR arrives with
the right stamp. If the command fails there, Renovate posts an artifact error on the PR: run it on the branch.

**The gate.** `scripts/check-matured-digest-coverage.mjs` (guardrails, `naming`) fails on a pin without a stamp, because
nothing would ever refresh it, and names the file and line. It also fails when one digest carries two stamps, when the
Renovate manager would not read the pin, or when `renovate.json` loses a rule the mechanism needs.

**An image the recorder cannot read** (a registry without anonymous access) goes into
`.forgejo/matured-digest-exclusions.json` as `{ "image": "registry/repository:tag", "reason": "…" }`. It also needs a
`renovate.json` packageRule, after the one that turns docker `digest` updates off, that turns them back on for that
image. The gate requires both.

**"Could not determine new digest for update (custom.digest-record …)"** on the Dependency Dashboard, or "Some dependencies
could not be looked up" in a PR, means that pin's current digest is not among its record's `releases`. Either it is new,
and the next recorder run adds it from the pin's stamp, or the registry no longer serves it, and the warning lasts until the
pin moves. It blocks nothing. Any other lookup failure listed there is real.

**Testing a change to these rules.** A dispatched run cannot do it: Renovate reads `renovate.json` from `main`, whatever
branch the workflow runs on. Run Renovate locally against the branch, writing nothing:
`RENOVATE_DRY_RUN=full RENOVATE_FORCE='{"baseBranchPatterns":["<branch>"],"useBaseBranchConfig":"merge"}'`, with the
step's other settings from `renovate.yml` and a forge token that can read repositories, issues, the user and organizations.
Install it with `npm_config_ignore_scripts=true` (see the re2 note in §5, item #1334).

### A manager that matches no FILES is indistinguishable from one with no work (item #412)

`docker:pinDigests` was in `extends` the whole time `ollama/ollama:0.32.1` sat un-pinned, because the
file it lives in was never **extracted**. renovate@44's docker-compose manager defaults to
`/(^|/)(?:docker-)?compose[^/]*\.ya?ml$/` — the **basename must start** with `compose` or
`docker-compose`. This repository also names compose files `<thing>.compose.yaml`, and all five such
files were invisible to every manager: a debug run mentioning clickhouse and mongodb forty-odd times
each mentioned `ollama` **zero** times in 7,842 lines.

This is §5's own shape once more — nothing failed, nothing warned, and the absence read as health.
The cheapest check is a grep of a debug run for an image you *know* is referenced; if the count is
zero, the question is not "why no update" but "is the file even seen":

```bash
grep -c 'dev-ollama' renovate.log   # 0 = the manager never looked at it
```

Fixed in `renovate.json` under the top-level `docker-compose` key, **not** by renaming the files — a
rename moves the trap to the next file someone names naturally. Widening what Renovate *sees* also
widens what it *rewrites*, so check the blast radius: here it newly matched two `docs/proposals/**`
documents carrying deliberately stale refs, which is why `docs/proposals/**` joined `ignorePaths` in
the same change. `infra-image-scan.test.mjs` asserts both halves.

### A version number that does not advertise a breaking change

`@copilotkit/*` ships breaking API changes in **minor** bumps. It is grouped separately behind
`dependencyDashboardApproval`, exactly like the `cargo 0.x` rule, because one breaking member makes a
whole batched PR unmergeable *and* unsplittable — and Renovate regenerates it weekly, so the routine
bumps riding with it stay blocked for as long as the migration takes (measured on PR #263).

### The pnpm hook needs `allowScripts`

`.pnpmfile.cjs` rewrites the zod peer dependency of two `@ag-ui` packages at install time. Renovate passes
`--ignore-pnpmfile` to pnpm unless its global `allowScripts` is on, and CI then rejects the lockfile it writes with
`ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` (measured 2026-12-11, PR #1215). So the Run Renovate step sets
`RENOVATE_ALLOW_SCRIPTS: 'true'`. Packages' install scripts stay off, because `ignoreScripts` defaults to true: never
set it to false, in `renovate.json` or the environment. `renovate-workflow.guard.test.mjs` asserts all of this. Item
#1223 removes the hook and the setting together.

### Majors that cannot land: a held major needs its OWN group, and an override is never widened

Feature 081 US5a (item #254). Two kinds of weekly major proposal could never merge, and both are now
stopped in `renovate.json`, asserted on the RESOLVED rules by `renovate-workflow.guard.test.mjs`:

- **Override "majors" in `pnpm-workspace.yaml` are disabled.** The npm manager reads a keyed security
  override's value (`undici@<6.27.0: '>=6.27.0 <7'`) as a direct range and widens its cap to the newest
  major. That closes no advisory and silently hands a dependent a major it never declared. Six were
  pending on 2026-10-18. `major` is `enabled: false` for that file. Patch and minor stay open, because a
  genuine floor raise arrives on them. `check-override-consistency.mjs` also fails any value cap past
  `<key major + 1`. **Reject such a proposal; never merge one.**
- **SDK- or lint-pinned toolchain majors wait for a tick.** These are @babel/core and @babel/runtime,
  typescript, and async-storage. (jest/babel-jest/@types/jest were held the same way until the SDK 58
  move, feature 087, lifted that hold.) Each rule's description holds its measured blocker and its
  re-check rule.
  - **Approval, not `allowedVersions`.** What a ceiling admits depends on the dep's versioning. US4
    measured `'<18'` admitting *only* 18.0 under semver-partial. An approval gate has no version
    semantics.
  - **One group per hold.** renovate@44 `updates/generate.js` sets a branch's
    `dependencyDashboardApproval` to `upgrades.some(...)`. A held major left inside `js majors (review
    individually)` would put *every* js major behind one tick, and that one tick would release them all.
    So a gated rule always sets its own `groupName`, ordered after `js majors`.
  - **Ticking one is a decision.** Read its LIFT condition first. Ticking it before then only re-proposes
    a PR that cannot go green.
- **Two GitHub-Actions majors are held by `allowedVersions`, not by approval.** Both are regexes or
  plain ceilings placed after the `ci tooling` group rules (`ci actions` before feature 117), so that the last
  matching rule wins.
  - **`actions/upload-artifact` stays below v4** (item #912). This forge's runner refuses v4 and later:
    `GHESNotSupportedError: … upload-artifact@v4+ … not currently supported on GHES`. That was measured
    on both runner labels on 2026-10-16 (spec 081 research T004), the fourth measurement after specs
    023, 042 and 048. A Forgejo release note claiming support does not lift it. Re-run the two-label
    probe and read the step outcome.
  - **`java-jdk` (the `java-version` that `actions/setup-java` takes) stays at 17** (item #913). It is
    an Android toolchain pin: the Expo SDK's React Native gradle plugin builds with
    `jvmToolchain(17)`. It moves in the Expo SDK PR that changes that, never with the action. Its
    ceiling is the regex `/^17\./`, because `java-jdk` uses semver-partial versioning, under which
    `<18` admitted exactly 18.0 and blocked 17.

### A packageRule whose MANAGER does not exist — the rule/extraction gap (item #560)

"Extraction is not grouping" has a sharper sibling: a `packageRule` matching packages that **nothing
extracts**. The rule resolves, the guard that checks the rule passes, and no update is ever proposed.

<!-- history:begin -->
Measured 2026-09-25. `renovate.json`'s minio rule says, in its own description:

> "What still needs tracking is the **SOURCE release**, read from the build args in
> `infrastructure-as-code/docker/minio/Dockerfile` **by the customManager below**."

**There is no such customManager.** All nine are scoped to other files. Renovate's own extraction
report — the Dependency Dashboard's *Detected Dependencies* — listed that Dockerfile with **two**
dependencies, `golang` and `alpine`; `MINIO_TAG` and `MC_TAG` were absent. So `MINIO_TAG` sat at
`RELEASE.2025-09-07T16-13-09Z` for a year with nothing proposing a bump, while the image it builds
failed its own CVE gate every week on three `amqp091-go` Criticals a newer release would clear.

And the guard was green throughout, because it asserts the **rule** against a *synthetic* dep:

```js
const sourceDep = (depName) => ({ manager: 'custom.regex', datasource: 'github-releases', depName });
const versioning = resolvedVersioning(sourceDep('minio/minio'));   // resolves fine — proves nothing
```
<!-- history:end -->

**Read the DASHBOARD, not the config.** The per-file dependency counts under *Detected Dependencies*
are Renovate telling you what it actually extracted; a rule is only a claim about what it would do if
it ever saw the dep. `infra-image-scan.test.mjs`'s
`(412) every compose file carrying an image ref is VISIBLE to Renovate` is the shape a guard needs —
it asserts visibility, not configuration.

One trap when adding a missing manager for a from-source build: such a Dockerfile typically
**verifies each tag resolves to a pinned commit and fails the build otherwise**, and a regex manager
cannot compute a commit sha. So a naive manager trades silence for "a proposal that can never build",
which is a new silent failure. Decide and record which it is.

**How item #560 ended (feature 080).** The from-source build was retired rather than given a
manager: its upstream had stopped releasing, so a working channel would only have made a frozen
dependency graph's staleness visible. The replacement, `rustfs/rustfs`, is a digest-pinned Docker Hub
pull in three compose files, and `renovate-workflow.guard.test.mjs` asserts the property this section
is about — every file that pins it is **extracted** (matches a docker-compose `managerFilePatterns`
entry and is not ignored), mutation-tested by narrowing the pattern — not merely that a rule names it.

### `cmd1 && cmd2` under `bash -e` — the second command's silence is invisible

A step body of two gate commands reports **one** outcome, so "the first crashed and the second never
ran" is indistinguishable from "both ran and one found something".

Measured on the 2026-09-25 weekly sweep (item #562). `check-sast-findings.mjs --check-expiring`
crashed on its own **announced** no-report path — it prints that an absent report is fine, then throws
one frame later because the scope guard demands a field a synthesised report cannot have. The step is
`bash -e`, so `check-infra-image-findings.mjs --check-expiring` on the next line never ran either:
feature 057's entire expiry/unmatched tier had been dead since **2026-09-12**, reported as
`expiry_step=failure` and nothing more.

It hid for two weeks because on 2026-09-18 the red gate **skipped** the step (the item #484 fault), so
the crash could not surface. Item #484's `always()` is what let it run and expose itself — the fix
working as designed, one layer down.

> ⚠️ **Run the STEP, not the commands.** The identical defect existed in
> `check-infra-image-findings.mjs` on `generatedForImages`, and was invisible until the first command
> stopped aborting. Verifying each command alone would have declared the fix complete. Reproduce a step
> the way CI runs it:
> ```bash
> bash -e -c 'node scripts/check-sast-findings.mjs --check-expiring &&
>             node scripts/check-infra-image-findings.mjs --check-expiring'
> ```

> ⚠️ **These two gates PASS in a working tree and fail on a fresh checkout.** Both read a gitignored
> `reports/findings.json` that a previous local run leaves behind. Only a clean checkout — i.e. every
> CI run — takes the absent-report path. `git archive origin/main | tar -x -C "$(mktemp -d)"` is the
> cheapest way to see what CI sees.

### The health digest reads a WEEKLY run, so a fixed `main` still reads red (item #563)

`renovate-health.mjs` used to report the newest **scheduled** sweep as `main`'s posture. On 2026-09-25
the 04:00 cron was red on one finding, the fix merged at 12:23Z, and the same gate passed on `main` at
12:33Z — and the digest still answered `❌ main is failure`, for the six days until the next cron.

That is §5's own theme inverted: absence read as health, then a **stale verdict read as live**. It now
reads the newest run of that workflow **on `main`** by schedule *or* push, names the event, and states
any superseded verdict rather than dropping it.

- A **push run is an equally authoritative verdict**: the workflow runs the full, un-path-gated sweep on
  every non-`pull_request` event — the path filter is on the *trigger*, not on the scan's scope. What a
  push cannot promise is that it fires at all, which is why the cron stays the safety net.
- **`prettyref` is the branch discriminator.** `head_branch` is **null** on every run this build
  returns; `prettyref` carries `main`, a branch name, or `#557` for a PR. Without it the same page
  offers a red push run on a Renovate branch as `main`'s posture.

---

## 6. Triage checklist

This checklist is for a red or silent Renovate run. The weekly read of the #311 digest is §12.

1. **Is it red, or did it never run?** Absence is the common case. Check **Repository Problems** first.
2. **Is the failure about the change?** If unrelated gates fail together, look at the install step.
3. **Is `main` the right baseline?** `app-e2e` is path-gated; a run of config-only commits skips it, so
   "green on main" can mean "not exercised on main". Find the last commit that actually ran the job.
4. **Change one variable.** Redirect a single dependency rather than reinstalling a whole branch.
5. **Print the value, do not reason about it.** The mongodb 7.6.0 investigation (item #264) turned on
   printing the client metadata document — `{}` versus a full document — after two plausible
   hypotheses about servers and versions had both been falsified.
6. **Is the branch older than the fix?** `rebaseWhen: "conflicted"` means a fix landed on `main`
   never reaches a Renovate branch that does not conflict. Measured 2026-10-09: #696 (a Python-only
   lock refresh) failed `sast` on an advisory that `main` had allowlisted three days earlier, because its
   base was five days old. Check `git merge-base origin/main origin/renovate/<branch>` against the fix's
   commit. **For an eligible PR the controller now does this itself (item #1300):** when one is red on its
   own change and `main` has moved past its merge base, the next pass ticks `rebase-branch=` once per
   (PR, main sha), within the cap of 3 per update set, and dispatches once; the 2026-12-18 #1288 fix
   (PR #1299) needed a hand tick and a live dispatch. **For an ineligible PR, after landing a main-side fix
   for a gate, tick `rebase-branch=` on every open Renovate PR that failed that gate, and dispatch once (§3).**
   The setting stays: rebasing every branch on every `main` merge would cost a ~35-minute app-e2e cycle per
   branch on the one runner, and the controller rebases only PRs that are red and so cannot merge anyway.
7. **Which package moved?** A lock-file refresh's body lists no transitive update. The controller's
   lockfile-moves comment on the PR (item #1304, §11) ranks every version move per lockfile; read the failing
   job against its top rows before diffing the lockfiles by hand.

## 7. Accepted residuals — decided, not overlooked

Recorded from the 2026-08-30 latent-issue audit so the next reader knows each was *seen* and
*decided*, rather than rediscovering it as a suspected defect:

- **`engines.node: ">=22.13"` is a FLOOR, not a pin, and it stays one.** Every pin runs 26.x; the
  floor states compatibility, not reality. `check-toolchain-consistency.mjs` checks satisfaction,
  deliberately. Raise the floor only when a tool requires it — and note item #225's still-unenforced
  criterion that a pnpm bump re-checks it.
- **Node rides three Renovate groups.** Workflow `node-version` entries ride `ci tooling`
  (github-actions manager), except the controller workflow's, which rides `automerge controller` (item #1300);
  Dockerfile `FROM node` rides `docker images` (`ci actions` and
  `docker base images` before feature 117). A Node bump can
  therefore arrive as three PRs. A **patch or minor** split is harmless and accepted. A **major** is
  not: merged apart, CI tests on one Node while the image ships another, and the Playwright image
  carries a third Node of its own choosing (v1.65 moved to 26, with no corepack — PR #1013 ran zero
  tests). So since item #992 `check-toolchain-consistency.mjs` fails any tree whose `FROM node:`,
  `node-version:` and Playwright `EXPECTED_NODE_MAJOR` disagree on the **major**. Each Renovate
  major half therefore arrives red on purpose: hand-write the major as ONE change (images, every
  setup-node, the Playwright image) and let it supersede both branches — never tick them.
- **`runs-on: ubuntu-latest` is extracted** by the github-runners manager (15 refs at the audit). On act_runner
  the label maps to a runner-side container and a "bump" would be meaningless — if such a proposal
  ever appears, close it as not applicable (it is not a `lockFileMaintenance` PR; the §4 rule about
  hand-closing marks only that one label rejected, which is the intent here).
- **`npx --yes renovate@44` was major-pinned and Renovate could not see it** — resolved by item
  #1126: the version is one exact line in `.forgejo/renovate-version`, tracked by a customManager
  (npm datasource), so the bot proposes its own upgrades and each bump PR runs guardrails' strict
  validator with the new release before it can merge.

The audit's *actionable* findings are items **#307** (floating/rotting merge-gating toolchains:
Rust, semgrep, cargo-audit, uv), **#308** (the #297 class in app Dockerfiles), and **#309**
(`renovate-config-validator` runs nowhere in CI). **All three are now closed** — see §5 (the
pinDigest collision #308 turned up), §8 and §9.

- **`Cargo.lock` refreshes are not held to the 3-day cooldown (item #1187).** Stable cargo has no
  publish-time filter: nothing like uv's `exclude-newer` or pnpm's `minimumReleaseAge`. PR #1180
  (2026-12-04) locked 14 crates younger than 3 days, `rustls` 0.23.48 at about 12 h among them. The
  available substitutes were judged worse than the gap. Pinning every transitive with `=` freezes
  security fixes as well. Replaying the lock refresh by hand 3 days later throws away the channel that
  keeps the gates green (§1). What remains: Renovate's `minimumReleaseAge` still gates every crate it
  *proposes*. crates.io yanks a compromised release, and `cargo-audit` in `sast` fails a lock that
  holds an advisory. A refresh PR is reviewed before merge, so read its crate list for anything only
  hours old. Revisit if cargo gains a publish-time filter.

Two residuals were *added* by #307 and are recorded here rather than left to be rediscovered:

- **`curl https://sh.rustup.rs | sh` remains an unversioned script piped to sh in the toolchain image
  ONLY.** Every CI job left it: `guardrails`' `sast` in item #1114, then `app-ci`'s `mc-service-checks`
  and `renovate.yml` in item #1119. All three now bootstrap through `scripts/ci-install-rustup.sh`, a
  sha256-verified `rustup-init` 1.29.3 with `--default-toolchain none`. Those jobs run only on the amd64
  runner, which CI showed reaching `static.rust-lang.org`, so neither objection below applies to them.
  The `mcm-ci-curl-pipe-shell` Semgrep rule no longer accepts `sh.rustup.rs`, and
  `renovate-workflow.guard.test.mjs` fails any workflow that pipes it into a shell. For the image,
  this is item #307's criterion 5 met for uv and **not** met for rustup, deliberately. What that script installs is `rustup` (a bootstrapper), and the thing that decides
  which compiler runs — the toolchain — is now pinned by `rust-toolchain.toml`, so a change in
  rustup cannot change the compiler. The pinnable alternatives both cost more than they buy: the
  archive **binary** (`static.rust-lang.org/rustup/archive/<v>/x86_64-unknown-linux-gnu/rustup-init`)
  hard-codes the architecture, which would break a non-amd64 devcontainer build; the archive
  **script** path could not be verified from the dev container at all, because
  `static.rust-lang.org` is not on its egress allowlist — and shipping an unverified URL into four
  install sites is the trade this repository declines. Revisit if rustup itself is ever implicated.
- **`backend/mc-service/Dockerfile` still builds `FROM rust:alpine3.21@sha256:…`** — a version-LESS
  tag, so Renovate can only churn its digest and can never propose a classified update. Re-tagging
  it is a change under `backend/`, which is SDD-gated, so it is an accepted divergence recorded in
  `rust-toolchain.toml` and in the rust packageRule (`ci tooling`, `rust major` for majors; the `rust toolchain`
  group before feature 117) (item #307, criterion 1). A guard
  test asserts the toolchain group does **not** claim it — the failure that would matter is
  Renovate proposing a Rust *release* number as a *docker tag*.

## 8. Pinned toolchains and where each pin lives (item #307)

Item #303's principle, restated because #307 applied it four more times: **a floating reference
means no version, and no version means no classification and no reproducibility; a pin with nothing
maintaining it trades a floating reference for a rotting one.** So every pin below is (a) exact,
(b) the same at every site, and (c) tracked by something that will move it.

| tool | the pin lives in | sites | how Renovate sees it | grouped? |
| --- | --- | --- | --- | --- |
| **Rust** | `rust-toolchain.toml` (`channel`) | that file + the devcontainer's baked `--default-toolchain` | built-in **`rust-toolchain`** manager (depName `rust`, datasource `rust-version`) + a customManager for the devcontainer half | **yes** — `ci tooling` (`rust major` for majors; `rust toolchain` before feature 117) |
| **semgrep** | `scripts/sast-scan.mjs` (`SEMGREP_PIN`) | one | customManager, `pypi` | no — one manager, one depName |
| **cargo-audit** | `scripts/ci-install-rust-audit.sh` (`CARGO_AUDIT_VERSION=`, with a pinned sha256 beside it, item #1114, which the checksum refresh below moves in the same branch) and the toolchain image (`cargo-audit@X`) | two | customManager, `github-releases` `rustsec/rustsec` (tag `cargo-audit/vX.Y.Z`; not `crate`, item #1337) | no — one manager, one depName |
| **rustup-init** (every CI job) | `scripts/ci-install-rustup.sh` (`RUSTUP_VERSION=`, sha256 pinned beside it; items #1114, #1119) | one | customManager, `custom.rustup-dist` (`release-stable.toml`, the file rustup's self-update reads; not `github-tags`, item #1337) | no |
| **pip-audit** | `scripts/sast-scan.mjs` (`PIP_AUDIT_PIN`, item #1120) | one | customManager, `pypi` | no — one manager, one depName |
| **python** (the interpreter minor) | `agents/movie-assistant/.python-version` (3.14) — the images are held to it by a docker `allowedVersions` ceiling derived from that pin (`<3.15`) | **1 pin + 8 image refs + 4 `requires-python` floors + 4 lockfiles** | pyenv for the pin and docker for the images — **the same depName AND the same datasource**, so a rule keyed on datasource+packageName reaches both; pep621 sees the floors on the *python-version* datasource, deliberately out (see below); the locks ride `lockFileMaintenance` | **yes** — `docker images` (`python major` for majors; the `python toolchain` group of feature 067, item #366, before feature 117) |
| **uv** | the version string, at every site | 3 install-script URLs + 6 `setup-uv` inputs (renovate.yml's `advisory-check` job added the sixth, feature 117) + **4 image tags** (#308) | customManager (`github-releases`) for the first two shapes; the built-in **docker** manager for the image tags | **yes** — `ci tooling` (`uv major` for majors), which is what joins the two managers; the `uv pin` group before feature 117 |
| **docker compose** (dev container plugin) | `.devcontainer/toolchain.Dockerfile` (`DOCKER_COMPOSE_VERSION`) | one | the annotation-driven customManager (§10): `# renovate: datasource=github-releases depName=docker/compose` | no |
| **PowerShell** (dev container) | `.devcontainer/toolchain.Dockerfile` (`POWERSHELL_VERSION`) | one | the annotation-driven customManager (§10), with `extractVersion` because the tags carry a `v` the ARG does not | no |
| **gradle**, **Android command-line tools**, **Spec Kit**, **ccusage** | `.devcontainer/toolchain.Dockerfile` (`GRADLE_VERSION`, `ANDROID_CLT_VERSION`, `SPECKIT_VERSION`) and `scripts/lib/cc-usage/write-oracle.mjs` (`CCUSAGE_VERSION`) | one each | **deliberately not managed**: each has a written reason in `.forgejo/version-pin-exclusions.json` (§10) | — |

**The advisory check runs first in every Renovate run (feature 117).** `renovate.yml` has two jobs.
`advisory-check` runs `scripts/dependency-advisory-check.mjs`: the SCA scanners and the `sast` gate
against the checked-out commit, the non-required `dependency-advisories` status, and one backlog item
per blocking advisory (filed with `DEP_AUTOMERGE_TOKEN`; with no token it still posts its status and
says `reason=no issue token`). `renovate` declares `needs: advisory-check` with `if: !cancelled()`, so
an advisory never stops Renovate, and on the Friday run the check finishes minutes before the window
opens. A red `advisory-check` turns the RUN red while Renovate itself succeeded, so `renovate-health.mjs`
judges the window run by its `renovate` job (the `/actions/tasks` row whose `run_number` is the run's
`index_in_repo`), and `renovate-verdict.mjs` only ever judged the `renovate` job's own log. Those rows are
repository-wide and newest-first, so it pages them until it passes a row older than the run: the digest runs four
hours after the window, and on 2026-12-18 the window PRs' CI had pushed the run's jobs to page 3, so a one-page read
called a passing advisory check "not run" (item #1295). A page it cannot read leaves the line "not available". A dispatch
with `dryRun=true` makes the check print what it would post and file, writing nothing.

**The checksum-pinned installers carry their checksum (feature 117).** Seven `scripts/ci-install-*.sh`
pin a `(version, sha256)` pair with a `*_SHA256_FOR` line: Trivy, rustup-init, cargo-audit, Docker
Compose, Maestro, PowerShell and cargo-llvm-cov. Their managers move the version alone. One
`packageRules` entry (matching `custom.regex` and every installer-pin depName) gives them a
`postUpgradeTasks` step: `node scripts/refresh-pinned-sha256.mjs --write`, run once per branch
(`executionMode: branch`), committing only `scripts/ci-install-*.sh`. The workflow's
`RENOVATE_ALLOWED_COMMANDS` allows exactly two command lines: that one, and feature 121's
`node scripts/digest-recorder.mjs restamp --write`. The script writes a hash only when the
download equals the publisher's stated checksum. When it cannot, it writes nothing and exits 1;
Renovate posts an artifact error on the PR, and the stale `*_SHA256_FOR` keeps the guard red, so an
incomplete update is visible, never merged. `--check` in guardrails also fails on any `scripts/`
installer that pins a sha256 without a `PINS` entry. `renovate-workflow.guard.test.mjs` derives the
installer deps from `customManagers` and fails by name if one lacks the step.

**`--check` reads GitHub with the read-only PAT, and a rate limit is "not checked" (item #1342).** Two
pins (cargo-audit, cargo-llvm-cov) read the GitHub releases API. Anonymously, that is a 60/h budget
shared by every job on the runner's IP, and on 2026-12-24 a busy day exhausted it: both pins failed the
required `guardrails / renovate-config` check with a 403 on a diff that touched neither. The step now passes
`RENOVATE_GITHUB_COM_TOKEN` as `GITHUB_COM_TOKEN` (5000/h), and still runs anonymously without it. A 403 or
429 that carries GitHub's rate-limit signal (`x-ratelimit-remaining: 0` or a `retry-after`) prints
`rate-limited by GitHub … Not checked, which is not a checksum disagreement`, with the reset time. When
every failure is a rate limit, the exit code is 3 (could not run), not 1. **It still fails the check**: a
pin nobody could verify is never reported as verified. Re-run after the reset, at a new commit if the run
was a PR's.

**A checksum-pinned installer is proposed only from a source that lists RELEASED versions (item #1337).**
A version listed before its checksum is published fails the refresh above, and because these pins share
the `ci tooling` group, one such version holds back the whole group for the window. rustup tags a release
before publishing it (1.29.4 was tagged on 2026-12-15 with no `rustup-init.sha256`), so rustup reads
`custom.rustup-dist`: `https://static.rust-lang.org/rustup/release-stable.toml`, the file rustup's own
self-update reads, which names one version once it is released. crates.io can list a cargo-audit version
before the GitHub release that carries its binary, so cargo-audit reads `github-releases` of
`rustsec/rustsec` (tag `cargo-audit/vX.Y.Z`). The other five were already on `github-releases`; a release
whose assets are uploaded minutes after it is created is covered by the 3-day `minimumReleaseAge`.
`scripts/__tests__/checksum-pin-datasource.guard.test.mjs` fails any `PINS` entry whose manager uses
another datasource (`github-tags` and `crate` by name).

### python: the group fixes the DESTINATION, and the re-lock question is answered (item #366)

Python is the one entry in the table above whose halves were **never going to drift apart**. Renovate's
built-in pyenv manager emits depName `python` on the **docker** datasource — the same pair the
dockerfile manager emits — so `docker base images` already claimed the pin and the eight image refs
together. The defect was *where* they moved: raising the ceiling would have sent the interpreter for
four production services into a pull request titled after unrelated infrastructure images. That is
PR #362 (2026-09-05). So python's reason for needing a group is a **new one**, not the "a second
manager claims a half" reason every other row has: here a *routine group* claimed the whole thing.

> ⛔ **History: until feature 117 (2026-12) the `python toolchain` rule's POSITION in `packageRules` was
> load-bearing.** Feature 117 removed that rule: the python pin rides `docker images`, digests keep their own
> `digest pins` branch, and the guard pins that separation. The rule had to sit **after**
> `docker base images` and **before** `docker digest pins`. Measured 2026-09-07 across three local
> `RENOVATE_DRY_RUN=lookup` runs differing only in that rule: placed *after* `docker digest pins`, all
> eight digest refreshes migrate off `renovate/docker-digest-pins` (branch tally 37 → 29) onto
> `renovate/python-toolchain` (9 → 17), sharing a branch and the
> `${packageFile}:${depName}:${currentValue}` key with the eight minor updates — the #308/#350 silent
> drop, which left the python base image digest never refreshing at all. The rule's neighbours say
> "ordered last", meaning last among the *grouping* rules; both also precede `docker digest pins`.
> `renovate-workflow.guard.test.mjs` asserts the digest track still resolves to its own group (now `digest pins`),
> so a reorder reddens the gate rather than going quiet — nothing else would catch it.

**The `requires-python` floors are deliberately NOT in the group.** `>=3.13` is a range, not a pin, and
it already admits 3.14: it states what the code *supports*, and joining it to the group would turn that
into a deployment decision. It is excluded by the datasource difference alone, which is exactly why the
guard asserts the exclusion — a rule that excludes something by accident is one edit to
`matchDatasources` away from not excluding it.

**Does an interpreter minor need the four `uv.lock` files regenerated? No — and no check needs adding.**
A uv lock is universal across its `requires-python` range, and that range already admits the new minor,
so the existing lock resolves unchanged. (Renovate would produce no lockfile update for such a move in
any case: it re-locks only manifests it has itself edited, and this move edits none.) **The check that
fails if the interpreter and the locks ever disagree already runs**: `uv sync --frozen --no-dev` inside
all four image builds — `--frozen` means *do not update the lockfile; error if it is out of date* — via
`scripts/agent-stack.mjs` (which names all four Dockerfiles) under `pnpm nx up-agents-prod` in `app-ci`.
Verified 2026-09-07 on the 3.13 → 3.14 move: all four images built, `Installed 44/44/47/169 packages`.

> ⚠️ **Do not check this with `docker build -q`.** It suppresses the output and leaves exit 0 as the
> only evidence, which cannot distinguish "uv resolved N packages" from "a cached layer replayed".
> Use `--progress=plain`, and `--no-cache` when the layers are warm.

Wheel availability on a new interpreter is a live concern, not a theoretical one:
`agents/movie-assistant/Dockerfile` installs `build-essential` precisely because `annoy` (via
nemoguardrails) ships no matching wheel and compiles from source. That build stage is what proves it.

> ⚠️ **Grouping is needed when a SECOND manager sees the other half — it is not a ritual for every
> custom manager.** The Trivy manager (§ item #303) covers two files with one depName and has no
> group, correctly: one dependency, one branch. nx (#141/#193), Playwright (#204) and pnpm (#225)
> each needed a group because the *built-in npm manager* claimed one half. Rust needs one because
> the built-in `rust-toolchain` manager claims one half; uv needs one because item #308's image
> refs will be claimed by the built-in **docker** manager under a *different depName and a
> different datasource*.

### Rust: the toolchain file is the single source, and rustup is told to defer to it

All three workflows install rustup with **`--default-toolchain none`**. The first `cargo` call
inside the repository then resolves the channel *and its components* from `rust-toolchain.toml` —
which is why `--component clippy` is no longer written in `app-ci.yml`. There is no `stable` literal
left in any workflow, and the guard test fails if one returns.

> ⛔ **A Rust bump needs the devcontainer image REBUILT before local `cargo` works again — and
> until it is, `cargo`/`rustc`/`nx test mc-service` FAIL in the dev container.** This is inherent to
> pinning an exact version, not to which version was chosen. Measured 2026-08-30, immediately after
> adding the file:
>
> ```
> $ rustup show active-toolchain
> info: syncing channel updates for 1.98.0-x86_64-unknown-linux-gnu
> error: could not download … https://static.rust-lang.org/dist/channel-rust-1.98.0.toml.sha256
>        dns error: No address associated with hostname
> ```
>
> Two facts combine. **rustup keys toolchains by NAME**: the image installs one called
> `stable-x86_64-unknown-linux-gnu`, and a file naming `1.98.0` asks for a *different* toolchain — so
> rustup tries to fetch it even when the bytes on disk are the same compiler. (Confirmed by setting
> the channel to `1.97.1`, the exact version the image has as `stable`: it still tried to download.)
> And **`static.rust-lang.org` is not on the dev container's egress allowlist**, so that fetch cannot
> succeed.
>
> The good news is that the fix is already automatic and needs no operator step: a Renovate `rust
> toolchain` PR moves `rust-toolchain.toml` **and** `.devcontainer/toolchain.Dockerfile` together —
> that is what the grouping rule is for — and `devcontainer-image.yml` is path-triggered on
> `.devcontainer/toolchain.Dockerfile`, so merging one rebuilds the image with a toolchain named
> `1.98.0`, which the file then resolves locally with no download at all. **The only manual step is
> pulling the rebuilt image.** CI is unaffected throughout: it installs rustup fresh with
> `--default-toolchain none` on a runner with open egress.

`rust-toolchain.toml` needs **no customManager**: renovate@44 ships a built-in `rust-toolchain`
manager (`managerFilePatterns` `/(^|/)rust-toolchain(\.toml)?$/`). Adding one would double-manage
the file — two depNames for one package, two branches, both editing the same line — the exact
reasoning `renovate.json` gives for *not* adding a regex manager over `pnpm-workspace.yaml`. The
devcontainer half does need one, because no built-in manager reads a Dockerfile `RUN` line; it emits
the **same** depName and datasource, which is what makes the two halves one dependency rather than
two that share a name.

### uv: the DECISION about its single source of truth (item #307 decides, #308 consumes)

**uv's single source of truth is ONE VERSION STRING, repeated at every site, held together by one
Renovate customManager plus the uv packageRule (the `uv pin` group until feature 117; now `ci tooling` for
non-majors and `uv major` for majors), and asserted equal across every site by
`renovate-workflow.guard.test.mjs`.**

It is deliberately **not** a file that every site reads. `astral-sh/setup-uv`'s `version:` input is
an Actions expression and cannot read a repository file, so a file would leave the five action sites
unpinned — the half-measure that produces exactly the drift being fixed. The nx / Playwright / pnpm
pins are the precedent for the shape: one string, many sites, one guard.

Two mechanical consequences worth knowing before editing a uv site:

- the install-script URL carries the version in its **path** — `https://astral.sh/uv/<version>/install.sh`
  — which also stops fetching the moving script (`astral.sh/uv/install.sh` was byte-for-byte the
  #303 Trivy shape). Verified: the versioned URL redirects to that release's own `uv-installer.sh`
  asset, which exists per release;
- each `setup-uv` input carries a **`# uv-version` marker**. Without it the manager's matchString
  would be a bare `version:` key and would claim any other `version:` input added to those workflows
  later.

**Item #308 consumed this decision** (done): the **four** `ghcr.io/astral-sh/uv:latest@sha256:…`
refs — the item said eight; there are four, one per Dockerfile, and it is the *python* refs that
number eight — re-tagged to `ghcr.io/astral-sh/uv:0.12.7@sha256:…`. The `uv pin` rule already named
that docker packageName, so it was a re-tag rather than a re-think.

> ✅ **The re-tag was byte-identical.** `ghcr.io/astral-sh/uv:0.12.7` resolves to
> `sha256:95f2aa1f…` — the *same digest* the `:latest` refs already carried. Nothing about the built
> image changed; only whether Renovate can classify its updates. It also independently corroborates
> 0.12.7 as the current `latest`, which is why #307 chose it.

## 9. The config validator — what it catches that the guard test cannot (item #309)

Everything in §5 and every assertion in `renovate-workflow.guard.test.mjs` is **enumerative**: it
names a hazard that has already fired. The **unknown-key** class fires nothing. A major renaming a
key (v41: `fileMatch` → `managerFilePatterns`), or a typo in a new rule, does not error — the
config **silently manages nothing**, which is §5's mechanism in a new place.

`renovate-config-validator` catches exactly that class, and since item #309 it runs in **two**
places, both on the EXACT release the real run uses — every `renovate@` call reads
`.forgejo/renovate-version` (item #1126), and the guard test fails on any other `renovate@` literal:

| where | catches | when |
| --- | --- | --- |
| `guardrails / renovate-config` — required by the `guardrails*` glob, **unconditional** | an EDIT to `renovate.json` | before it merges |
| `guardrails / renovate-config`, on a Renovate **version bump** PR | a key the NEW release deprecates or renames, or a release npm cannot install (the #631 shape) | before the bump merges |
| a step in `renovate.yml`, before `Run Renovate` | anything the exact release about to run would reject — the backstop | at most a week later |

### What the run did, read from its own log (items #1125, #1124, #1123)

Renovate exits 0 having done nothing useful in every shape §5 lists, so the exit code is not the
verdict. `renovate.yml` writes Renovate's JSON log at debug level (`RENOVATE_LOG_FILE` — a
**lowercase** path, because Renovate lower-cases every `LOG_*` env value it reads) and
`scripts/renovate-verdict.mjs` judges it:

| step | fails on |
| --- | --- |
| `preflight`, before the run | `RENOVATE_TOKEN` empty, `401`, or a `403` on the user / repository / pulls / issues reads — naming the missing scope. Write scopes cannot be probed without writing. Since feature 118 also a token that is **not the dependency bot account's**: `GET /user`'s login must equal the policy's `accounts.dependencyBot`, or the step prints `✗ RENOVATE_TOKEN belongs to <login>, not the dependency bot account mcm-renovate` and Renovate does not run. On success it prints `✓ RENOVATE_TOKEN is mcm-renovate, the dependency bot account` |
| `verdict --log`, after the run | no `Repository finished`, a result other than `done`, any ERROR/FATAL entry; on a **live run inside the lockFileMaintenance window**, a lock-file branch that is `not-scheduled`, starved (`pr-limit-reached`, `branch-limit-reached`, `commit-*-limit-reached`) — unless `renovate.json` demotes it below routine work (below) — rejected (`already-existed` — a closed PR), `error`, or **absent**; on a **scheduled** run, a health digest on item #311 older than 8 days |

**A demoted lock refresh that starves is deferred, not dead.** The OpenWiki generator's lock refresh
sits at `prPriority: -1` (§1) *so that* it loses the window's slots, so `branch-limit-reached` there is
the design working. Run #8584 (2026-12-04, the first full window since the verdict landed) went red on
exactly that while it had created all six PRs it was budgeted for. The verdict now reads the demoted
package files from `renovate.json` (a `lockFileMaintenance` rule with `prPriority` < 0, by
`matchFileNames`, matched against each upgrade's `packageFile` in `branches info extended`) and reports
such a branch as `deferred`. Only starvation is exempt: a demoted branch that errored, was rejected or
was not scheduled still fails, and the demoted branch alone does not count as a live channel.

**An `external-host-error` names its host (2026-12-25).** Renovate logs the failed lookup as a WARN `Host error`
just before `External host error causing abort`. The verdict now quotes it in the failure: host, `hostType`,
package, status and URL, then the recovery step (a `catchUp` dispatch, §3). Until then the verdict said only
`external-host-error`, and the cause was 80 lines into the step log. An aborted run never reaches branch work, so the
missing `branches info extended` entry is reported as a consequence (`aborted before branch work`), not as a second
failure. A catch-up run (`CATCH_UP_RUN=true` from the `mode` job) is judged as the window run it replaces, wherever it
starts.

`no-work` on the lock-file branch is "nothing to refresh" — a pass, reported as such. Outside the
window a `not-scheduled` lock-file branch is expected and only reported, and a dry run never fails
on the channel. The lock-file states come from the `branches info extended` entry (every branch's
`result`); `Repository finished` carries `result`/`status` only on a non-lookup run, so a
`RENOVATE_DRY_RUN=lookup` log cannot be judged — the workflow's dry run is `full`.

The weekly window run's **absence** is the one thing the run cannot report. `renovate-health.mjs`
(Friday 11:00 UTC) exits 1 when no scheduled `renovate.yml` run on `main` started inside the window
in the last 8 days. This replaced `lockfile-refresh-check.yml` / `check-lockfile-refresh.mjs`, which
inferred the channel's health from PR timestamps, could not tell "nothing to refresh" from "dead",
never failed, and had switched itself off when item #218 closed on 2026-11-04 — leaving the channel
unwatched until item #1124.

> ⚠️ **Both flags are load-bearing. Measured 2026-08-30 against this repository's own
> `renovate.json` on renovate@44.52.0:**
>
> | invocation | result |
> | --- | --- |
> | `renovate-config-validator renovate.json` | *"Validating as **global** config"*; `fileMatch` rename → WARN, **exit 0** — the mutation PASSES |
> | `… --strict --no-global renovate.json` | *"as **repo** config"*; same mutation → **exit 1** |
>
> Without `--no-global` the file is checked as a *global self-hosted* config, not as the repo config
> Renovate will read. Without `--strict` a needed migration is a warning, not a failure — green on
> precisely the class the check exists to catch.

**It is deliberately NOT path-gated**, and that reverses item #309's own recommendation. The
proposal assumed the ~240 MB npx pull was too heavy for every PR; measured, a **cold** run took
**27 s** wall-clock, in a workflow whose `naming` job already runs `pnpm install --frozen-lockfile`.
A path filter would have bought seconds and cost the property that matters — that a green board
means the validator *ran*. The guard test asserts the job carries no `if:` and no `needs:`.

The validator does **not** replace the guard test. They catch different things: the validator
catches a key Renovate does not know; the guard test catches a key it knows but **ignores where it
is written** (the `prPriority`-inside-`lockFileMaintenance` case, §5 and `renovate.json`'s own
comment).

## 10. The version-pin guard (item #1128)

§8's principle has to hold for the pins nobody remembers, not only the ones in the table. Renovate
proposes nothing for a pin no manager sees, and nothing reports that silence: before this guard,
every such pin (Renovate's own version #1126, Trivy #303, uv/rust/semgrep/pip-audit/cargo-audit
#307 #1114 #1119 #1120) was found by someone reading the right file. Two of them, docker compose
and PowerShell, even carried `# renovate:` annotations that **no manager read**.

`node scripts/check-version-pins.mjs` runs as a step in guardrails' `renovate-config` job (required,
unconditional, offline, Node built-ins only). It fails a PR that adds a pin nothing manages, and it
prints every pin with the manager or reason that accounts for it, on green runs too.

**What it scans** (`SCANNED_SURFACES`, tracked files only): `.forgejo/workflows/*.yml`;
`scripts/**/*.{sh,mjs,ps1}` except `scripts/__tests__/`; every Dockerfile; `.devcontainer/**`.
Never: `*.md`, `specs/`, `docs/`, `__tests__/`, `fixtures/`, `*-lock.json`. Manifest files such as
`package.json`, `Cargo.toml`, `pyproject.toml`, `FROM` lines and `uses:` refs are not scanned,
because Renovate's built-in managers read them by construction.

**What a pin is** (three shapes):

| shape | where | recognises |
| --- | --- | --- |
| `assignment` | every scanned file | `NAME=v`, `NAME: v`, Dockerfile `ENV NAME v`, `const NAME = 'v'`, PowerShell `$NAME = 'v'`. NAME is UPPER_SNAKE with `VERSION` or `PIN` as a whole `_` token (so not `SPINNER_*`). `v` is dotted (`1.2`, `v0.76.2`), or digits only outside JS (`ANDROID_CLT_VERSION=11076708`); a digits-only JS constant is a format version such as `PARSER_VERSION = 2` |
| `action-input` | workflows | a `version:` or `*-version:` key in a step's `with:`, block or flow form (`with: { node-version: … }`), named `<action>:<input>` |
| `command-spec` | shell only: workflow `run:` blocks, `*.sh`, Dockerfile `RUN` and its continuations | `tool@1.2.3`, `tool==1.2.3`. JS is excluded: a string there is not a command |

Comment lines are never pins. A version inside a URL path (`astral.sh/uv/0.13.9/install.sh`) is out
of sight: that is the known limit, and the Dependency Dashboard (item #29) lists what Renovate
actually extracts.

**How "managed" is decided.** A pin is managed when a `renovate.json` customManager's `matchStrings`
**captures `currentValue` on that pin's line**. A file pattern that names the file is not enough:
that is the nx #194 shape, where the manager matched the file and captured nothing. A version input of
`actions/setup-node`, `actions/setup-python`, `actions/setup-go` or `astral-sh/setup-uv` is also
managed: Renovate 44's github-actions manager reads them (`BUILTIN_ACTION_INPUTS`, copied from
`dist/modules/manager/github-actions/known-actions/github-releases.js`; re-read it when
`.forgejo/renovate-version` crosses a major). The evaluator supports the regex features
`renovate.json` uses and **exits 3** on anything else, such as `matchStringsStrategy: combination`,
rather than guessing.

**Resolving a red run.** The line reads `UNMANAGED <file>:<line> <NAME> = <value>`. There are two
remedies, in order of preference:

1. **Manage it.** For a Dockerfile `ARG`/`ENV`, put
   `# renovate: datasource=<d> depName=<n>[ extractVersion=<e>]` on the line above. The
   annotation-driven customManager reads it, so no new manager is needed. Anywhere else, add a
   customManager whose `matchStrings` captures the value. Then confirm the check lists it `managed`.
2. **Excuse it**, in `.forgejo/version-pin-exclusions.json`: `{ "file", "name", "reason" }`. `file`
   and `name` are exact, with no `*` or `?`. The reason must be at least 20 characters and say **why
   a manager is wrong for this pin**. Legitimate reasons: something else owns the version (an SDK, a
   wrapper, a recorded oracle), or upgrading it is a reviewed procedure a bot bump would bypass.
   "Not worth a manager" is not a reason.

**Exclusions cannot rot.** An exclusion that matches no pin is `STALE`, and one whose pins are all
managed is `REDUNDANT`. A missing field, a wildcard, a short reason or a duplicate is `INVALID`. Each
fails the check, naming the entry.

**Exit codes**: 0 all accounted for; 1 a finding; 2 bad arguments; 3 the check could not run (an
unreadable `renovate.json` or exclusions file, an unsupported manager feature, or `git ls-files`
failing). An instrument failure is never reported as a finding. `--json` prints the classification.

## 11. Automatic merging (feature 117)

A repository-owned controller merges the routine groups and security fixes that the written policy
names, once every required check is green on the PR's head. It is not Renovate's `automerge`: every
group still carries `automerge: false`, and Renovate never merges anything.

| piece | where |
| --- | --- |
| the controller | `scripts/dependency-automerge.mjs pass`, run by `.forgejo/workflows/dependency-automerge.yml` every 30 minutes (`*/30 * * * *`) and on dispatch, from `main` only, one pass at a time |
| the policy | `.forgejo/dependency-automerge-policy.json` (version 2), validated against `scripts/schemas/dependency-automerge-policy.schema.json` on every pass and by `dependency-automerge-policy.guard.test.mjs`. It also names the three `accounts` and the Dependency Dashboard (`dashboardItem`: 29), which no script hard-codes |
| the ledger | item **#1253**: every act is one comment with a `<!-- dep-automerge: … -->` trailer |
| the identity | the `mcm-automerge` bot (`accounts.automerge`; Write, not on the push whitelist) through the Actions secret `DEP_AUTOMERGE_TOKEN`. The three accounts: "Accounts, the non-bot-work label and rotating the bot's credential" below |
| the batch helpers | `scripts/dependency-batch.mjs` (`merge-when-green`, `wait-for-deploy`, `select-waiting`), which the controller and a person share |

**Eligibility.** A PR is merged only when all of these hold:

- it is not a draft, it is authored by `accounts.dependencyBot` (`mcm-renovate`) **and** its body carries
  Renovate's footer. The author is the identity check: a PR by anyone else, the owner included, is never
  eligible, however exactly its footer, branch and table copy Renovate's;
- its branch matches one of the policy's `eligible` entries (security fixes, `ci tooling`, `docker images`,
  `digest pins`, `patch and minor`, lock file maintenance) and every update row is a class that entry allows;
  a major is never eligible, nor is a cargo `0.x` minor;
- every changed file is under `allowedPaths` and none is under `neverAutomerge`: the controller never merges
  a change to itself, the policy, the workflow, the scripts it imports, `scripts/lib/**` or `security/**`;
- no update row carries a **version change** of a `neverPackages` package, whatever the branch, a security fix
  included. A same-tag digest refresh (both sides of the row are digests) is not held: it carries no migration,
  `renovate.json` keeps it in `digest pins` on purpose, and before item #1294 one Keycloak rebuild made that
  whole group manual. It holds the images whose minor migrates a prod database: both Langfuse images (ADR-0002), `quay.io/keycloak/keycloak`
  (Liquibase, on startup) and `unleashorg/unleash-server` (schema migrations, on startup). **Adding a stateful
  image?** Put it in `neverPackages` AND give its patch/minor a reviewed `groupName` of its own with
  `prPriority: 0` after the `langfuse` rule, or it rides `docker images` and blocks that group's merges.
  Copy the `keycloak` tests in both guard files;
- the forge says it is mergeable, and the ledger has no `merged` record for it already.

**Order and pacing.** One merge per pass, in the policy's `order`, with the lockfile refresh last (it waits
while any other eligible PR is green or pending, spec 117 FR-014). A pass does nothing while `main`'s CI is in
flight, and it records the deploy that follows each merge before the next merge. Merging goes through
`merge-when-green`, so it is refused unless the gate is mergeable on the exact head it judged.

**Stopped.** When a deploy after an automatic merge fails, the controller records the `deploy` outcome, adds
`automerge/stopped` to #1253 and merges nothing more. Read the `deploy` record, fix forward on `main`; the
next passed deploy on `main` for a different head clears the label by itself. Removing the label by hand
resumes merging without that evidence: don't.

**Recovery (spec 117 Story 6).** A pass also acts on failures, at most one dispatch per pass:

- a failure whose every digest matches a measured not-caused-by-the-change signature
  (`scripts/lib/failure-cause.mjs`) is retried once per update set: `rebase-branch=` is ticked;
- a conflicting eligible PR is rebased the same way, at most 3 times per update set, then left to a person;
- a red eligible PR no retry covers (item #1300) gets one `failed` ledger record per head naming the failing
  contexts, and the weekly digest lists it; if `main` has moved past its merge base it is also rebased, once per
  (PR, main sha), within the same cap. A refused merge attempt leaves one `skipped` (`merge-refused`) record per
  head with the reason;
- a red lock-file-maintenance PR (item #1304) also gets, with that first `failed` record per head, a comment on the
  PR listing the packages each lockfile moved between its merge base and its head, most likely culprit first:
  direct dependencies, then majors (a 0.x minor counts as one), minors, patches, added, removed, at most 25 rows per
  lockfile (`scripts/lib/lockfile-diff.mjs`). Start triage there: on #1288 the two culprits ranked 6th and 8th;
- none of these ticks ever reaches a PR labelled `automerge/non-bot-work` (below);
- a required context failing on more than half of 2 or more open Renovate PRs is recorded as a
  `shared-failure`, with `main`'s commit and the advisory check's state at that moment. When it is fixed on `main`,
  the affected PRs (in the policy or not) and the waiting Rate-Limited and Awaiting Schedule boxes are ticked, and
  Renovate is dispatched once (`dryRun: false`). **Fixed** means the context is green on `main`; if the advisory
  check was failing when the record was opened, `main`'s old green is not evidence (it predates the advisories), so
  it takes a passing advisory check or a green on a newer `main` commit (item #1383). A branch is re-requested once
  per `main` commit, at most 3 times per cause and update set, then left to a person.

**Pause, resume, off.**

| want | do |
| --- | --- |
| pause | add `automerge/paused` to #1253: the next pass records one `skipped` and does nothing until it is removed |
| resume | remove `automerge/paused` |
| off (kill switch) | close #1253: the controller treats a closed or missing ledger as off |
| narrow it | edit the policy in a PR: a person merges it, because the policy is in `neverAutomerge` |
| keep a person's fix on a bot PR | nothing to do: the controller labels it `automerge/non-bot-work` at the next pass and never rebuilds it (below) |

**Dry run.** `MCM_FORGE_TOKEN=… node scripts/dependency-automerge.mjs pass --dry-run` reads everything, lists
each open Renovate PR's verdict and writes nothing. A dry run needs no issue or write token. In CI, dispatch
`dependency-automerge.yml` with `dry_run` ticked.

**The required checks come from branch protection, or nothing merges (item #1283).** Forgejo serves
`/branch_protections` to repository **admins only**: `mcm-automerge` is a Write collaborator, so its token gets 403
there. The workflow passes the owner's `CI_DIGEST_TOKEN` for that one read; every other call uses
`DEP_AUTOMERGE_TOKEN`. Do not make `mcm-automerge` an admin instead. Each pass reads the protection up front and logs
`required checks: from branch protection for \`main\` (N: …)`. When the read fails, ci-status would fall back to its
built-in `REQUIRED_CONTEXT_GLOBS`, which has drifted twice (it lacked `app-ci / coverage*` until item #1283), so the
pass refuses it instead: it merges nothing, posts one `skipped` record with outcome `protection-unreadable` on #1253
(once per state change) and fails, every pass until the read works again. Fix the secret, not the controller.

**Prove a window before relying on it.** A dry run proves only the reads it makes, and one made with the owner's
token proves nothing about the merging account. Before a window you mean to rely on, dispatch the workflow with
`dry_run` while at least one bot PR is open, under the production secrets, and read the pass log: the
`required checks: from branch protection` line, and a verdict for each open PR.

### Accounts, the non-bot-work label and rotating the bot's credential (feature 118)

**Three accounts, one job each.** `accounts` in the policy is the one place each is named; rename one there, in
a PR, and no code changes.

| key | today | the only account whose … |
| --- | --- | --- |
| `accounts.dependencyBot` | `mcm-renovate` | PRs can merge automatically, and whose commits are bot work |
| `accounts.automerge` | `mcm-automerge` | ledger comments on #1253 are records |
| `accounts.ciDigest` | `jumbleknot` (the owner, a known limit: item #1260) | CI failure digests count toward a retry |

A pass refuses a policy whose `dependencyBot` is also `automerge` or `ciDigest` (exit 1, nothing done), and the
guard test refuses one whose `dependencyBot` is the repository owner. `automerge` and `ciDigest` may be one
account. A trailer or digest posted by any other login is **ignored**: logged in the pass
(`ledger #1253: N record(s); ignored M not posted by mcm-automerge`) and listed in the weekly digest (§12),
never counted, never deleted.

**The non-bot-work label.** A bot PR carrying any commit that `mcm-renovate` did not both author and commit (a
person's fix, a coding session signing as the owner, an unmapped email) gets `automerge/non-bot-work`, set and
cleared by the controller each pass. While it is there, the PR gets **no** `rebase-branch=` tick of any kind:
not for a conflict, a retry or a shared-failure re-request, because Renovate regenerates a ticked branch from
`main` and drops the commit. The PR still **merges when green**, under the same eligibility rules, the person's
files included. To clear it, either the person's commits leave the branch (the label goes at the next pass), or a
person ticks the PR's box on item #29 themselves, accepting that the rebuild **discards** their commits. Removing
the label by hand does nothing: the next pass puts it back.

**Rotating `RENOVATE_TOKEN`.**

1. Sign in as `mcm-renovate` and create a new token with exactly `read:user`, `read:organization`,
   `write:repository` and `write:issue`.
2. Replace the Actions secret `RENOVATE_TOKEN` with it.
3. Dispatch `renovate.yml` (dry run is enough) and read the preflight step: it must print
   `✓ RENOVATE_TOKEN is mcm-renovate, the dependency bot account`. Any other login fails the step.
4. Revoke the old token. Record the date in the Server-Setup-Runbook §6.5 token inventory.

Never store the owner's token as `RENOVATE_TOKEN`, even briefly: the preflight refuses it, so Renovate does not
run at all until the right token is back.

**A bot's commits must carry the email the forge holds for its account (item #1283).** The forge links a commit to
an account by its email; an address no account owns gives `author.login: null`, which the non-bot-work rule counts
as a person's commit. Renovate takes its git identity from `GET /user` unless `gitAuthor` is set, so leave
`gitAuthor` unset. Any script that ever commits as a bot sets `user.email` from `GET /user` called with that bot's
token, never a made-up `…@noreply.invalid`. Check on a bot PR: every `author.login` and `committer.login` in
`GET /pulls/{n}/commits` is the bot's login.

## 12. Weekly triage (about 15 minutes)

Do this each week when the health digest lands on item #311 (after the Friday window). The digest names the
problem; this section says what to do with it (spec 117 US8).

1. **Read the digest top down.** A **Shared failure** line comes first because it explains every other red:
   handle it before anything else. Then the **This week** block: waiting updates and their change since the
   last digest, the pre-window advisory check, routine PRs against the cap of 5, mobile model-decision freshness,
   and the week's automatic merges with their deploys. Then the two feature 118 lines, which are always there.
   **Ignored for who posted them this week** lists ledger records and CI failure digests posted by an account
   other than the one named for them (§11). `none` is normal; anything else is someone writing in the
   controller's voice: read each linked comment and find out who. **Bot pull requests carrying non-bot work**
   lists the bot PRs a person has a fix on: nothing rebuilds them, so a conflict there needs a person.
2. **A shared failure** (one required context failing on most open Renovate PRs). Trace it once:
   `node scripts/ci-status.mjs failure --pr <n>` on one of them. Then one of:
   - it is broken on `main` → fix it on `main`; the controller re-requests the affected PRs when `main` is green;
   - it is an accepted advisory → add it to `security/sast/allowlist.yaml` with its reason and expiry, in a PR;
   - one member of a group causes it → hold that member back (§1, "Hold one member back").
3. **Automerge controller passes failed**, or a **schedule gap** (item #1283). The controller posts no commit
   status and records a repeated state once, so this line is the only place a controller failing every pass shows
   up. ❌ means two or more failures in a row, or a failed newest pass; ⚠️ means each failed pass recovered on the
   next one, needs nothing, and does not make the week unhealthy (item #1321). Read the newest failed run's failure
   digest. The step is stopped after 5 minutes so that a hung script publishes one too. A pass killed at the 15-minute
   job limit has none: the hang was then in the checkout, the Node setup or the runner. A `skipped` record on #1253 with outcome
   `protection-unreadable` means it could not read branch protection: check the `CI_DIGEST_TOKEN` secret (§11). A
   gap of more than 3 hours between passes means no pass ran: the forge was down (a planned upgrade explains it;
   nothing to do) or its scheduler skipped runs (dispatch a pass by hand).
4. **Automatic merging is stopped** (`automerge/stopped` on #1253). Read the newest `deploy` record on #1253
   and the failing cd-deploy run, and fix forward on `main`. The controller clears the label on the next good
   deploy; do not remove it by hand (§11).
5. **Automatic merging is paused** (`automerge/paused`). Someone paused it on purpose: find out why on #1253,
   and remove the label once that reason is gone. A pause that outlives its reason is how updates pile up.
6. **The waiting count grows** week on week. Something is holding updates back: look at the dashboard's
   Rate-Limited and Awaiting Schedule sections (§2), the Repository Problems section (§5), and whether the
   routine PRs are merging. A count that grows with no red anywhere usually means PRs are not being merged.
7. **Routine PRs over 5** names the branches outside the five groups: a new group or a split branch. Fix the
   grouping in `renovate.json` (§1). Since item #1338 the count is every PR the bot account opened in the most
   recent window, merged or not and on any branch, except security fixes and majors (SC-005). A merged PR whose
   branch was deleted is read by `head.label`, because its `head.ref` is then `refs/pull/<n>/head`. A person's
   PR on a bot branch does not count.
   **Window: still draining** names the window's PRs that are still open. The counts are not final until they
   merge or close. An open lock-file refresh there was opened, so it is not starved: wait for it to merge.
8. **Pre-window advisory check not available**: the window run had no `advisory-check` result. Check the run
   (§3); it is never a pass.
9. **Mobile model-decision flows stale** (no result for over 14 days, or none in the last 8 `main` app-ci runs).
   They run on `main` pushes and on dispatch, never on a pull request, so stale means those runs stopped
   publishing `step:maestro-agent-results`: read the newest `main` app-e2e run, then dispatch app-ci with
   `mobile_suite=agents` to refresh them.

## Related

- `renovate.json` — grouping, version locks, cooldowns, and the reasoning for each
- `.forgejo/workflows/guardrails.yml` — the `renovate-config` job (§9), the required config validator,
  and the version-pin guard step (§10)
- `scripts/check-version-pins.mjs` / `.forgejo/version-pin-exclusions.json` — the version-pin guard
  and its reasoned exclusions (§10, item #1128)
- `rust-toolchain.toml` — the Rust pin (§8), read by renovate@44's built-in `rust-toolchain` manager
- `.forgejo/workflows/renovate.yml` — schedule, toolchains, dispatch inputs
- `scripts/__tests__/renovate-workflow.guard.test.mjs` — the assertions that keep the above true
- `scripts/renovate-health.mjs` / item **#311** — the weekly health digest: channel liveness, stale
  branches, budget consumption, `stability-days` states, and (item #485) the **required**-context
  state of every open Renovate PR, the weekly CVE sweep's verdict on `main`, and (item #1124) whether
  this week's window run happened, and (feature 117) a shared failure first, the waiting count and its change, the
  pre-window advisory check, routine PRs against the cap of 5, mobile model-decision freshness and the week's
  automatic merges, and (feature 121) the digest recorder's runs and each pinned image's digest ages (§5, "Matured
  digests"), ending in a `renovate-health: waiting=… routine=…` trailer the next digest compares with (§12).
  A finding is a comment; the job exits 1 only when it cannot produce
  the digest (item #1123) or the window run is absent. Close item #311 to stop it. **A bare run POSTS
  the digest** as a public comment, on any host (Windows included since PR #1029), so run it locally
  as `node scripts/renovate-health.mjs --dry-run`.
- `scripts/renovate-verdict.mjs` — the token preflight and the run's verdict (above); both read-only.
- `scripts/dependency-automerge.mjs` / `.forgejo/dependency-automerge-policy.json` / item **#1253** — the
  automerge controller, its policy and its ledger (§11).
- `scripts/dependency-batch.mjs` — `merge-when-green`, `wait-for-deploy` and `select-waiting`, shared by the
  controller and a person (§11).
- `scripts/dependency-advisory-check.mjs` — the pre-window advisory check and its `dependency-advisories` status (§8).
- [CI self-serve diagnostics](ci-diagnostics.md) — reading a failure without log access
- [The agent-driven backlog](backlog.md) — item #29 and the `status/bot-managed` rule

---
type: Architecture
title: CI/CD pipeline (Forgejo Actions)
description: The three behavior-named Forgejo Actions workflows (guardrails, app-ci, cd-deploy) that gate every PR and drive production deploys — the event-driven trigger-cd handoff, digest-by-git promotion, and why CI runs on every PR regardless of what it touches.
tags: [ci, cd, forgejo, komodo, deployment, gates]
timestamp: 2026-07-26T20:11:56+00:00
---

# CI/CD pipeline (Forgejo Actions)

CI/CD is config-as-code under `.forgejo/workflows/`, running on a self-hosted Forgejo Actions runner —
not `.github/workflows/`, which is a push-mirror that runs no Actions. Three behavior-named workflows
carry distinct responsibilities:

- **`guardrails.yml`** — cheap, keyless gates that run on every push/PR: resource-naming, inline-secret
  and whole-tree secret scanning, Komodo-sync topology scrubbing, port-collision checking, the OKF
  conformance gate over this wiki bundle itself, keyless agent quality gates (golden-pair replay,
  no model key), and the feature-flag gate (`scripts/check-feature-flags.mjs`, feature 122: flag records,
  generated registries, both-state tests, the spec/plan flag decision, and an overdue flag that warns for 7 days
  and then fails, but only warns on a Renovate PR or a push to `main`). The `naming` job checks out full
  history for it.
- **`app-ci.yml`** — Nx-affected lint/build/unit for changed projects, plus (path-gated) the heavy
  `app-e2e` job: provisioned auth+mcm stacks, containerized [Agent Gateway](./agent-gateway.md)
  and [MCP servers](./mcp-servers.md), full web Playwright E2E, a release APK build,
  and Maestro mobile agent flows. Then the required **`app-image-scan`** job (spec 084 US3) runs the
  deploy gate's own Trivy pipeline (`scripts/cd/scan-app-image.sh`) on the six images `app-e2e` built.
  So a fixable Critical fails the **PR**, rather than surfacing as a failed deploy after the merge.
  `trigger-cd` needs it too.
- **`cd-deploy.yml`** — build six images via their Nx targets → Trivy scan (blocks on Critical; the same script the PR ran) → push
  by tag+digest → **digest-by-git promotion** (write the immutable digest into tracked, host-free
  `.env.deploy` files, commit to `main`) → fire the signed Komodo ResourceSync webhook → post-deploy
  health probe → git-revert rollback on failure.

```mermaid
flowchart LR
  PR[Pull request] --> G[guardrails.yml]
  PR --> A[app-ci.yml: affected + app-e2e]
  G -->|required checks green| M[Merge to main]
  A --> S[app-image-scan: Trivy on app-e2e's 6 images]
  S -->|required checks green| M
  M --> T["app-ci trigger-cd job\n(needs: CI jobs)"]
  T -->|dispatch deploy=true| C[cd-deploy.yml]
  C --> B[Build 6 images + Trivy scan]
  B --> Pu[Push by tag+digest]
  Pu --> Pr[Digest-by-git promote to main]
  Pr --> W["Fire Komodo ResourceSync\nsigned webhook"]
  W --> H[Health probe]
  H -->|fail| R[Git-revert rollback + re-fire]
  H -->|pass| Done[Production reconciled]
```

## Gotchas

- **A version bump that misses a second pin is a silent no-op, not a partial fix.** Renovate raised
  `package.json`'s `nx` to a patched release and left `nx.json`'s `installation.version` behind, so
  the **Nx wrapper** — which is what `pnpm nx` and all of CI actually execute — kept running the
  vulnerable version. The PR looked like a security update and delivered nothing. Any tool with a
  bootstrap/wrapper pin held separately from its package pin has this shape; move every pin in one
  change. `scripts/check-toolchain-consistency.mjs` fails the `naming` job on the mismatch, and
  `renovate.json`'s `customManagers` entry now makes Renovate propose both files together so the
  half-bump is never offered.
- **Pin the version of every tool CI downloads at run time.** `npx --yes renovate` (always-latest)
  meant a Renovate major could land in CI unannounced — and Renovate v41 renamed `customManagers`'
  `fileMatch` to `managerFilePatterns`, a change that does not fail loudly: a config with the stale
  key silently manages *nothing*. That is the dangerous shape, because the repo keeps behaving as if
  the automation is running. Now pinned to a major (`renovate@44`), matching how the scanners are
  treated (`sast-scan.mjs` pins `SEMGREP_PIN`). Raising a major is deliberate: read the breaking
  changes, then re-run `npm_config_ignore_scripts=true npx --yes --package renovate@<new> -- renovate-config-validator`
  before merging. `--ignore-scripts` is there because on the dev container's glibc 2.36 `re2` has no usable prebuilt
  binary, so the install compiles it with one compiler per CPU (5.2 GB measured, item #1334). Without re2 the validator
  uses JavaScript regexes, so guardrails' `renovate-config` job, which keeps the real install, is the authority.
- **A major-only pin says nothing about the RUNTIME, and that gap has fired.** The pin above reasons
  entirely about *config semantics* — what a new major might change about how `renovate.json` is
  read. A minor or patch **inside** the pinned major can still raise `engines`, and 44.14.12 moved
  `engines.node` to `^24.11.0` while staying comfortably inside `renovate@44`. The job had no
  `setup-node` — the only workflow here without one — so it inherited the runner container's
  `v22.23.2`, logged `npm warn EBADENGINE` and then `ERROR: Unsupported node environment`, and exited
  1 on **every** run for four days before anyone read the nightly red. Pin the runtime explicitly
  next to the tool, and treat a major bump as **two** reviews: the config changes, and the new
  major's `engines` against that pin.
- **A comment asserting a schedule relationship is not a check, and this one was false for four
  weeks.** `renovate.yml`'s nightly cron carried "matches the renovate.json schedule window". It did
  not: `0 3 * * *` is 03:00 UTC, while the config permitted branch creation only during `* 3 * * 5`
  in `America/New_York` — 07:00–07:59 UTC on Friday. 03:00 UTC is 23:00 **Thursday** in New York, so
  the sets never intersected and the bot was never awake inside its own window. **It looked healthy
  the whole time**, because `vulnerabilityAlerts` inherits an empty schedule from its preset, so
  security PRs bypassed the window and kept landing while every routine update silently deferred —
  ten groups had accumulated under "Awaiting Schedule" by the time it was found. Two consequences
  worth carrying: cron here is **UTC-only and does not observe DST**, so a one-hour local window
  catches only half the year (widen it, as `infra-image-scan.yml` already does); and the durable fix
  is the arithmetic as a test — `scripts/__tests__/renovate-workflow.guard.test.mjs` converts both
  files to UTC and fails if they stop intersecting under either offset.
- **Renovate DOES manage `pnpm-workspace.yaml`, and half-bumps its security overrides by
  construction.** A widely-repeated claim in this repo's own backlog said it extracts *zero*
  dependencies from that file. Measured on run 1704 (2026-08-13): the built-in **npm** manager
  extracts **12**, including every keyed override floor, with pending updates for five of them. What
  it cannot do is the half that matters — it parses `fast-uri@<3.1.5` as an opaque **depName** and
  `>=3.1.5 <4` as the version, so it rewrites the value and leaves the vulnerable-range key stale,
  and Renovate has no mechanism for rewriting a depName. Adding a custom manager does **not** fix
  this: the file is already managed, so a second manager double-manages it. The guard is the answer
  instead — `scripts/check-override-consistency.mjs` fails a mismatched pair by name on the pull
  request, so a half-remediation cannot merge even though it still looks correct. Since feature 117
  (2026-12) it also fails an **uncapped** override (a bare `>=` floor) unless it is listed, with a reason,
  a review date and an owner, in `security/override-cap-exemptions.yaml`: the 2026-12-11 catch-up took a
  breaking major (hono 5) through exactly such a floor.
- **Dependency PRs can merge without a person, but only through the gate (feature 117).**
  `.forgejo/workflows/dependency-automerge.yml` runs `scripts/dependency-automerge.mjs` every 30 minutes
  from `main` as a bot that is not on the push whitelist. It merges at most one PR per pass that
  `.forgejo/dependency-automerge-policy.json` names (routine groups and security fixes, never a major, never
  a change to the controller or its policy), and only when the required set is mergeable on that exact head
  — the same verdict `ci-status.mjs` gives a person. It waits while `main`'s CI is in flight, records each
  merge's `trigger-cd` → `cd-deploy` outcome on ledger item #1253 before the next, and stops on a failed
  deploy. Branch protection is unchanged: the bot passes the same checks any merge does.
- **`app-ci` runs on every PR with no path filter, by design — but the heavy `app-e2e` job is still
  path-gated.** A dorny/paths-filter `changes` job scopes `app-e2e` to paths that affect app runtime
  behavior; a docs/config-only PR still gets an `app-ci` status (satisfying branch protection) but
  skips the ~23-minute E2E suite. This exists because branch protection required the `app-ci*` glob then (today it lists one
  `app-ci / <job>*` glob per required job, so a NEW `app-ci` job is advisory until the operator adds
  it; `node scripts/ci-status.mjs status` shows which), and a path-filtered trigger left non-app PRs with *no* status at all — an unmergeable PR requiring
  an admin override, hit repeatedly before the filter was removed from the PR trigger. **The `push:`
  (main) trigger lost its filter too, on 2026-08-31 (item #230)**, for the deploy-side version of the
  same problem: a config-only merge ran no `app-ci`, so it produced no `trigger-cd` and could not
  carry the deploy for an app commit it had just superseded.
- **A LOCKFILE PR is no longer in that skipped class, and the two filters used to disagree about it.**
  `pnpm-lock.yaml` sat in the `push:` paths filter — *"a lockfile bump changes transitive deps"* — and
  was absent from the `changes` job's `app` filter that gates `app-e2e` on a **pull request**. So the
  risk was acknowledged on merge and denied on review: `app-e2e` reported `skipped` on both PR #185
  and PR #187, and PR #185's only evidence that its two raised floors did not break the app was a
  *local* run someone remembered to do. That is the one tier that can catch a bad floor — these are
  JS-toolchain transitives, so breakage surfaces at **build** time and `nx test` passes straight over
  it. Both pnpm files are now in the `app` filter (feature 058, item #186) — and, since item #230
  retired the `push:` filter, in `DEPLOYABLE_PATHS` in `scripts/cd-dispatch-gate.mjs`, which is where
  the merge-side "does this need a deploy" question moved. The accepted cost is the
  web+integration half only: `mobile` deliberately does not select them, so a dependency PR does not
  pay for the ~35-minute emulator half. **`Cargo.lock` is excluded from the `app` filter, and the
  reason recorded here for that was FALSE until item #229** — it read "`mc-service-checks` compiles the
  crate on every PR, so a bad Cargo floor already reds a tier that runs". It compiled the crate; it did
  not compile the crate's TEST targets — `clippy` ran without `--all-targets` and `cargo test` with
  `--lib`. So on a Cargo-only pull request nothing in CI built `tests/integration/*.rs`, and `app-e2e`
  — the only job that does — is path-gated away by that very exclusion. Measured 2026-08-23 on PR #216:
  every required context green with `app-e2e` `skipped (path-gated → satisfied)`, on a change whose
  earlier revision had broken all three integration test binaries. That earlier revision was caught
  only because it also carried unrelated JS lockfile changes from a `main` merge, which put it back
  inside the `app` filter — **caught by coincidence, not by design**. Fixed 2026-08-31 (item #229) by
  adding `--all-targets` to the mc-service `lint` target: clippy then compiles lib, bins **and** tests
  without running anything and without a database, so it belongs in the fast job by construction. The
  sentence is now true — but only while the flag is there, so it is pinned by
  `scripts/__tests__/mc-service-lint-all-targets.guard.test.mjs` rather than by a comment. Two traps in
  that flag: it must sit **before** the bare `--` (everything after it goes to the lint driver, which
  does not accept it), and `--all-targets` without `-D warnings` would compile the test sources and
  then report their findings as warnings — a green job that has seen the breakage and said nothing.
  Expect a one-off cost when adding it anywhere else: test code that has never been linted has
  findings (five here — an `unnecessary_map_or`, three `unnecessary_unwrap`, one
  `bool_assert_comparison`), and `-D warnings` makes them failures.
- **Compiling is not running: a Cargo-only change now runs the mc-service integration tier (item
  #954).** `--all-targets` proves a dependency bump still *builds*; it cannot prove the dependency still
  *behaves*. PR #946 (a lock refresh) moved `axum-keycloak-auth` 0.8.3 → 0.8.4, which answers a non-JWT
  bearer with 401 instead of 400. Every required context was green with `app-e2e` skipped, deploy run
  6942 promoted the bump, and `main` first ran the tier at #949's merge (run 6947) and stayed red,
  failing #947 and #952 too, until #953. The fix keeps `Cargo.lock` out of `app` and adds a `cargo`
  filter (`Cargo.lock`, `**/Cargo.toml`, `rust-toolchain.toml`) that selects a separate
  **`mc-service-checks-integration`** job. It brings up only Keycloak (ci-realm) and mc-service's
  replica-set Mongo, then runs the step `app-e2e` runs, byte for byte (in ~5 minutes rather than ~23).
  It runs only when `app` did not match, because `app-e2e` already runs the tier, and two jobs would
  share container names on the one host. Its name falls under the protected `app-ci /
  mc-service-checks*` glob, so it blocks a merge with no branch-protection change, and `trigger-cd`
  needs it, so it blocks the deploy too. Pinned by the same guard test file. Adding a job that
  publishes a failure digest also raises the evidence retention floor (both `mcm-ci-failures` and,
  while it drains, the legacy `ci-failures`; feature 106) in
  `infrastructure-as-code/forgejo/registry-retention.yaml` (runs × bundle-publishing jobs), and the
  registry-retention test fails until it is raised.
- **A filter entry that is in `mobile` but not in `app` can never fire.** `mobile` gates only *steps
  inside* `app-e2e`, and `app-e2e` itself runs only when `app` matched — so a path in the subset but
  not the superset sets `mobile=true`, `app=false`, and the whole job skips. `mobile`'s own comment
  claimed it was "a STRICT SUBSET of `app`" while `scripts/ci-mobile-agent-flows.sh` and
  `scripts/maestro-run.sh` broke it, meaning a change to the Maestro runner ran **no mobile flow at
  all** while reading as covered. Found by writing the invariant as a test rather than trusting the
  comment asserting it; both are now in `app` too.
- **Scheduled lockfile maintenance needs its own window, and the obvious way to enable it is silently
  inert.** `lockFileMaintenance`'s option default already carries `schedule: ["before 4am on monday"]`,
  and that child value beats the inherited top-level `schedule` — verified against `renovate@44.29.3`'s
  own config resolver. Monday 04:00–08:00 UTC (EDT) / 05:00–09:00 (EST) intersects neither
  `0 3 * * *` nor `0 7 * * 5` under either offset, so enabling it without repeating the window yields
  a setting that is **on and can never fire**, reporting nothing — the same never-intersecting-schedules
  fault that deferred every routine update for four weeks. The repeated `schedule` key is therefore
  load-bearing, not redundant, and `renovate-workflow.guard.test.mjs` fails if it is removed.
- **Enabling a Renovate channel is not the same as it ever running — `lockFileMaintenance` was on,
  in-window, and starved for weeks.** The window fix above made it *able* to fire; it still never
  did, because two limits interact in a way neither is documented for. `sortBranches` hard-codes
  `["pin","digest","patch","minor","major","lockFileMaintenance"]`, so the lockfile refresh is
  processed **last** — behind even majors — and only `isVulnerabilityAlert` or a positive
  `prPriority` moves it. Meanwhile `handleConcurrentLimits()` checks the hourly PR limit **first,
  for every limit key**, so spending `prHourlyLimit` also makes `isLimitReached("Branches")` true and
  `processBranch` returns `branch-limit-reached` **before the branch is created**. With one in-window
  run a week and `prHourlyLimit: 2`, the two rolling groups (`cargo deps`, `js patch/minor`) took both
  slots every Friday and the refresh was cut off before it had a branch to leave behind — so the six
  nightly runs that followed had nothing to resume and returned `not-scheduled` themselves. Measured
  across 2026-08-14 and 2026-08-21: two in-window runs, zero lock-file branches. The only such PR that
  has ever existed (#199) came from a human ticking `unlimit-branch` on the Dependency Dashboard,
  which bypasses **both** gates. The config comment recorded the cost as *"a crowded-out refresh
  defers a week"*; it deferred for ever. Fixed with a `prPriority` packageRule plus a budget that
  reaches past the rolling groups (item #218). **Enabled, in-window and reporting nothing is a state
  worth testing for directly** — throughput has to exceed arrival or the tail is invisible rather than
  deferred, which no schedule check can see.
- **A dry run creates nothing BY DESIGN, and `renovate.yml`'s `dryRun` dispatch input defaults to
  `true`.** A dispatched run that succeeds and produces no PR therefore looks exactly like a gate
  blocking the work. That misreading is what put a wrong conclusion into item #184 — "the schedule
  beats a dashboard tick", inferred from a run that was simply told to create nothing. This forge
  exposes no log endpoint, renders step names' `${{ }}` raw, and `event_payload.inputs` echoes what
  was *sent* rather than what resolved, so none of those show the mode: read the `renovate/mode`
  commit status the run's 'Publish dispatch mode' step posts on the dispatched sha
  (`GET /repos/{owner}/{repo}/commits/{sha}/status`), and confirm empirically from branch heads
  moving and dashboard ticks being consumed.
- **A version lock scoped to ONE manifest is not a lock, and this repo has paid for it twice.**
  `renovate.json` locks React Native because Expo SDK upgrades must go through `expo install`, not a
  raw bump — but the rule was `matchFileNames`-scoped to `frontend/mcm-app/package.json`, and
  `react-native` also lives in `packages/design-system`. PR #217 duly bumped it there, 0.85.3 →
  0.87.0, and RN 0.87 narrowed the press-event type so `GestureResponderEvent` no longer satisfied
  Tamagui's `PressableProps['onPress']` — 15 typecheck errors in 14 files. The instructive part is
  that the config **already carried the fix for this exact mistake**, for `react`/`react-dom`, with a
  comment explaining that an app-only ignore had let the copies elsewhere drift. React Native was
  simply left out of that repair. A second gap sat beside it: the pattern list had `react-native` and
  `/^@react-native//` but nothing matching `react-native-*`, so reanimated, worklets, gesture-handler,
  screens and safe-area-context — all Expo-matrix-pinned — were never locked anywhere. The durable
  form of the check is to assert the **resolved value per manifest**, not that a rule mentioning the
  package exists; the broken config passed the latter.
- **For a `0.x` crate a MINOR bump is a semver-major, and Renovate files it as routine.** PR #216
  carried `base64 0.22 → 0.23` and `reqwest 0.12 → 0.13` in the ordinary `cargo deps` group.
  `reqwest 0.13` feature-gated `RequestBuilder::form`, so every mc-service integration **test target**
  stopped compiling — and `mc-service-checks` passed anyway, because it does not build them; only
  `app-e2e` caught it, as an opaque failing step. It also added a *second* `reqwest` beside the
  0.12.28 that `axum-keycloak-auth` pulls, which the crate's own dev-dependency comment forbids, and
  `base64 0.23` could not replace 0.22.1 because bson, mongodb, jsonwebtoken, hyper-util and axum all
  still require it. Neither bump had any safe content; both now route to a review group behind
  `dependencyDashboardApproval`, because a breaking upgrade cannot be made green by configuration —
  left in the routine group it just arrives red every week and crowds out the bumps batched with it.
- **`cd-deploy` is `workflow_dispatch`-only — it has no `push:` trigger and no polling gate.**
  Production deploys are event-driven: `app-ci`'s `trigger-cd` job `needs:` its own CI jobs and
  dispatches `cd-deploy(deploy=true)` once green on `main`. This replaced an earlier design where a
  separate `ci-gate` job polled commit statuses with an 80-minute wall clock and could time out while
  `app-e2e` sat queued on the single capacity-1 runner — ordering is now a dependency edge, not a poll.
  The dispatch sends `{"ref":"main"}`, so **`cd-deploy` builds the tip, not the sha whose CI passed** —
  which is why `trigger-cd` dispatches only when its own commit is still the *effective* tip of `main`
  (`scripts/cd-dispatch-gate.mjs`, item #230). "Effective" excludes `[skip ci]` commits: cd-deploy's own
  digest-promotion commit is pushed with one and becomes the tip while running no workflow at all.
- **A skipped required check settles to `success`; a cancelled run reports its contexts as `failure`
  even though nothing was actually broken.** Treating a cancelled/superseded run as a real failure (or
  the reverse) has caused real merge confusion; `node scripts/ci-status.mjs` is the self-serve tool
  that derives the correct interpretation — reach for it instead of reading raw check statuses.
- **That trap bit the deploy trigger itself, and cost a production deploy — in both halves at once.**
  Measured 2026-08-22: PR #217 (app dependency changes) merged and `app-ci` went green; PR #228 merged
  seconds later and **cancelled** #217's still-running guardrails, whose five contexts then read
  `failure`. `trigger-cd`'s inline `st !== "success"` read that as a break and refused to dispatch —
  in a job whose own `if:` block one line earlier already distinguished `success` from `skipped` for
  `app-e2e`. And #228 was config-only, so the `push:` paths filter kept `app-ci` off that merge
  entirely: no `app-ci` contexts, no `trigger-cd` job, no replacement trigger. #217's changes reached
  `main` and were never deployed, and **nothing said so**, because `trigger-cd` is advisory — a run
  that declined and a run that deployed were indistinguishable from outside. Closed by item #230: the
  decision moved into `scripts/cd-dispatch-gate.mjs` (reusing this bundle's own advice — `ci-status.mjs`'s
  classification — rather than re-deriving it), the tip decides so a superseded commit reports
  `skipped` and hands off instead of failing, `app-ci` runs on every push to `main` so the newer commit
  can actually carry the deploy, and every decision is published as a `cd-dispatch / trigger-cd` commit
  status. Pinned by `scripts/__tests__/cd-dispatch-gate.test.mjs` and
  `scripts/__tests__/app-ci-trigger-cd.guard.test.mjs`.
- **Agent and MCP images are rebuilt from the checkout on every CI run, never reused from cache** — a
  cached stale image previously let an `agents/**` or `mcp-servers/**` change go untested against its
  own code.
- **The digest is promoted by committing it to git, not by posting it to Komodo.** Komodo's webhook is
  a git-style redeploy that re-clones the branch and cannot consume a posted digest, and Komodo UI
  Stack env vars aren't reliably injected on webhook deploys — so CI writes the bare digest into
  tracked `.env.deploy` files and pushes to protected `main` using a whitelisted-user token
  (`secrets.CD_PUSH_TOKEN`); the default `GITHUB_TOKEN`-equivalent is not push-whitelisted and is
  declined by the pre-receive hook.
- **There is no rollback endpoint — rollback is git-revert the promotion commit, then re-fire the
  webhook.** A failed post-deploy health probe drives this automatically.
- **The integration test tier is what actually gates CI, not just unit tests** — see
  [Testing tiers](../invariants/testing-tiers.md) for why that gate was added and what it
  closed. CI's own gate scripts (naming, secrets, topology, port-collision, and this OKF conformance
  gate itself) have their own unit tests under `scripts/__tests__/`, run by the `naming` job — a gate
  script that regresses silently is the same failure class this pipeline exists to prevent elsewhere.

See [Infrastructure-as-code stacks](./infrastructure-stacks.md) for what `cd-deploy`
actually deploys to and the dependency order Komodo reconciles in, and
[CI self-serve diagnostics](../runbooks/ci-diagnostics.md) for the full operator loop
(driving a PR to green, merging, and verifying a deploy).

# Research: 078 — cheaper wiki maintenance

Every finding below was obtained by **executing** something on 2026-09-27, not by reading. Raw per-call
usage logs, run logs, diffs and Claims sidecars for every probe are kept with the session scratchpad; the
figures here are copied from them.

## The instrument (R0)

A Node `--import` preload wraps `globalThis.fetch`, tees every Anthropic `/v1/messages` and OpenAI-shaped
`/chat/completions` response, and appends one JSON line per model call: agent kind (planner / page worker,
from the tool list in the request), status, usage, duration, and output characters per content block
(including the Claims payload inside `submit_page`). It never records prompt or file content.

**Validated against the bill**: the two first Fireworks probes, priced from the tap's counts at the operator's
standard rates, total **$0.178**; the operator's Fireworks bill for them is **$0.178025**. The instrument is
trusted to the cent.

Probe harness: the pinned `openwiki@0.5.2`, the exact env of the `wiki-update` Nx target (explicit 16,384 output
cap, telemetry off), and the run message `renderRunMessage` produces for a one-page slice. Only the provider
changes between probes.

## R1 — Cost per page, by provider (measured)

| Page | Sonnet 5 | DeepSeek V4.1 Flash @ Fireworks, standard | priority |
|---|---|---|---|
| `gotchas/keycloak-service-account.md` (no prose change needed) | $0.39 | $0.090 | — |
| `runbooks/android-emulator.md` (69 changed source lines, first Claims) | $0.62, $0.69 | $0.088, $0.124 | see R3 |

Fireworks prices (operator, 2026-09-27): standard $0.22 / $0.007 / $0.66 per M uncached / cached / output;
priority $0.275 / $0.00875 / $0.825. DeepSeek is **77–86% cheaper per page** at standard.

The cost shape differs: DeepSeek makes 47–73 calls per page against Sonnet's 12–20, re-reading a growing
context each time, so ~95% of its input is cache reads — cheap only because Fireworks bills cached input at
$0.007/M. **If that price rises, re-measure before trusting R1**: at an undiscounted cached rate DeepSeek would
cost more than Sonnet.

## R2 — Quality and reliability (measured)

- 5 DeepSeek probes, 5 × exit 0, every assigned page and its `index.md` written, Claims submitted,
  `okf-lint` green. Zero tool-call failures across all calls.
- Four factual statements in a DeepSeek-written page spot-checked against source, all correct:
  `deleteUser` URL-encodes the id and treats 404 as success; `countUsersInClientRole` throws 502 rather than
  returning 0; the service account's realm roles are exactly `view-users`, `manage-clients`, `manage-users`.
- DeepSeek's rewrite picked up feature 076's account-deletion paths; the Sonnet run of the same page judged no
  change was needed and missed them.
- DeepSeek drops the page's `timestamp:` and adds `generated: {by, at}` — **not a DeepSeek behaviour**: OpenWiki
  itself removes `timestamp` on any page whose body changed. `check-openwiki-okf.mjs` already reads
  `generated.at` first (V12 drift keeps working).

## R3 — Speed, and what the priority tier buys (measured)

Timed runs of the same page, same harness:

| Run | Wall clock | Model calls | Avg call latency | Model time share |
|---|---|---|---|---|
| Sonnet 5 | **214 s** | 20 | 8–12 s | 99% |
| DeepSeek, standard | **637 s, 727 s** | 47, 65 | 9.6–13.9 s | 99% |
| DeepSeek, priority | **872 s** | 56 | 14.0–16.1 s | 99% |

Wall clock is ~99% model time; tool execution is negligible. DeepSeek's per-call latency is only ~15–20% above
Sonnet's — **the 3.4× wall-clock gap is call count**, which is model behaviour, not queueing. Priority admission
can shorten each call's wait; it cannot reduce the number of calls — and on the measured run it did not even do
that: priority calls averaged 14.0 s (planner) and 16.1 s (page worker) against 13.9 s and 9.6 s on standard,
at $0.129 against $0.125 for the same page priced at standard rates. One run per tier, on a Sunday, so admission
queueing was probably minimal; the result says priority buys nothing measurable here, not that it never could.

**Tier decision (FR-009): standard.** Priority is not adopted. Whether the `service_tier` field was actually
applied was not confirmed by billing; that verification becomes necessary only if priority is reconsidered. `service_tier: "priority"` is a request-body
field (operator-confirmed); `openwiki@0.5.2` exposes no way to send it, so R6 applies.

## R4 — A CI variable cannot override the Nx target's provider today (measured in source)

`nx@22.7.8` `run-commands` builds the child env as `{ ...process.env, ...envOptionFromExecutor }`
(`dist/src/executors/run-commands/running-tasks.js`, `processEnv`). The `wiki-update` target's `env` block sets
`OPENWIKI_PROVIDER=anthropic` and `OPENWIKI_MODEL_ID=claude-sonnet-5`, so **anything the workflow exports is
silently overwritten**. A provider switch must therefore be resolved inside the command (or by
`wiki-maintain.mjs` before spawning it), not by exporting `OPENWIKI_*` from the job.

## R5 — Where the money goes inside a run (measured)

On Sonnet, a one-page invocation spends **$0.33 on planning** (83% of a no-change page's run): OpenWiki's planner
prompt instructs it to "explore before submitting the plan … map manifests, major directories, entrypoints"
regardless of how narrowly the run message scopes the work. `wiki-maintain` invokes the generator once per slice
and builds slices per wiki area (`renderRunMessage`: "Work on exactly one area"), so a run touching N areas
plans N times. On DeepSeek the planner is ~45% of a run's calls and time — consolidation saves time there as
well as money.

`MAX_PAGES_PER_SLICE = 8` and per-area slicing were sized for 0.2.3, where one agent loop wrote every page and a
long run risked the zero-page failure. In 0.5.x each page is a fresh worker with its own context and a durable
queue (`openwiki/.run.json`), so a multi-page invocation no longer compounds per-page risk the same way.

## R6 — Sending `service_tier` without forking the generator (design, to verify in implementation)

Options considered:

| Option | Verdict |
|---|---|
| Ask OpenWiki upstream for a provider-options passthrough | Right long-term; does not unblock this feature. File it. |
| Patch `openwiki` in `node_modules` | Rejected — invisible, lost on every install, and the CI job installs globally. |
| A repo-owned `--import` preload loaded by the `wiki-update` target, doing exactly two things: add `service_tier` to Fireworks chat-completions bodies when configured, and record per-call usage (Story 4) | **Chosen.** It is the R0 instrument promoted into the repo. It must be provably inert when unconfigured and must never alter any other byte of a request — a guard test asserts both. |

## R7 — Grounded Claims are not the cost problem (measured; out of scope)

First-time Claims on a page cost ~$0.07 on Sonnet (about a quarter of the page worker, ~11% of the run);
later refreshes submit only stale/revised/new Claims. Claims cannot be disabled in 0.4.0–0.6.0. Tracked
separately as backlog #513 (adopt).

## R8 — What `openwiki@0.6.0` changes for this repository (read from the published package)

- **Prompts**: `dist/agent/repository-prompts.js` is byte-identical to 0.5.2 — planner (explore-before-plan) and
  page-worker instructions, and the Claims guidance, are unchanged. Output shape should therefore match 0.5.2;
  T0xx verifies on a real run rather than assuming it.
- **Dependencies**: none added, removed or bumped (`package.json` differs only in `version`). Node engine
  `>=22.22.0`; the container runs v24.20.0.
- **New**: `OPENWIKI_PAGE_CONCURRENCY` (default 1, max 8) runs repository page workers in parallel, staggering
  worker starts by 1 s and holding `/openwiki/quickstart.md` back to run last and alone. Planning is still a single
  serial pass. With concurrency > 1 the default provider retry count rises to 5.
- Also new, not used here: wiki workspace linking (`openwiki link`) and retrieval tools for the MCP integration.
- The Anthropic cap resolver still lives in `dist/agent/index.js`, where the guard reads it.

_(The budget decision record for FR-008/FR-016 is §R9; the `vars` probe answer is §R10, from T004.)_

## R10 — `${{ vars.* }}` resolves on this forge (T004)

Answered from the repository rather than a scratch workflow: `cd-deploy.yml` and `devcontainer-image.yml`
already depend on `${{ vars.REGISTRY }}` / `${{ vars.NS }}` and run green, so repository variables resolve.
An unset variable renders as `''`, which is why `wiki-provider.mjs` treats an empty value as unset (a test
pins it) instead of rejecting it as malformed.

## R11 — Design corrections found while implementing Merge A

- **`main()` drives `executeSlices` itself**, not through `runMaintenance`. A preflight added only to
  `runMaintenance` would never have run in CI; the gate is one shared `preflightGate`, and a structural test
  pins that the CLI path calls it before the proposal branch and before any slice.
- **Packing re-merged a deliberately split area.** The planner only emits two same-kind slices for one area
  when the area exceeds the slice cap; packing now never groups two slices of the same area. This also kept
  every pre-existing budget/resume/failure test valid without modification.
- **The slice stays the backlog unit** (plan D4 proposed a new `parts` shape plus a back-compat reader). Packing
  happens at execution instead, so the committed backlog's shape is unchanged and T019 holds by construction.
- **The usage tap's `tapError` must record the error NAME only**: V8's `JSON.parse` message quotes the text it
  failed on, i.e. response content (proven RED on the first draft).

## R12 — openwiki 0.6.0 rewrites a file the generator may not write (found by T015e)

The 0.6.0 regression run (T015e — Fireworks, concurrency 1, through the new launcher) was cut short at 48 calls
by a dev-container failure, but not before it had modified **`AGENTS.md`**. openwiki rewrites its managed
`<!-- OPENWIKI:START -->…<!-- OPENWIKI:END -->` block in `AGENTS.md` and `CLAUDE.md` on every run
(`dist/ingestion/code-mode.js`, `writeCodeModeAgentSnippets`), and 0.6.0 changed the `AGENTS.md` text (four
lines about its retrieval tools). `openwiki/policy.yaml` lets only `actor: agent` write `AGENTS.md` —
checked: `mayWrite(policy, 'AGENTS.md', 'generator')` → not allowed. So on 0.6.0 **every slice would have failed
verification**, been retried, and returned to the backlog, with the marker never advancing. None of the four
0.5.2 probes touched `AGENTS.md`, because the committed block already matched 0.5.2's text.

Fix: the committed block now carries 0.6.0's text (an agent-authored edit, which the policy allows), so the
generator's rewrite is byte-identical and is not a write. A new guard rebuilds both blocks from the installed
generator's own source and compares byte-for-byte — validated in both directions: it passes against 0.5.2 with
the old text and fails against 0.6.0 until the block is updated. The next version bump that changes the text
fails offline, not in every paid run. The `CLAUDE.md` block (`@AGENTS.md`) is unchanged in 0.6.0.

The adopted text tells assistants not to preload the wiki at task start and to prefer openwiki's retrieval
tools where installed (they are not, here), falling back to `openwiki/quickstart.md`. It sits alongside —
not in conflict with — this repository's own note outside the markers ("query `openwiki/` before a broad text
search"): both say consult the wiki when the task needs it.

## R13 — T015e on openwiki 0.6.0, end to end (2026-09-27)

Fireworks / DeepSeek V4.1 Flash, standard tier, concurrency 1, through `wiki-generate.mjs` and the repo's usage
tap, on the commit carrying the R12 fix. One page asked for; **two written** — the second
(`runbooks/wiki-maintenance.md`) forced into the plan by its stale Claims, because this branch edited its source
runbook (openwiki's `addRequiredClaimIssueJobs`; the spec's edge case). Every path written is allowed to the
generator by the policy; **`AGENTS.md` and `CLAUDE.md` untouched** (R12 confirmed on a real run); `okf-lint`
green.

| Wall clock | Pages | Calls | Failed calls | Uncached / cached / output tokens | Est. cost |
|---|---|---|---|---|---|
| **1,504 s** | 2 | 86 | 0 | 346k / 7.38M / 119k (80k reasoning) | **$0.21** |

About **12 minutes per page at concurrency 1**, planning included — the number Merge B's concurrency
measurement (T027) has to bring down before the CI budget can be set.

## R9 — Budget decision record (T027/T028; operator sign-off 2026-09-28)

**Measured** on openwiki 0.6.0, one packed invocation of 4 requested pages across 2 areas (`runbooks/local-dev`,
`runbooks/server-setup`, `gotchas/session-lifecycle-and-eviction`, `gotchas/playwright-testid-mapping`), plus
`runbooks/wiki-maintenance` forced in by its stale Claims in every run — so 5 pages written each time. Every run:
exit 0, 0 failed calls, `okf-lint` green, `AGENTS.md`/`CLAUDE.md` untouched, every write allowed by the policy.

| Provider | Concurrency | Wall clock | Planning | Cost | Per page |
|---|---|---|---|---|---|
| Fireworks / DeepSeek V4.1 Flash | 1 | 2,187 s | 205 s | $0.31 | $0.06 |
| Fireworks / DeepSeek V4.1 Flash | 2 | 2,337 s | 320 s | $0.45 | $0.09 |
| **Fireworks / DeepSeek V4.1 Flash** | **4** | **895 s, 1,391 s** | 116–344 s | **$0.36, $0.40** | **~$0.08** |
| Anthropic / Sonnet 5 | 4 | 450 s | 187 s | $2.39 | $0.48 |
| *CI on `main`, Sonnet 5, concurrency 1 (other pages)* | *1* | *1,397 s (budget stop)* | — | *$4.50* | *$0.90* |

- Concurrency 4 overlaps the page workers ~3.2× (1,759 s of model time in ~550 s) at **no extra cost** and **no rate
  limiting**. The concurrency-2 run was not a trend but a noisier run: 35% more output and slower calls.
- Same-page, same-concurrency: DeepSeek is **83–85% cheaper** than Sonnet 5, and **~91% cheaper per page than CI pays
  today** (SC-001's target is 70%). It is 2–3× slower; its time varies ±50% run to run with the amount of work it chooses.
- The CI step durations (forge `durations`, run 3770): the debounce `sleep 900` **runs inside the job** and counts
  against `timeout-minutes`; installs ~35 s; the execute step carries ~3.5 min around the generator.

**Decision** (operator: "~8 pages per run, timeout 60"):

| Constant | Value | Derivation |
|---|---|---|
| `MCM_WIKI_PROVIDER` (CI default) | `fireworks` | R1/R9; `vars.MCM_WIKI_PROVIDER=anthropic` switches back without a commit |
| `MCM_WIKI_PAGE_CONCURRENCY` (CI default) | `4` | fastest measured, no rate limiting, no cost penalty |
| `MAX_PAGES_PER_INVOCATION` | 8 | two waves of four workers — the 5-page runs were already two waves |
| `WORST_INVOCATION_SECONDS` | 30 min | measured ≤ 23 min for two waves, +30% |
| `TIME_BUDGET_SECONDS` | **4 min** | a START deadline: 60 − (15 debounce + 2 setup + 30 worst + 4 publishing) − 5 margin |
| `PAGE_BUDGET` | 8 | = one invocation |
| `timeout-minutes` | **60** | operator-approved runner hold; the guard recomputes the 55-min ceiling from the constants |

Effective ceiling: **≤16 pages / ~34 min of generation, ~55 min of runner time**. In practice a run is one 8-page
invocation (~$0.60), a retry happens only after a fast failure, and the rest carries to the next run. A first draft set
the start deadline at 5 min; the new guard's own arithmetic caught that it left 4 min of margin, not 5.

**Enforcement.** The wiki job now runs `wiki-maintain.guard.test.mjs` right after installing the pinned generator and
fails on any skip — the one place those pinned-version checks can run. Simulating the step caught that node's TAP
summary reads `# skipped N`, not `# skip N`: the first draft would have failed every run, correct generator or not.

## R14 — Scoring 45 real CI runs against SC-001…SC-005 (T034, 2026-10-07)

**Window.** Every `maintain` job that ran the generator on Fireworks, from the flip (run 4200, 2026-09-28) to run 4801
(2026-10-07): **45 runs, 24 completed, 21 failed.** Sources: the run records in
`git log -p origin/main -- openwiki/.maintenance-state.json` (42; three later commits that only carry a record forward
are excluded), the forge's `/actions/tasks` rows (which also show the 3 runs that left no record), and the 18 failure
bundles `<run id>--maintain`, which name each failure's cause. Most of the window was the item #525 drift sweep, a
deliberate pass over the hardest stale pages, so it is a harder workload than the Sonnet baseline's.

**Every failure, by type.** The type matters because the fix differs for each (item #682; #525's closing comment):

| Type | Runs (UI run number) | n | What the record shows |
|---|---|---|---|
| Deadline stop: too slow for the window | 4392, 4398, 4412, 4605, 4675, 4686, 4716 | 7 | outcome `failed`, 93–376 calls, stopped at 2,178–6,677 s, remainder carried |
| Killed by `timeout-minutes` (before #626) | 4290, 4385, 4386 | 3 | **no record, no bundle, no cost line**; task row lasted exactly 60 min |
| Worker exited without submitting | 4326, 4377, 4424, 4679, 4766, 4774, 4801 | 7 | page restored, slice stale; at default effort **and** at `low` |
| Provider 429 (rate limit) | 4798, 4800 | 2 | 7 calls, 3 failed, 19–29 s |
| openwiki state (not the model) | 4283 (Claims "not durable"), 4348 ("a different persisted plan") | 2 | 0 or 35 calls |

The killed runs were the deadline type before the job could stop itself. #613's correction shows they were slow,
not hung. So **10 of 21 failures are speed failures.** DeepSeek is 2–3× slower than Sonnet (R3, R9), so these are the
cost of the cheaper provider under a fixed window, not chance.

Two findings change what #525's closing comment implies:
- **Worker exits are not only a large-source problem.** Of the 7, three are on `runbooks/sast-scanning` or `projects/sast`.
  Both cite `docs/runbooks/sast-scanning.md`, which is **26 KB**. Meanwhile `runbooks/wiki-maintenance` (source 47 KB)
  landed. #682 frames the cause as the 110 KB and 78 KB sources; the size explanation does not cover these three.
- **The evidence that `low` cures deadline failures is one page, once.** `sast-scanning`'s two default-effort
  failures were one deadline stop (4686) and one **worker exit** (4679). After `low` landed it (run 4729), a later
  `low` run on the same page exited its worker (4801). Any auto-escalation design should start from this.

### Verdicts

| SC | Target | Measured | Verdict |
|---|---|---|---|
| **SC-001** | median cost/page ≥ 70% below $0.90 | median **$0.150** over the 24 completed runs (range $0.065–$0.587) = **−83%**. All-in, counting the $6.24 spent by failed runs: $14.35 / 54 pages landed = **$0.266, −70.4%**. The 3 killed runs' spend is unrecorded, so the true all-in figure is a little worse. **At the corrected rates (SC-005) these are a $0.214 median (−76%) and $0.375 all-in (−58%).** | **Met** on the criterion as written (median), including at billed prices. All-in is not. |
| **SC-002** | landed share ≥ Sonnet's | Fireworks: **24/45 runs completed (53%)**, 54 pages landed. Sonnet 5, 1–27 Sep: **61/62 (98%)**, 116 pages, 0 kills (the one failure, 2026-09-20, recorded itself). | **Not met.** The workloads differ: Sonnet never ran the sweep's pages in CI. That limits how far the comparison goes, but it does not reverse it. The 10 speed failures are a property of the provider. |
| **SC-003** | invocations < areas on a multi-area run | 1 invocation each covering 3 areas (run of 2026-09-29 02:31, 8 pages), 3 areas (03:47, 5 pages), **4 areas** (11:00, 8 pages), 2 areas (2026-10-04 15:00; 2026-10-06 02:44) | **Met** — five completed runs |
| **SC-004** | no platform-timeout kill | **3 kills** (4290, 4385, 4386; 29–30 Sep). **0** kills in the **25 runs since #626** (merged 2026-09-30 21:04) gave the job its own deadline. The longest run since then was 6,683 s, inside the 120-min dispatch window (#640). `ci-status durations --job maintain` reports `cens 0`, but it only sees runs that published a bundle, and a killed run publishes none. That is exactly how the kills would be missed. | **Not met** over the window; **held** since #626. Also, an over-budget *invocation* ends as `failed` with its remainder carried forward. Only the start deadline produces "stopped at budget". |
| **SC-005** | estimate within 5% of the bill | Estimate for 2026-10-01 00:00 → 2026-10-07 23:59 UTC: **$7.03 over 24 CI runs**. Bill (Fireworks console, UTC, read off the daily cost chart, ±$0.05 per day): **≈ $10.08**. That is the "Last 7 days" total of $14.93 less Sep 30's ≈ $4.9. At the 2026-09-27 table the estimate was 30% low. **Re-priced at the corrected rates: $9.997, −0.8%.** | **Met once the price table is corrected.** See "SC-005 reconciled" below. |

### SC-005 reconciled (T023, operator's console screenshots, 2026-10-07)

| Day (UTC) | Tokens: run records | Tokens: console (chart) | Estimate | Bill (chart) | Bill ÷ estimate |
|---|---|---|---|---|---|
| Oct 01 | 21.5M | ≈ 22M | $0.636 | ≈ $0.95 | 1.49 |
| Oct 02 | 21.7M | ≈ 22M | $0.657 | ≈ $0.95 | 1.45 |
| Oct 03 | — (no run) | none | — | none | — |
| Oct 04 | 89.3M | ≈ 90M | $2.579 | ≈ $3.65 | 1.42 |
| Oct 05 | 77.1M | ≈ 77M | $2.026 | ≈ $2.88 | 1.42 |
| Oct 06 | 20.4M | ≈ 20M | $0.645 | ≈ $0.93 | 1.44 |
| Oct 07 | 18.2M | ≈ 18M | $0.487 | ≈ $0.72 | 1.48 |

- **The token counts reconcile; the price does not.** Every day's tokens match within chart-reading precision.
  Oct 03, with no CI run, has no usage at all. **There was no local or other use in the window:** the CI run
  records account for all of it. That also rules out missed calls. The bill is **1.43× the estimate on every
  day**, which is a per-token price gap, not missing usage.
- **Which rate was wrong could not be told from these charts.** The cached share barely varies (94–97% of input), so
  every single-rate explanation fits about as well as a flat 1.43× markup. Each of these alone would close the
  gap: cached input at **$0.020/M** instead of $0.007; uncached input at $0.47/M instead of $0.22; or output at
  $1.40/M instead of $0.66. The price table (`scripts/wiki-provider-prices.json`, operator figures from
  2026-09-27) matched the bill to the cent on R0's two small probes, so either a rate changed after 2026-09-27, or
  long multi-call runs are billed differently from those probes. The console's per-token-type breakdown or the
  model's price card would settle it. The Fireworks website is not reachable from the dev container, whose egress
  allowlist admits only the API.
- **Settled by the operator from the Fireworks website (2026-10-07): standard is $0.30 uncached / $0.006 cached /
  $1.20 output per M.** The 2026-09-27 table had $0.22 / $0.007 / $0.66. Re-pricing the same recorded tokens gives
  **$9.997 against ≈ $10.08, −0.8%** for the window. Per day, the gap is 0.1–3.7%, within chart-reading precision.
  **SC-005 is met with the corrected table.** The table and its tests are corrected under T023. A guard now
  re-prices this window's tokens and fails if the result drifts more than 5% from the bill.
- **Consequences for SC-001**, re-priced run by run from the recorded tokens at the corrected rates:
  - median **$0.214 per page, −76%**: still **met**;
  - all-in **$0.375 per page, −58%** ($20.27 over 41 recorded runs, 54 pages): below the 70% bar.

  The operator's judgement: the savings are still significant.
- The console also shows **100% standard tier**, so the priority tier was never used (R3). Its serverless rate
  limits were **lowered during the window**: total input from ≈ 4.5M to 3.6M tokens/min, output from 70k to ≈ 36k
  tokens/min. Peak cached input on Oct 04–06 reached ≈ 1M/min. That is the backdrop to the two 429 failures
  on Oct 06.

**SC-002 decision (operator, 2026-10-07): keep Fireworks; do not flip back to Anthropic.** The reason is cost: Sonnet
is about 6× more per page. SC-002 is recorded as an accepted deviation, not as met. The speed failures are handled
with an automatic escalation to `reasoning_effort: low` after a deadline failure (US6). Worker exits stay with
item #682.

## R15 — Gaps in OpenWiki we work around, re-checked on every generator bump (T032, 2026-10-07)

**Not filed upstream (operator decision).** These gaps are kept here and re-checked whenever the generator pin
moves. The procedure is in `docs/runbooks/wiki-maintenance.md` §1a. Each was verified against 0.6.0's installed
source and the latest release, **0.7.1** (2026-10-06), where all three are unchanged. GitHub issues and PRs were
searched on 2026-10-07.

| # | Gap | Our workaround | On a bump, the workaround can go when… | Upstream |
|---|---|---|---|---|
| G1 | No way to add request-body fields, e.g. Fireworks `service_tier`. `createModel` builds `ChatOpenAI` with `modelKwargs` = `{reasoning_effort}` only. | `scripts/wiki-usage-tap.mjs` rewrites Fireworks bodies | a generic model-kwargs / request-options key exists. Grep `dist/agent/index.js` for `modelKwargs` sources and `config/constants.js` for a new env key. | none filed; provider-specific siblings #945, #834, #256/#265, #910/#928 |
| G2 | `OPENWIKI_REASONING_EFFORT` **throws** for `fireworks` (`dist/config/reasoning.js`). `REASONING_CAPABILITIES` is keyed by provider **and model**, with no Fireworks rows. | the same tap sets `reasoning_effort` (#670) | `fireworks` gains a provider-level opt-in. **An alternative exists today:** provider `openai-compatible` at `https://api.fireworks.ai/inference/v1` with `OPENWIKI_OPENAI_COMPATIBLE_REASONING_EFFORT_SUPPORTED=true` (#686/#788, in 0.5.2). It cannot send `service_tier`, changes transport behaviour, and is untested here. | #771 (same throw, OpenRouter) |
| G3 | No local token usage: `dist` never reads `usage_metadata`. LangSmith tracing carries it (#972 threads it per run, 0.7.0), but needs an external account and egress from CI. | the tap's `WIKI_USAGE_LOG` counts | a persisted per-run usage summary appears (e.g. in `.openwiki/.last-update.json`). Note that `.run.json` is deleted on success. | none filed; context #51, #934 |
| G4 | The managed `AGENTS.md`/`CLAUDE.md` block is rewritten on **every** run (twice when headless, and on `chat`). Removing the markers re-appends it. | commit each release's exact text; the guard rebuilds the block and compares byte for byte (R12) | #557 merges (`codeMode.agentFiles.policy: preserve`). 0.7.1's text is unchanged from 0.6.0. | **#556** (open issue), **#557** (open PR) |

**Re-checked against 0.9.0 (2026-11-14, Renovate PR #1011), from the installed `dist`:**
- G1: `modelKwargs` still carries only `reasoning_effort`.
- G2: `OPENWIKI_REASONING_EFFORT` still throws for a provider/model it has no capability row for.
- G3: nothing reads `usage_metadata`.
- G4: the managed `AGENTS.md` block changed by one sentence; the scheduled-GitHub-Actions line became "use the repository's documented maintenance process". `CLAUDE.md`'s block is unchanged. The new `AGENTS.md` text is committed in the same PR, and the guard passed 32/32 with 0 skipped.
- 0.9.0 still sends no `temperature`.
- Telemetry: `isTelemetryDisabled` moved to `dist/telemetry/gates.js` and still honours both variables. It is still the first check in `recordRun`, which is still the only caller of `capture()`.

**Re-checked against 0.11.0 (2026-12-26, from Renovate PR #1355; 0.10.0, 0.10.1 and 0.11.0 release notes read), from the installed `dist`:**
- G1: `modelKwargs` still carries only `reasoning_effort` (`dist/agent/index.js`).
- G2: `dist/config/reasoning.js` has no Fireworks row and still throws for a provider/model without one.
- G3: nothing reads `usage_metadata`. 0.10.1 #1249 estimates usage locally for streamed OpenAI-compatible calls, but persists no per-run summary, so the tap stays.
- G4: the managed blocks are unchanged in text. `createCodeModeAgentsSnippet` now takes the wiki directory (0.11.0 #994, configurable wiki directories) and interpolates it. With no `.openwiki.json` the generator uses its default, `openwiki` (`dist/repository-wiki/paths.js`), and writes no config file (`preparation.js`: `configAction: "none"` for the default). The guard now substitutes that default and fails if it is not `openwiki`; 32/32 passed with 0 skipped against the side install.
- Still no `temperature`.
- Telemetry: `isTelemetryDisabled` (`dist/telemetry/gates.js`) still honours both variables and is still the first check in `recordRun` (`dist/telemetry/senders.js`), still the only caller of `capture()`.
- Peer ranges unchanged from 0.9.0 (`mermaid ^11.16.0 || ^12.0.0`, `jsdom ^29.1.1 || ^30.0.0`). The jsdom 31.3.0 pin was already outside it under 0.9.0.
- OKF v0.3 (0.10.0 #1206): the root `index.md` will declare `okf_version: "0.3"`. `check-openwiki-okf.mjs` and the governance gate pass with it (tried on the bundle).
- To watch: 0.10.1 #1266 drafts early and then researches and revises, which "can increase model calls … and cost per page"; #1254 caps an attempt at 100 model calls (`OPENWIKI_MAX_PAGE_MODEL_CALLS`); #1268 requires line ranges on new and revised Claims.

### What 0.6.1 → 0.7.1 change for this pipeline (read from the release notes and the unpacked 0.7.1 `dist`)

| Change | Relevance here |
|---|---|
| #913 (0.7.1): a page worker that exits without submitting is **retried once** (`PAGE_WORKER_ATTEMPT_LIMIT = 2`, page and Claims restored between attempts) | Directly targets the 7 worker-exit failures (R14, item #682). Cost: a page that never submits now takes up to two workers' time and money, which raises deadline-stop risk on exactly those pages. |
| #865 (0.7.1): when the planning context names pages, the planner treats it as a **hard scoped mandate** and does not refresh `quickstart.md` by default | Our run message names every page, so plans should stay narrower (less time and cost). Code-forced Claims pages are unaffected: `addRequiredClaimIssueJobs` is unchanged. |
| #936 (0.6.1): claim evidence line references follow cited blocks that move | Fewer unresolved Claims, so fewer forced pages (the #613 class). |
| #979 (0.7.1): concurrent file operations on one page are serialised | Safety at our page concurrency of 4. |
| #888 (0.6.1): host shell restricted to an allowlist; reads go through the gated tools | Hardening. May change call counts per page, so measure it. |
| #840 (0.6.1): atomic `.last-update.json`; #989 (0.7.1): vulnerable dependencies updated | Hygiene. |
| #906 (0.6.1): "keep generation running when a planner submits a different plan" | Might cover run 4348's `already has a different persisted plan`. **Not confirmed:** the throw is still in `submitRepositoryPlan`. Verify on the bump. |
| #933 (0.6.1): code mode no longer creates `CLAUDE.md` | No effect; ours exists. |

**Measured on the probe (R16):**
- #865 did not stop Claims-forced pages: 3 were forced into a 1-page request.
- The guard passed 28/28 with 0 skipped against 0.7.1, including the byte-for-byte `AGENTS.md`/`CLAUDE.md` blocks.
- #913, #906 and #979 were not observable in one run.


## R16 — T037: the 0.7.1 probe (2026-10-08, operator-approved, paid)

One page was asked for (`runbooks/android-emulator.md`), through `wiki-generate.mjs`, on a side install of
**openwiki 0.7.1**: Fireworks / DeepSeek V4.1 Flash, standard tier, page concurrency 4. It ran in a scratch clone of
the branch head with the `wiki-update` target's environment.

| Wall clock | Pages written | Calls (plan / page) | Failed calls | Uncached / cached / output (reasoning) tokens | Cost at the corrected rates |
|---|---|---|---|---|---|
| **1,106 s** | **4** | 199 (34 / 165) | 0 | 1.58M / 12.93M / 380k (328k) | **$1.01**, ≈ $0.25 per page |

- **Pass on US5-AC4:**
  - exit 0, and the requested page and `runbooks/index.md` were written;
  - `AGENTS.md` and `CLAUDE.md` were untouched;
  - `okf-lint` was conformant (69 concepts), with V12 warnings only for `ci-diagnostics`, `devcontainer-sandbox` and
    `spec-driven-development`, all known.
- **openwiki still forces pages with Claims issues,** as R15 predicted: #865 changed the planner's prompt, not
  `addRequiredClaimIssueJobs`. Three extra pages were written: `runbooks/wiki-maintenance` (the branch edited its
  source), plus `runbooks/sast-scanning` and `process/wiki-maintenance`, both stale on `main`. That is why the probe cost $1.01
  against the $0.10–0.30 estimated for one page. The estimate should have counted forced pages; T015e had already
  shown one.
- **One observation for #913, not evidence of it.** `runbooks/sast-scanning`, whose worker exited without submitting
  at `low` in CI run 4801, landed here at the default effort, on 0.7.1, as one of four parallel pages. openwiki
  prints nothing per attempt, so whether the new worker retry fired cannot be told. T050 watches real runs.
- The probe's output was discarded unreviewed. CI regenerates those pages after merge.

## R17: T050, observing US6, 0.7.1 and the corrected price table on real runs (item #690, 2026-10-08 → 2026-10-12)

The window is the first real CI runs after the close-out merge (PR #688, 2026-10-08). Evidence comes from:
- the committed run records (`git log origin/main -- openwiki/.maintenance-state.json`);
- the `<run id>--maintain` failure bundles;
- the operator's Fireworks console screenshots of 2026-10-12.

The run-by-run detail is in item #690's comments.

**SC-008 observed.**
- Run 4972 (push, e9c4e8d2) was stopped at the job deadline after 2181 s on `runbooks/wiki-maintenance.md`. Its record (6b12206a) carries `{effort: "low", reason: "deadline", failuresAtLow: 0}`.
- The next run, 4973 (dispatch), recorded one invocation at `effort: "low"` covering exactly that page, first and alone. It landed (7 pages including 6 forced, ~$1.15), and the tag cleared (fa0f1cad).
- Run 5008 tagged all 4 pages of one packed invocation, which is FR-017's per-page tagging on a real run.
- `low` cuts the reasoning share less than hoped: 73% of output against 81% at default (the run-4801 caveat).

**SC-009 held.** Every record in the window was read.

| Record | Run | Failure | Effect on tags |
|---|---|---|---|
| 6b12206a | 4972 | deadline, default | **new** tag (1 page) |
| cd9efb09 | 5008 | deadline, default | **new** tags (4 pages) |
| 65cb58cb | 5103 | deadline, default | **new** tags (8 pages) |
| c39ec310 | 5138 | deadline, default | **new** tags (6 pages) |
| 69dcce3f | 5188 | deadline, default | **new** tag (1 page) |
| 60d03774, 5ba7f4ac, 51acb01c | 4846, 4960, 4998 | worker exit, untagged pages | none |
| 080f851d | 5010 | worker exit at `low` on tagged pages | none new; `failuresAtLow` 0 → 1 |
| 135c20cb | 5104 | HTTP 412 (no credit) at `low` | none new; `failuresAtLow` 0 → 1 on all 8 |
| cfbcd459 | 5115 | `length` at `low` | none new; `failuresAtLow` → 2 |
| b2fd5c25, 89a8a41a | 5145, 5151 | deadline at `low` on tagged pages | none new; `failuresAtLow` → 1, → 2 |

- A deadline stop where the requested page landed creates no tag: 530ee589 (5093) recorded `completed` with `escalations: {}`. That is the "only the parts that did not land" rule.
- Run 4950 died in the install step, and no generator ran.
- **One observation, not a failure of SC-009:** run 5104's 412s came from the exhausted account, yet they still counted as a "failure at low" against all eight tagged pages. A billing failure is charged to the pages. That inflates the count that drives the "consider parking it" flag. `rateLimited` covers 429 but not 412.

**0.7.1 worker retry (#913): it does not rescue the pages that exit.**
- `runbooks/devcontainer-sandbox.md` (run at 8c7c8733: 111 calls, 1196 s) and `runbooks/ci-diagnostics.md` (4960: 447 calls, 2974 s) still exited without submitting on 0.7.1, more slowly than before.
- Both stay with item #682 and the parking list (#719).

**0.7.1 plan handling (#906): not exercised.**
- No run hit "already has a different persisted plan".
- All 14 maintain bundles in the window (4846 to 5188) were searched for it.
- Whether 0.7.1 absorbs it remains unobserved.

**No timeout kill.**
- Every failed `maintain` row published its bundle; a killed run publishes none.
- The longest rows were 52.1 min on a push (4971, 5007) and 53.5 min on a dispatch (5009). All are self-recorded deadline stops.

**SC-005 held at table `2026-10-07`.**

| Day (UTC) | Tokens: estimate | Tokens: console (chart) | Estimate | Bill (chart, ±≈$0.2) | Bill ÷ estimate |
|---|---|---|---|---|---|
| Oct 08 | 59.8M | ≈ 60M | $2.961 | ≈ $2.95 | 1.00 |
| Oct 09 | 47.8M | ≈ 49M | $2.304 | ≈ $2.4 | 1.04 |
| Oct 10 | 239.2M | ≈ 236M | $11.843 | ≈ $11.6 | 0.98 |
| Oct 11 | 281.2M | ≈ 285M | $14.090 | ≈ $14.4 | 1.02 |
| Oct 12 (to 10:35) | 46.9M | ≈ 47M | $2.185 | ≈ $2.2 | 1.01 |
| **Window** | **674.9M** | **677.09M** (console total) | **$33.38** | ≈ $33.5 | **−0.3% on tokens** |

- **How the estimate is built:**
  - each distinct `lastRunUsage` is counted once;
  - a run is placed from its record's commit time minus `lastRunBudget.elapsedSeconds`;
  - its cost is split across UTC days in proportion to its time on each.

  Oct 09's +4% and Oct 10's −2% come from that split around run 4960, which crosses midnight. Taken together, the two days differ by +1%.
- **Oct 08 includes the local R16 probe** (14.89M tokens, $1.01). It was operator-approved and run outside CI, so it has no run record. Without it the day reads 44.9M and $1.95 against ≈ 60M and $2.95.
  - So this window was **not** CI-only, unlike R14's, where "the CI run records account for all of it".
  - A gap between the run records and the console is first a question of use outside CI, and only then a price-table question.
- **Cross-check:** the console's "Last 7 days" total of $38, less Oct 05–07 (≈ $4.5 off the same chart), is ≈ $33.5, against $33.38 estimated.
- **The window is 5 days, not the 7 the acceptance criterion named.**
  - Every day is inside 5%, and the window total matches to 0.3% on tokens.
  - Spend after 2026-10-12 is by then a handful of push runs.
  - So `scripts/wiki-provider-prices.json` needs no correction, and its R14-window guard test stands unchanged.
- **The account ran out of credit on 2026-10-11** (run 5104, HTTP 412s), and the operator added $20. The `worker trail` line names it (`HTTP 412`), so an empty account reads as such in the failure digest.

**What this leaves open:** none of it is 078 scope.
- #682: worker exits on large pages.
- #733: a push run's window, measured per page on 2026-10-12. `runbooks/wiki-maintenance.md` ran alone at default effort in push run 5188 and did not finish in 41.5 min of model time.
- #906: unobserved.
- The 412-counts-as-failure observation above.

## R18: the per-turn output cap is per provider (item #719, 2026-10-11)

**Measured.** Dispatch 5115 was the first run with page-attributed usage (PR #722). `runbooks/wiki-maintenance.md`'s
worker ended both attempts with `finish: length` and `output: 16384`, the last with 5,891 reasoning tokens. No call
returned a non-200 (577 of 577). The other 14 workers submitted. This is the 044 failure mode (a turn truncated
before its tool call is a ReAct stop), recurring at the explicit 16384 cap now that a reasoning model spends part of
that budget thinking.

**Decision (operator, 2026-10-11).** Treat it as a configuration fix under this feature, not a new spec. The target's
`OPENWIKI_MAX_OUTPUT_TOKENS=16384` stays as the guarded floor. `WIKI_PROVIDERS.fireworks.maxOutputTokens = 65536`
raises it for Fireworks only.
- **The limit:** third-party catalogs list DeepSeek V4.1 Flash's output limit at about 384K–393K. The first run with
  the raise confirms it on the wire.
- **Why not Anthropic:** the Anthropic TypeScript SDK refuses non-streaming requests above about 21k `max_tokens`.
- **Cost:** billed per generated token, so there is no cost when a turn does not need the room.

The guard test now asserts that a provider may only raise the target's cap.


## R19: wait for `main` to go quiet outside the job (item #613, operator option A, 2026-11-01)

**Problem.** The debounce was `concurrency` + `cancel-in-progress` + a `sleep 900` inside the job.
The sleep counted against the merge-triggered run's 60-minute window. After setup, the start deadline
and the 8-minute reserve, it left about 37 minutes for generation. The re-derived worst invocation is
2958 s (49 min; R9's +30 % rule makes 65), so that window was too small (item #613).

**Decision (operator, 2026-11-01: option A).** The run no longer waits inside the job. It decides
from git whether `main` has been quiet, and either generates at once or ends.

- **Trigger: a schedule plus dispatch.** Every 30 minutes, plus `workflow_dispatch`; the `push`
  trigger is removed. A push is by definition not quiet, so a push-triggered check could only ever
  end with "not yet". The schedule is what comes back later.
- **The decision is `scripts/wiki-quiet.mjs`.** It uses node built-ins only, so it runs before
  `pnpm install` and a "not yet" costs a checkout and one node process. It reads the run record's
  `coveredCommit` and lists `main`'s first-parent commits past it. A commit is the job's own if its
  message carries `[skip ci]` (the record marker, CD's digest promotes) or it changes only
  `openwiki/` (a merged proposal). Those never counted as activity, because neither ever started a
  push run. Of the rest:
  - none → no run;
  - the oldest is at least `MAX_DEFERRAL_SECONDS` (6 h) old → run (SC-008b, unchanged);
  - the newest is at least `DEBOUNCE_SECONDS` (15 min) old → run, because `main` is quiet;
  - otherwise → no run yet.
- **Dispatch still bypasses the wait (FR-009c).**
- **`cancel-in-progress: false`.** Cancelling was the old debounce. Under a schedule it would make
  the next fire kill a generation in progress. A fire that arrives during a run now queues behind it,
  then finds the record covered and ends.
- **A git failure fails the check loudly.** An unknown `coveredCommit`, for example after a history
  rewrite, exits 1. It is never read as "nothing to do", which would end maintenance silently.

**What it buys.** The window is unchanged at 60 minutes, but none of it is spent waiting. Generation
gets about 49 minutes (60 − ~3 setup and check − 8 reserve), up from about 37. That fits the median
invocation (1636 s) with room, and the measured worst (2958 s) just about. It does **not** fit R9's
+30 % ceiling (65 min). The deadline (#626) still stops such an invocation cleanly and carries it
forward, and a dispatched run (120 min) remains the way to finish one. Raising the scheduled window is
a separate decision about the shared runner.

**Costs, accepted with the option.**
- Each fire is a queued job on the shared runner: about 48 a day. Nearly all end after the checkout
  and one git query.
- After the last merge, a run now starts 15 to 45 minutes later, instead of exactly 15.

**Rejected.**
- *Keep `push` and drop only the sleep:* every push would answer "not yet", so nothing would come back.
- *Every 15 minutes:* half the lag, but twice the queued jobs on a runner that was hours deep on
  2026-11-01.
- *A longer scheduled window:* not this option, and a runner-capacity decision.

## R20: invocation size, by pages and not by source (item #613, operator decision 2026-11-03)

**Question.** Item #613 asked for invocation size to account for source size, not just page count. Would
that keep an invocation inside a scheduled run's ~49-minute generator window?

**Measured.**
- 35 invocations ended on their own (`measured-invocations.json`). Correlation with their duration:

  | Predictor | r |
  |---|---|
  | total lines of the cited `repo://` sources | 0.39 |
  | pages requested | 0.37 |
  | pages written | 0.27 |
  | largest single page's sources | 0.25 |

- The same page varies up to 4.3× from run to run: `runbooks/server-setup.md` took 689, 1912 and
  2958 s. The last is longer than the window on its own.
- Over 85 single-invocation runs since 2026-10-08, the share stopped at the job deadline by pages:

  | Pages | Stopped |
  |---|---|
  | 1–2 | 37 % |
  | 3–4 | 46 % |
  | 5–8 | 69 % |

  No invocation of 5 or more pages ended on its own.
- Caveat: source sizes are today's, not those at run time, and most runs used the older ~37-minute window.
  The gradient is the finding, not the absolute rates.

**Decision.** Cap an invocation at 4 pages, and the slice cap with it. Retire the source-size criterion. Keep
the deadline stop and carry-forward as the backstop, because no size rule can bound run-to-run variance.

**Rejected.**
- *Pack by total source lines:* predicts no better than page count.
- *A longer scheduled window:* fits the 2958 s page, but costs up to an hour more of the shared runner per
  generating run.
- *Drain the backlog on a quiet `main`:* a backlog that keeps failing would re-run every 30 minutes at
  about $1–3 a run. The operator kept carried pages waiting for the next merge, or for a dispatch.

## R21: what a month of runs cost, and where it went (amendment 2026-11-09)

**Method.** Every run commits `openwiki/.maintenance-state.json`, and since 078 that record carries
`lastRunUsage.estCostUsd` (SC-005: within 1% of the bill) and `lastRunInvocations[].pages`. I read every version of
the record on `main` from 2026-10-09 to 2026-11-08 and counted each distinct `lastRunUsage` once, because a run
that pays nothing leaves the previous run's usage in place.

| ISO week | Paid runs | Est. spend | Of which in runs ending `failed` |
|---|---|---|---|
| 41 | 16 | $28.24 | $22.37 |
| 42 | 26 | $29.12 | $12.66 |
| 43 | 19 | $33.92 | $5.45 |
| 44 | 18 | $26.16 | $13.72 |
| 45 | 27 | $50.36 | $27.96 |

Total **$167.80** over 106 paid runs, ~$37 a week. 265 page attempts covered only 39 distinct pages.

**What batching would have saved**, counting each page at most once per period (an upper bound: it ignores
retries a batched run would still need):

| Cadence | Page attempts | Change |
|---|---|---|
| as run (per quiet merge burst) | 265 | — |
| at most once a day per page | 147 | −45% |
| at most once a week per page | 91 | −66% |

**The repeat offenders** (attempts / distinct days / distinct weeks): `runbooks/wiki-maintenance.md` 23/8/5,
`runbooks/server-setup.md` 22/11/5, `runbooks/renovate.md` 16/11/5. Their sources change on nearly every PR in
their area; `wiki-maintenance.md`'s source changes with every fix to the wiki itself.

**Decision (operator, 2026-11-09).** A daily fire for everything (weekly would leave a 4-page invocation unable
to drain a week's changes in one run, and the backlog only drains when a run fires); a 7-day cooldown on the three
pages above, with drift as the catch-up path; `low` effort by default in CI, keeping US6's isolation of tagged
pages.

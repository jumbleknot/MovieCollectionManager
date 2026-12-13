---
type: Architecture
title: SAST & SCA static security scanning
description: Keyless, config-as-code Static Application Security Testing (SAST) and Software Composition Analysis (SCA) across four scanners — Semgrep, cargo-audit, pnpm-audit, and pip-audit — feeding one normalized allowlist-gated CI job (sast) in guardrails.yml, plus a pull-request-only gate that fails any package resolution moving into a known advisory in any scope.
tags: [security, sast, sca, supply-chain, semgrep, ci, gates, dependency-management]
resource: docs/runbooks/sast-scanning.md
resource-sha256: 155257169d79d535b8df716b28ac2eec16d5d2d6c55d96852ca757bd69650a82
generated: { by: "openwiki/0.7.1", at: "2026-10-11T16:36:45.100Z" }
timestamp: 2026-12-13T04:53:42.764Z
---

# SAST & SCA static security scanning

Keyless, config-as-code security scanning that runs on every PR. Four scanners cover the full
first-party surface at rest — no SaaS account, no scanner credential. All findings funnel into one
normalized report; the `sast` job in [CI/CD pipeline](./ci-cd-pipeline.md) (`guardrails.yml`) holds
two gates over it — the blocking severity × scope gate, and a pull-request-only gate over what the
change *did to* the dependency graph.

| Kind | Scanner | Surface |
|---|---|---|
| SAST | **Semgrep** (OSS) | TS/JS tree (BFF + frontend) + Python agent layer |
| SCA | **cargo audit** | Rust deps (`Cargo.lock`) |
| SCA | **pnpm audit** | JS deps — **every committed `pnpm-lock.yaml`**: the root and `tools/openwiki-generator/` (discovered with `git ls-files`) |
| SCA | **pip-audit** | Python deps — **all four** surfaces: `agents/movie-assistant`, `mcp-servers/{movie-mcp,spreadsheet-mcp,web-api-mcp}` |

Rust *code* is outside Semgrep's scope — clippy (`pnpm nx lint mc-service`) owns Rust patterns, so Rust
participates here only through cargo-audit on its *deps* (see
[testing tiers](../invariants/testing-tiers.md) for which tier blocks a merge). Config tree:
`security/sast/`; full operator procedures in `docs/runbooks/sast-scanning.md`.

### pnpm-audit's audit set is discovered, not hard-coded

`pnpm audit` reads exactly one lockfile: the one belonging to the workspace it is run in. Run at the
repository root it never sees a **nested** workspace — a directory with its own
`pnpm-workspace.yaml` and lockfile, such as `tools/openwiki-generator/`, whose tree runs with a
model-provider credential in the `wiki-maintain` job. Until item #721 that tree was audited by nothing
and nothing said so. `pnpmAuditSet()` therefore enumerates every committed `pnpm-lock.yaml` with
`git ls-files`, and a guard test compares that set against an independent `git ls-files` so a new
nested workspace — or a hand-written exclusion — fails by name. A nested workspace is audited as
`pnpm --dir <ws> audit --json` from the repo root, on the INSTALLED pnpm — a nested workspace declares
no `packageManager`, and since corepack left (Node 26) the root cwd no longer selects the root pin, so
CI installs exactly that pin first; the audit is lockfile-only, so the `sast` job installs no extra
`node_modules`. Location follows the pip-audit convention: a root finding keeps the bare
`package@version` the existing entries anchor to (`^braces@3\.0\.3$`), while a nested workspace's is
prefixed `<workspace>:package@version`, so a root entry never silently covers the same package in
another tree — that tree gets its own, separately justified entry or it blocks.

```mermaid
flowchart TD
  S1["Semgrep: TS/JS and Python source, workflow YAML, Dockerfiles"] --> N
  S2["cargo-audit: Cargo.lock"] --> N
  S3["pnpm audit: every committed pnpm-lock.yaml"] --> N
  S4["pip-audit: four Python venvs"] --> N
  N["orchestrator: normalize severity, derive runtime scope and blocking"] --> F["findings.json plus SARIF, summary, per-scanner native output"]
  N -->|a scanner fails| FC["fail closed: scanners error recorded, scan exits 1 after writing a partial report"]
  F --> G["check-sast-findings.mjs"]
  G --> P["exit 0: no un-allowlisted blocking finding"]
  G --> X["exit 1: un-allowlisted blocking finding, or gate-scope asymmetry"]
  F -->|"pull requests only, after the scan"| D["check-dependency-downgrade.mjs: base lockfiles from git vs the advisories already fetched"]
  D --> DP["exit 0: no resolution moved into an advisory"]
  D --> DX["exit 1: a resolution moved INTO an advisory, in any scope"]
```

Four scanners feed one normalization step, one report, and one severity × scope gate that has exactly
two blocking exit paths — the second of which is about the gate's own coverage, not about the code.
A second, PR-only gate reads the same report's already-fetched advisories and compares them against
the base lockfiles, so a change that makes an advisory newly applicable is caught even where the
severity × scope rule cannot fire.

## Normalized severity scale

All four scanners' native severities map onto one **Critical / High / Medium / Low** scale via
[`severity-map.yaml`](../../security/sast/severity-map.yaml), applied by the orchestrator
(`scripts/sast-scan.mjs`), never by the gate. The gate consumes only the already-normalized value,
so changing the mapping never touches gate code. An unmapped native value is a **hard error** —
there is no silent default. cargo/pip advisories with no CVSS score map to `High`
(`unscoredAdvisory`); cargo informational warnings map to `Low`.

Semgrep maps **both** of its severity domains — the classic `ERROR`/`WARNING`/`INFO` and the
`CRITICAL`/`HIGH`/`MEDIUM`/`LOW` scale that newer community-pack rules emit — so the orchestrator
never fails fast on a legitimate Semgrep value. One consequence of the conservative defaults is worth
knowing before triage: `pip-audit`/OSV rarely carries a CVSS score, so **every pip-audit finding
normalizes to `High`** — any runtime-scope Python advisory blocks.

## Blocking rule

```
blocking = severity ∈ {High, Critical}
           AND (kind == sast OR scope == runtime)
```

A High/Critical advisory in a **dev/build-only** dep is a non-blocking warning. Dependency scope
is computed per ecosystem (`cargo tree --edges no-dev`, `pnpm audit --prod`, `uv export --no-dev`).
Medium/Low findings are always warnings. SCA **always runs full** regardless of what changed —
a freshly-published advisory can hit an unchanged dep (FR-013), so a path-filter would miss it.

Every unreadable input falls the same way: if a scanner's runtime dep-set cannot be computed, scope
defaults to **runtime** (conservative → blocking), and a RustSec `cvss` that is a CVSS *vector string*
rather than a number is treated as `unscored` → `High`, because a vector cannot be scored without a
calculator. The design rule is that an unknown must never silently downgrade a finding out of the
blocking set.

The dev-scope exemption is a **recorded policy decision, not an oversight**, and it is the one hole
this rule leaves: a newly-published advisory in build tooling would otherwise turn every PR red until
someone allowlisted it, and the audit cannot see which jobs a package executes in or which secrets
those jobs hold. The shape it left open — a change that *makes* an advisory apply to a package it did
not apply to before — is closed separately by the
[PR-only downgrade gate](#the-downgrade-gate--a-change-must-not-move-a-package-into-an-advisory),
which ignores scope.

## The downgrade gate — a change must not move a package INTO an advisory

`scripts/check-dependency-downgrade.mjs` is the second gate over the same report. It runs on **pull
requests only**, in the `sast` job, **after** the scan step, and that position is architectural fact
rather than convenience: its input is the pnpm-audit native report the scan already wrote
(`security/sast/reports/pnpm-audit-native.json`) plus the base lockfiles read out of git
(`git show <base>:<lockfile>`). So it costs **no extra registry round-trip** and it **cannot disagree
with the report the main gate read** — the two are looking at the same advisories. A push has no base
to have regressed from, which is why the step is PR-scoped (`github.event_name == 'pull_request'`,
with `BASE_REF` from `github.base_ref`).

The rule, per committed lockfile and per advisory:

- the package was resolved at the **base**, and **none** of its base versions is inside that
  advisory's `vulnerable_versions` range — it was clean for this advisory; and
- the **head** resolves a version that **is** inside the range, and that version is new to the
  lockfile.

It is deliberately **scope-blind**: a regression fails in every scope, dev included. "Clean" is a fact
about the advisory's own range, not an inference from version order, so a *sideways* move into a range
blocks exactly as a downgrade does.

Two things are deliberately not regressions. A package already exposed at the base belongs to the
severity × scope gate and its allowlist. A package — or a whole lockfile — that is new in this change
is an ordinary finding: it is not a change *from* anything.

```mermaid
flowchart TD
  R["read the pnpm-audit native report the scan wrote"] --> L{"the lockfile existed at the base?"}
  L -->|no| SK["skip: nothing to regress from"]
  L -->|yes| B{"any base version inside the advisory range?"}
  B -->|yes| A["not a regression: the severity gate and allowlist own it"]
  B -->|no| H{"the head resolves an affected version new to the lockfile?"}
  H -->|no| OK["not a regression"]
  H -->|yes| AL{"an unexpired allowlist entry matches id and location?"}
  AL -->|yes| SUP["accepted by allowlist: one decision, not two"]
  AL -->|no| FAIL["exit 1: a resolution moved INTO an advisory, in any scope"]
```

*The downgrade gate's decision path: a base-versus-head resolution comparison, scoped to advisories
this change newly made applicable, with the main gate's own allowlist as the only acceptance route.*

### Why it exists, and what it does not change

Measured 2026-10-17 (item 776, spec 081 US3 PR 3b): `nx@23.3.0` pins `undici: 7.29.0` **exactly**, and
the nx 23 bump re-resolved undici DOWN from 7.29.1, back into **ten** advisories (two High) that
7.29.1 fixes. All ten read as `pnpm-audit/dev` — which never blocks — so the severity × scope gate
stayed green and the regression was caught only by diffing the lockfile by hand. The fix was the floor
`undici@>=7.0.0 <7.29.1: '>=7.29.1 <8'` in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml);
removing that floor today re-resolves 7.30.1 → 7.29.0 and this gate fails, naming 18 advisories (six
High) — that mutation was run on 2026-11-01.

**The 2026-11-01 decision (item 776) is that dev-scope High/Critical stays non-blocking.** The
dev/runtime split is unchanged; the downgrade gate closes the regression *shape* directly instead, and
it ignores scope on purpose — the dev tree runs in CI jobs that hold credentials (the nx remote-cache
token), and a rule keyed on "runs in a credentialed job" would need a hand-kept package list the audit
cannot derive. Revisit if a dev-scope advisory with a credential-exfiltration impact lands on a
package CI runs with secrets; handle that case by its own triage (a pnpm override, or removing the
secret from that job), not by flipping the tier.

To clear a red: restore the clean resolution (usually a pnpm override floor, as the nx bump's
follow-up did), or record an operator-approved allowlist entry. **Accepting a version is one decision,
not two** — the gate reuses `evaluate` and `loadAllowlist` from `check-sast-findings.mjs` and
`pnpmAdvisoryId` / `pnpmFindingLocation` from `sast-scan.mjs`, so the entry that suppresses the finding
in the main gate, matched on the same `id` and the same location string (including a nested tree's
`<workspace>:` prefix), suppresses it here too, under the same expiry rule.

**It fails closed.** A missing or empty native report, an unreadable lockfile, or a
`vulnerable_versions` range the parser does not understand is a failure with the reason printed, never
a pass — a range it cannot read is a range it cannot judge. Exit codes: **0** no regression, **1** a
regression or an input it could not read, **2** usage error. Two mechanical details follow from that
stance. There is deliberately **no `semver` dependency** (the root workspace declares none, and adding
one would move the very lockfile this gate judges), so the parser handles only the small regular
subset npm advisories actually use and throws on anything else. And a pnpm 11+ lockfile is **two** YAML
documents, so resolved versions are read line by line from the `packages:` sections rather than through
a YAML parse, and `snapshots:` keys are deliberately not read because they carry peer suffixes.

Run it the way CI does:

```bash
node scripts/check-dependency-downgrade.mjs --base origin/main
node scripts/check-dependency-downgrade.mjs --base <ref> --native <path> --allowlist <path>
```

`--base` is required and `--native`/`--allowlist` exist for pointing the gate at a throwaway pair; an
unrecognised flag or a missing value is a usage error (exit 2) through the shared
`scripts/lib/argv-contract.mjs` contract, which exists because an argument a tool does not recognise
must never leave its default action running.

## Custom MCM rules

Project-specific invariants live in [`security/sast/rules/`](../../security/sast/rules/), loaded by the
orchestrator as a **second** `--config` (so their inline test fixtures are never scanned as product
code). Four enforce house rules no community pack covers; the fifth replaces one that went blind here.

| Rule | Native → normalized | Enforces |
|---|---|---|
| `mcm-no-console-in-bff` | WARNING → Medium (warn) | no direct `console.*` in `src/bff-server/**` or `bff-api/**` |
| `mcm-no-token-logging` | ERROR → High (block) | no logging of a raw token/JWT/`authorization`/session id/email/password |
| `mcm-auth-before-authz` | ERROR → High (block) | a `createMcServiceClient(...)` call not textually preceded by `requireAuth`/`requireMcUser` in the same function |
| `mcm-no-jwt-payload-tracing` | ERROR → High (block) | no logging/tracing of a decoded JWT payload, on TS/JS + Python |
| `mcm-ci-curl-pipe-shell` | ERROR → High (block) | no `curl … \| sh` in a workflow step from a URL outside that rule's accepted, pinned list |

Each rule's own YAML header records its **documented limitation**, and those limits are the reason
several allowlist entries exist rather than bugs in the rule: `mcm-auth-before-authz` is structural
best-effort (a guard must appear textually earlier in the *same* function body), `mcm-no-token-logging`
matches by identifier/property *name* (so an aliased value escapes it, and a same-named non-sensitive
field can false-positive), and `mcm-no-jwt-payload-tracing` covers TS/JS + Python only. Rules are
proved before use: `--test-rules` (below) runs their fixtures ahead of every scan.

## Allowlist

Blocking findings not yet fixed are triaged into `security/sast/allowlist.yaml`. The match key is
`scanner` equal **AND** `id` equal **AND** `locationPattern` matching the finding's location.
Required fields:

```yaml
- scanner: "pnpm-audit"
  id: "GHSA-example"
  locationPattern: "package@version"   # regex; FORWARD slashes; scope narrowly
  justification: "non-empty rationale"
  addedBy: "engineer-handle"
  # expiry: "YYYY-MM-DD"              # optional; sets a 14-day warning window
```

A blank `justification`/`addedBy` or an invalid `locationPattern` regex is a **gate error** (exit
2), not a silent pass. Suppression is **gate-only**: an allowlisted finding leaves the failure set
but stays visible in `findings.json` and the reports, printed as `allowlisted by …`. Full allowlist
field rules and baseline-seeding steps (`--emit-allowlist`): `security/sast/README.md`.

One entry suppresses across **both** gates: the downgrade gate loads the same file with the same
loader, the same `scanner` + `id` + `locationPattern` matcher and the same expiry rule, so accepting a
version is one decision rather than two.

Two mechanical notes that make the difference between an entry that works and one that reads as
working. Paths are normalized to forward slashes before matching, so one pattern is portable across the
Windows dev host and the Linux CI runner (see the gotcha below). And the generated
`reports/allowlist.proposed.yaml` writes its dedupe key with `\u0000` as an **escape sequence**, never
as a raw NUL byte — a raw one makes `grep` treat the whole file as binary and print no matching lines
at all (item #448), which is a confusing way to lose a triage session.

## Expiry and the 14-day warning window

Allowlist entries with an `expiry` date pass through three states:

| State | What the gate does |
|---|---|
| **Active** — more than 14 days out | Suppresses silently. |
| **Expiring soon** — 14 days or fewer out (inclusive) | Still suppresses; listed under `EXPIRING SOON`. |
| **Expired** — date has passed | Stops suppressing; finding re-blocks with an explanation. |

```mermaid
stateDiagram-v2
  [*] --> Active: entry written with an expiry
  Active --> Expiring: 14 days or fewer remain
  Expiring --> Expired: the expiry date passes
  Expired --> [*]: finding re-blocks and must be remediated or re-justified
```

Both window boundaries are inclusive: exactly 14 days out is already *expiring*, and an entry
suppresses through the whole of its final day. Classification is computed on **UTC date
boundaries** from a `today` passed in by the caller, so a runner's timezone or a DST transition
cannot move an entry between `expiring` and `expired`.

The window length is defined **once** in `scripts/allowlist-expiry.mjs`
(`WARNING_WINDOW_DAYS = 14`) and imported by both gates. A dedicated `--check-expiring` mode runs
**twice weekly — Tuesday and Friday, 04:00 UTC** — in the `infra-image-scan` workflow,
`always()`-guarded and pinned to `github.event_name == 'schedule'`, and fails on any entry that is
expiring or expired. One step invokes it twice, once per allowlist (SAST and infra-image), and a guard
test pins both invocations so a dropped one cannot leave half the signal dead. The mode also fails on
an entry that matched nothing, but **not for SAST**: that half runs where no SAST report exists, so
unmatched detection is skipped there and a quietly non-matching SAST entry is visible solely in a
normal gate run's report-only `UNMATCHED ENTRIES` section. The Tuesday sweep
(item #642) runs the same steps as Friday's, this check included: Friday alone leaves only the hours
before the Renovate window to triage what it finds, so an advisory published early in the week now
gets three days in hand. This mode is **never**
run on pull requests — `infra-image-scan` also serves `pull_request`, so a wrong `if:` would block
every PR the moment an entry entered the window, and the failure would be *scheduled* rather than
immediate.

## The `sast` job and the commands that matter

Two local entry points, and both are static — no running app stack is required. The Nx target
`pnpm nx sast infrastructure-as-code` (defined in `infrastructure-as-code/project.json`) runs
`node scripts/sast-scan.mjs --scope full`; `node scripts/check-sast-findings.mjs` is the gate.
`--only <scanner,...>` restricts the run — that is how you get the SCA half when Semgrep's registry
host is unreachable.

`guardrails.yml`'s `sast` job has **no `paths:` filter** and runs on every pull request and every
push to `main`. No scanner uses a credential: the only `${{ secrets }}` reference in the job belongs
to the shared failure-digest step every job in the workflow carries, never to scanning. In order:
uv, rustup and the prebuilt cargo-audit (`scripts/ci-install-rust-audit.sh`), `pnpm install`, `uv sync` each of the
four Python surfaces, `check-sast-findings.mjs --selftest`, `sast-scan.mjs --test-rules`,
`sast-scan.mjs` (`--scope changed` on PRs, `--scope full` on push), `check-sast-findings.mjs` (the
gate), then — **on pull requests only** — `check-dependency-downgrade.mjs --base "origin/$BASE_REF"`
(the downgrade gate, which is positioned here because it consumes the native report the scan just
wrote), then upload the `sast-report` artifact — `always()`-guarded, and capped at
`retention-days: 14` because it is a diagnostic rather than a record (spec 084 FR-019c). That cap is
not left to memory: `scripts/__tests__/upload-artifact-retention.test.mjs` walks every
`actions/upload-artifact` step in `.forgejo/workflows/` and fails any diagnostic upload kept longer
than 14 days, so a triage artifact you cannot find three weeks later is a named defect rather than a
surprise. Reports land in `security/sast/reports/`
(gitignored): `findings.json` is the severity gate's input, `pnpm-audit-native.json` is the downgrade
gate's, and `findings.sarif`, `summary.txt` and the remaining `<scanner>-native.json` are for triage.
The changed-scope run is preceded by a `git fetch` of the PR base ref, because the diff that builds
the target list needs it.

The job's `timeout-minutes: 25` is a deliberate value, not a default left alone: an intermediate
revision raised it to 40 because **pnpm 11.5.3's `pnpm audit` took 550 s where 10.33.0 took ~0 s** — a
real regression in that release, since fixed (11.17.0 puts the whole SCA scan back at ~2 s). Keeping
the larger budget would be the "timeout bump that quietly hides a slow or hung step". If a future pnpm
regresses audit again, raise it deliberately rather than treating a large budget as normal.

## How the instruments are proved

Every tier here has a way to fail *before* it is trusted with a merge, and each exists because the
alternative — a green that proves nothing — has already happened once:

| Instrument | Proves |
|---|---|
| `check-sast-findings.mjs --selftest` | the gate's fail / allowlist-suppress / dev-warn / clean / blank-field-reject / expiry paths, plus the warning tier, unmatched detection, blinded-rule reporting, per-surface pip-audit suppression, gate-scope asymmetry and the absent-report path — asserted on **output** as well as exit code, since the binding constraint of the warning tier is that the exit code does *not* move |
| `sast-scan.mjs --test-rules` | the custom rules still match what they claim (see below) |
| `scripts/__tests__/sast-scan.guard.test.mjs` | pure normalization, the blocking rule, scope classification, toolchain fail-fast, the blinded-rule summary, `isScanTarget()` for both workflow trees and Dockerfile spellings, fixture pairing, the `PYTHON_SURFACES` model, and the pnpm-audit set (every committed lockfile present, `--dir` used for a nested workspace and not for the root, nested locations workspace-qualified, and no root override advice for a nested finding) — the built report is validated against the findings **schema**, which is the gate's input contract |
| `scripts/__tests__/sast-scan-retry.guard.test.mjs` | both directions of the transient classifier: the exact run-3328 output retries, a real fault (unsynced venv, unparseable lockfile, panic) fails on the first attempt, and an advisory *title* containing "error"/"timeout"/a status phrase does not |
| `scripts/__tests__/ci-curl-pipe-shell-rule.guard.test.mjs` | the curl-pipe-shell rule's own regexes, applied to the real workflows — including that the pattern still *sees* at least six installers, so the acceptance assertions cannot pass vacuously |
| `scripts/__tests__/allowlist-expiry-wiring.guard.test.mjs` | the `--check-expiring` step's `if:` (schedule-guarded *and* `always()`-guarded), that no other workflow invokes `--check-expiring`, the override-consistency gate's presence on PRs **and the absence of an event guard on it**, and the item #418/#484 recorder that publishes the **measured** `github.event_name` and step outcomes as the `infra-image-scan/expiry` commit status — asserted statically because a missing step and a passing step look identical from a job's tick |
| `scripts/__tests__/upload-artifact-retention.test.mjs` | that the `sast-report` upload — and every other diagnostic upload — stays inside its 14-day ceiling, with the walk asserted non-empty so the guard cannot pass by finding nothing |
| `scripts/__tests__/check-override-consistency.test.mjs` | both directions of the half-bump, plain-pin scoping, the last-`@` split for scoped names, the exit-2 refusal of a half the gate cannot read, the cap rule against the six real Renovate widenings measured on 2026-10-18 (each failing by name, each entry's current value passing), that a genuine floor raise inside the major still passes, and that the **live** `pnpm-workspace.yaml` is green — every case driven through the `--dir` seam against a throwaway manifest rather than the real one |
| `scripts/__tests__/check-dependency-downgrade.test.mjs` | both halves of the downgrade gate — the rule and its **wiring**. The rule: the comparator forms npm advisories use (comparators, `\|\|` unions, hyphen ranges, partial and wildcard versions), a prerelease sorting below its release, an unreadable range *throwing* rather than judging, `packages:` keys read from both lockfile documents — scoped and quoted — while `snapshots:` keys are ignored, the #774 undici case and every variant around it (a second dependent pinning an affected version beside a kept clean one still regresses, a sideways move into a range blocks, the upgrade direction leaves nothing to report, and an already-exposed package, an unchanged vulnerable version and a package or lockfile new to the lockfile do not), a nested workspace reported under the same `<workspace>:pkg@version` location `sast-scan.mjs` uses, and an allowlist entry accepting the regression when unexpired but not when expired. The CLI contract: `--help` exits 0, an unknown flag or a missing `--base` exits 2, and a missing or empty native report exits 1 rather than reporting "no regression". The wiring, because a gate that is never invoked is indistinguishable from no gate: that `guardrails.yml` invokes the gate **inside the `sast` job**, PR-scoped via `github.event_name == 'pull_request'` with `BASE_REF`, and **positioned after the `sast-static-scan` step that writes its input** — with a positive assertion that the scan step still exists, so the guard fails loudly rather than passing vacuously if that step is ever renamed. |

The retry guard's shape is worth copying: the usual outcome of a retry is that it silently never
triggers, so the classifier and retry driver are exported and tested directly rather than inferred from
a scan that happened to pass.

## Gotchas

- **`pnpm why <pkg> --prod` without `-r` reports the wrong scope.** Without `-r` the command runs at
  the repo root only and prints nothing for a dep that is runtime-reachable via a sub-package (e.g.
  `mcm-app > @copilotkit/runtime > … > fast-uri`). That empty output is **not** "dev-only" — it is
  the wrong scope. The gate itself uses `pnpm audit --prod` across the whole workspace; when in
  doubt, trust the digest's tag (`[pnpm-audit] runtime` vs `[pnpm-audit/dev]`). This exact mistake
  wrongly accused the gate of a bug on 2026-07-21; the gate was right. For a **nested** workspace the
  equivalent hand check is `pnpm --dir <ws> audit` / `pnpm --dir <ws> why <pkg>`: the root
  `pnpm-workspace.yaml`'s overrides do not govern `tools/openwiki-generator/`, which is its own
  workspace root.

- **A red `sast-downgrade-gate` is not a new advisory — it is your change's side effect, and the
  scope argument does not apply to it.** The message names a package, its base version(s), the
  version it now resolves to, and the advisory it entered, with the fixing range. Because the gate is
  scope-blind by decision (the dev tree runs in CI jobs holding credentials), "it's only a dev dep" is
  not a response here; the response is to restore the clean resolution — normally the override floor
  the message suggests — or to record an operator-approved allowlist entry. If you take the override
  route, the floor obeys the two-halves rule below (key and value move together) or
  `check-override-consistency.mjs` fails the same PR for a different reason. Two shapes are *not*
  regressions and should not be argued about as if they were: a package already exposed at the base,
  and a package or lockfile new in this change — both are ordinary findings the severity × scope gate
  and its allowlist already own. Note also that the gate cannot run locally without a native report:
  `--native` points it at one, and an absent or empty report is exit 1 by design, so a local
  invocation against a clean checkout fails rather than reporting "no regression".

- **`semgrep.dev` is now in the egress allowlist — but adding it to the canonical list is only HALF
  the change (item #222, 2026-08-22).** Semgrep resolves the five `p/*` community packs in
  `security/sast/semgrep.yaml` from its public registry at scan time. That host was unallowlisted
  from day one, so Semgrep failed closed and left `security/sast/reports/findings.json` **empty**;
  `check-sast-findings.mjs` then exited 0 — a green that proved nothing. It was added to
  `.devcontainer/egress-allowlist.json`, but egress is enforced in **two layers**, and only one
  re-reads the committed file by itself: the in-VM iptables half re-applies from `init-firewall.sh`,
  while the **host-side sandbox policy is scoped per sandbox** and does not pick up a new destination
  until an operator re-applies it (`sbx policy allow network semgrep.dev --sandbox mcm` on the
  Windows host — see `docs/runbooks/devcontainer-sandbox.md` § 4). The committed entry does not tell
  you which world you are in. One command does:
  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' https://semgrep.dev/   # DNS failure / 000 => still vacuous
  node scripts/sast-scan.mjs --scope full --only semgrep            # exit 1 + "[semgrep] TRANSPORT/SERVICE ERROR" after 3 attempts => unreachable (exit 2 is bad arguments only)
  ```
  A Semgrep result you did not sanity-check this way is the same green either way, which is the
  whole trap.

  The committed file is the **single** source for both halves: `scripts/gen-egress-policy.mjs` emits
  the host-side sandbox policy (`--format sbx-policy`) *and* the in-VM firewall domain array
  (`--format ipset-domains`) from `.devcontainer/egress-allowlist.json`. Neither emitted form is ever
  hand-edited and no consumer keeps its own copy — two enforcement layers with two hand-maintained
  lists turn a blocked fetch into the union of two allowlists, and diagnosis into guesswork.

- **`api.osv.dev` is the same trap on the SCA half, and it has its own entry for the same reason
  (item #394).** `pip-audit` runs as `… pip-audit -s osv`, which resolves `https://api.osv.dev/v1/query`
  at scan time — another runtime fetch no toolchain image can bake. With that host blocked the scanner
  **fails closed**, so the symptom is not a vacuous green but an un-runnable job:
  `pip-audit: NOT RUN — httpx ConnectError: … Failed to resolve 'api.osv.dev'`. The workaround feature
  068 used, `-s pypi`, is a **different** feed whose equivalence to OSV is asserted rather than
  guaranteed — it was validated for sensitivity before being trusted, which is work the entry removes
  the need for. Both hosts (item #222, item #394) are recorded in the canonical list as the same shape
  of defect: a merge-blocking gate that had become CI-only *by accident rather than by decision*, its
  failures only ever visible after a push. This one is a **query** host, not telemetry — pip-audit sends
  the package names and versions it is auditing and receives advisories back.

- **…but SCA still works inside the devcontainer — `--only` gets you the half that matters.**
  Only Semgrep needs `semgrep.dev`; `pnpm-audit`, `cargo-audit`, and `pip-audit` resolve their advisory
  data from hosts the egress allowlist already permits — `pip-audit`'s OSV host, `api.osv.dev`, carries
  its own entry for exactly this reason (item #394) — so the whole SCA half runs to completion locally.
  Use `node scripts/sast-scan.mjs --scope full --only pnpm-audit` to verify a floor remediation before
  pushing — the runbook records that invocation producing a real, non-empty report (`55 findings,
  2 blocking`). Measured on feature 057: the full-scope run fail-closed on Semgrep and left a 0-finding
  report the gate passed vacuously, while `--only pnpm-audit` proved both target advisories were
  genuinely suppressed beforehand and genuinely gone afterwards. **Check the finding COUNT, not just
  the exit code** — a 0-finding report and a 0-blocking-finding report both print green. When the entry
  you want to exercise is a *Semgrep* one, the runbook's fallback is to hand `check-sast-findings.mjs`
  a **synthetic** `findings.json` carrying the exact `scanner`/`id`/location triples, plus a negative
  control the entry must *not* suppress — otherwise push and let CI answer.

  Why a *failed* Semgrep run leaves a **0**-finding report rather than a partial one: the orchestrator
  runs the scanners in order (`semgrep`, `cargo-audit`, `pnpm-audit`, `pip-audit`) and **breaks out of
  the loop on the first failure**, recording `ran: false` plus `scanners[].error` for that scanner.
  The report, SARIF and summary are still written before the non-zero exit, so the artifact is
  well-formed and empty — the scanners after the failed one never ran at all in that invocation. A
  missing toolchain is the same shape: `assertToolchain` refuses to skip a language surface (FR-015)
  and fails the scan naming the scanner.

- **pip-audit audits the INSTALLED venv, not a requirements file — and audits all four Python
  surfaces.** Since feature 068 pip-audit runs against `agents/movie-assistant`, `mcp-servers/movie-mcp`,
  `mcp-servers/spreadsheet-mcp`, and `mcp-servers/web-api-mcp` — each with its **own** dep graph and
  runtime classification. `uv sync` all four before a local run; an unsynced surface **fails** the
  scan, it is never silently skipped. CI provisions all four venvs. `pip-audit -r <requirements>` resolves
  an ephemeral venv (hangs >11 min, chokes on yanked versions) — do not use that form. Two further
  details of the working invocation: it runs `uv run --no-sync --with pip-audit==<PIP_AUDIT_PIN> pip-audit --format json
  -s osv`, and its findings are then intersected with the `uv export` dep-set so pip-audit's own
  ephemerally-injected dependencies never surface as findings. `--no-sync` is what makes "the venv is
  not synced" a real failure rather than a silent re-resolution.
- **pip-audit is pinned; its transitive deps deliberately are not (item #1120).** `PIP_AUDIT_PIN` in
  `scripts/sast-scan.mjs` (Renovate, `pypi`) is injected as `--with pip-audit==<pin>`. Before auditing,
  the scan checks the version that actually resolved and fails on a mismatch. It logs
  `[pip-audit] pip-audit <version> (pinned, item #1120)`. The transitives float because `--with` takes
  no lockfile, and the one that has bitten (`platformdirs`, below) changed as a security hardening that
  pinning would undo.
- **pip-audit gets its own `--cache-dir`, a 0700 `mkdtemp` directory per scan.** pip-audit's transitives
  are unpinned, and `platformdirs` 4.14.8 (2026-11-20) refuses a user cache dir under a world-writable
  ancestor, which `/root/.cache` is in CI. Every scan failed with `PermissionError: /root/.cache, writable
  by another user`, reported as `produced non-JSON output`. Do not pin `platformdirs` back instead.
- **pip-audit repeats vulnerabilities; the normalizer keeps each once (item #1117).** Measured with
  pip-audit 2.10.1: `jinja2 3.1.2` returned 10 `vulns[]` entries for 5 ids, every one twice.
  `normalizePipAudit` keys a finding by (package, version, advisory id). Alias-linked ids are kept
  apart on purpose, because a suppression matches an exact `id`.

- **pip-audit findings are project-qualified; allowlist `locationPattern`s should be surface-anchored.**
  Since feature 068 each finding's location names its surface: `mcp-servers/web-api-mcp:click@8.5.0`,
  not `click@8.5.0`. An allowlist entry should normally be anchored:
  `^mcp-servers/web-api-mcp:click@.*`. Two static checks enforce this at scan time, before any findings
  are compared: (1) `assertKnownPythonSurfaces` fails the scan if a directory holding a tracked
  `pyproject.toml` — anywhere in the tree, discovered with `git ls-files` (item #1110) — is not
  registered in `PYTHON_SURFACES` (`scripts/sast-scan.mjs`), or has no committed `uv.lock` — adding a
  project without registering it produces a hard error, not a silent omission; (2) `assertPipAuditAllowlistShape` fails
  the scan if an anchored `locationPattern` (leading `^`) names a surface that does not exist in
  `PYTHON_SURFACES` — a dead anchor can never match, so it suppresses nothing: a real finding would
  still block, and the failure exists so nobody believes a suppression is in force when it is not. Drop the leading `^` only when you deliberately mean the suppression to span every
  Python surface. **Adding a new Python project?** Register it in `PYTHON_SURFACES` and add a `uv sync`
  step to the `sast` CI job.

- **Unmatched allowlist entries are reported but do not move the exit code.** An entry that matches
  nothing this run is listed under `UNMATCHED ENTRIES`. The trap: pip-audit switched from CVE ids to
  PYSEC aliases; entries keyed on the old CVE ids silently matched nothing rather than expiring —
  an entry keyed on an exact advisory id **does not expire, it just quietly matches nothing**.
  Unmatched detection only runs for scanners that produced at least one finding, so a skipped,
  failed or clean scanner never flags its whole entry set — and entry identity for this check is a
  positional key (`<index>:<scanner>:<id>`), not the advisory id, because one id can appear in
  several entries.

  **For SAST, the scheduled run cannot flag an unmatched entry at all.** `--check-expiring` executes
  inside `infra-image-scan`, which produces no SAST report, so unmatched detection is skipped there
  (the script says so in its log). That signal covers expiring/expired only; a SAST entry that
  quietly matches nothing is visible **solely** in the report-only `UNMATCHED ENTRIES` section of a
  normal gate run. Read it there whenever an advisory you thought was accepted re-blocks.

- **The `--check-expiring` step runs `always() && github.event_name == 'schedule'`, and its SAST half
  must tolerate an ABSENT report.** Two *different* faults live here and both were silent, so read them
  as one rule each. (1) The step's SAST half runs inside `infra-image-scan`, which never produces
  `security/sast/reports/findings.json`. `check-sast-findings.mjs` announces the ENOENT on stdout and
  synthesises `{ findings: [], reportAbsent: true }`; a report that *exists* but is unparseable is still
  exit 2, and a report missing `generatedAtScope` is still a hard error. That absent-report object used
  to throw inside the gate-scope asymmetry check, and `bash -e` then skipped the infra-image expiry
  check on the next line — **both expiry tiers were silently dead from 2026-09-12** (measured on the
  2026-09-25 weekly sweep, run 3946). The exemption is keyed on the explicit `reportAbsent` marker,
  never on a missing field, because "a report exists and omits its scope" is the fault the guard was
  written for. (2) The step sat behind a bare `if: github.event_name == 'schedule'`, and a failed step
  skips every later step that is not `always()`-guarded — so on any scheduled run where the CVE gate
  above went red, the expiry warning did not run, which is the run it is most likely to have something
  to say.
  Measured on run 3521 (the 2026-09-18 cron, three `amqp091-go` CRITICALs): the recorder posted
  `event_name=schedule expiry_step=skipped`, proving the `if:` evaluated true and only the upstream
  failure could have caused the skip. That reading was luck of composition, so the recorder now carries
  a **third** measured field, the CVE gate's own outcome: `expiry_step=skipped` alone conflates "the
  `if:` was false" with "an earlier step failed and skipped this one", and the pair disambiguates them —
  `expiry_step=skipped gate=success` means the `if:` was false, `expiry_step=skipped gate=failure` is
  the #484 fault itself, and `expiry_step=failure` means the step ran and a check inside it failed
  (read the step log, because the status cannot tell an expiring entry from a checker crash). This
  requires the gate step to be addressable by `id:`. `always()` alone would run the check on every PR
  and block them all, so the schedule guard survives *inside* it, and the body suppresses `cancelled`
  from `job.status` so a superseded run is not turned into a failure for a commit that was never
  broken. The check is report-only, so it can never mask a red gate or turn one green.

- **Before raising a floor, check whether the lockfile is the lever, not the override.** Since
  feature 058 the gate prints an `OVERRIDE LEVERS` advisory section for any finding whose package
  already carries an override in `pnpm-workspace.yaml`. Example output:
  ```
  OVERRIDE LEVERS (advisory — does not affect this gate's result)
    Already permitted by an existing override — REFRESH THE LOCKFILE:
      • hono 4.12.29 — the override `>=4.12.25` ALREADY PERMITS 4.12.34; the lockfile is what pins
        4.12.29. The override needs no edit — refresh the lockfile: `pnpm update hono --lockfile-only`.
  ```
  The section has a **second half**, and it is the one that says *raise the floor*:
  ```
    Not reachable by the current override — RAISE THE FLOOR (both halves):
      • nanoid 3.3.17 — … Raise the floor, and BOTH HALVES move together: `nanoid@<3.3.18: '>=3.3.18 <4'`
        (currently `nanoid@>=3.0.0 <3.3.18: '>=3.3.18 <4'`). …
  ```
  The raise-floor half names the invariant it is honouring rather than just the new version: the
  key's **exclusive upper bound must equal** the value's **inclusive lower bound**, and
  `scripts/check-override-consistency.mjs` enforces that on every pull request, failing a half-moved
  pair by name (the fuller treatment is in the next bullet).

  Advice is deduped on **package + resolution + action**, so `hono@4.12.29` carrying four advisories
  produces one line rather than four, while a second resolution of the same package still reports.
  **This distinction cost ten days of red once already.** `fast-uri`'s override `>=3.1.4 <4` already
  permitted the published fix 3.1.5; the lockfile pinned 3.1.4. The fix predated the advisory by three
  days. A four-week allowlist acceptance was written for something `pnpm update fast-uri --lockfile-only`
  would have cleared. `nanoid` repeated it eight days later. If the section says *refresh the lockfile*,
  editing the override is wasted work — the range is already correct. The section is advisory only and
  never changes the gate's exit code; it also prints for non-blocking findings, so a cheap fix can be
  made before severity promotes it into a blocker. Most of these are now cleared weekly by Renovate's
  `lockFileMaintenance` (see below) without anyone reading an advisory.
  The lever logic itself lives in `scripts/override-lever.mjs` (pure, no I/O, no clock): it
  deliberately returns nothing rather than guessing when the override map or a version cannot be
  read, because an aid that cannot read its input must not obstruct the gate it prints beside.

  **Two gotchas about Renovate `lockFileMaintenance` (feature 058, 2026-08-13):**
  - Its `schedule` key in `renovate.json` looks like a duplicate of the top-level schedule and
    **is not** — the option carries its own default (`before 4am on monday`) that beats the inherited
    value, and that window intersects neither cron under either DST offset. Delete the key as redundant
    and the refresh is enabled but can never fire, silently. `renovate-workflow.guard.test.mjs` fails
    if the key goes missing.
  - These refresh PRs now run `app-e2e`: a bad transitive floor is a **build-time** break that
    `nx test` passes straight over, so the E2E tier is the only one that catches it.

  What remains manual is the case the bot cannot propose: a floor that must rise past its own ceiling.
  Renovate essentially never raises the lower bound of a keyed override — and when it rewrites one it
  half-bumps — so the `check-override-consistency.mjs` guard is the answer.

- **An override floor has TWO halves and both must move — and the value has a THIRD property, its cap.**
  Entries in `pnpm-workspace.yaml`'s `overrides:` map are keyed-range-on-range:
  `fast-uri@<3.1.5: '>=3.1.5 <4'`. Raise the value and leave the key stale, and the override reads as
  remediated but no longer excludes the vulnerable span. The guard's invariant is exact — **the key's
  exclusive upper bound must equal the value's inclusive lower bound** — and it is scoped to keys
  carrying an `@<range>` suffix: the plain pins (`react-dom`, `postcss`, `@expo/dom-webview`) have no
  key half and are out of scope by design. A key
  whose half cannot be compared (a range with no `<` upper bound, a value with no `>=` lower bound) is
  reported as unparseable rather than skipped, so a malformed pair cannot hide. **Renovate produces
  exactly this mismatch by construction** — its built-in npm manager parses the key as an opaque dep
  name and cannot rewrite it. `scripts/check-override-consistency.mjs` runs on pull requests and fails
  a mismatched pair by name, so a half-remediation cannot merge even though it appears correct. Adding
  a custom Renovate manager does not fix this (the file is already managed; a second manager
  double-manages it) — the guard is the answer.

  **The same gate also owns the value's other end, because Renovate attacks that instead (feature 081
  US5a).** The npm manager reads a keyed override's value as a plain range and "widens" its upper bound
  to admit the newest major: `undici@<6.27.0: '>=6.27.0 <7'` arrives as `'>=6.27.0 <9'`. The floor is
  untouched, so the rule above stays green and no advisory is any closer to closed — what the widening
  does is hand a dependent that resolved into the vulnerable span a *different major* than it declared
  (measured: js-yaml 5 arriving exactly this way). So for every keyed floor, **the value's exclusive
  upper bound (its cap) must be at most `<key major + 1>`**; a tighter cap is fine. **Since feature 117
  every override must be bounded** (an exact version, a caret or tilde range, or `>=A <B`): an uncapped
  keyed floor or `>=X` plain pin fails, as does an `agents/*/pyproject.toml` `override-dependencies`
  entry with no `<` or `==` bound, unless `security/override-cap-exemptions.yaml` lists it with a
  reason, a reviewed date and an owner (an incomplete or stale entry fails too). The gate reads both
  pnpm workspaces and every agent's pyproject. Uncapped floors used to be named and passed; a breaking
  hono major arrived through one in the 2026-12-11 catch-up. Any
  value not written as `>=A` or `>=A <B` (a `<=` cap, a `||` union, a caret) is refused with exit 2:
  the gate cannot say which majors such a cap admits, and guessing is how a widening gets through. The
  companion response is on the Renovate side — `major` updates for `pnpm-workspace.yaml` are disabled
  permanently, so a new major of a transitive is its dependent's decision rather than a security
  override being widened; patch/minor stay enabled because that is the track a genuine floor raise
  arrives on.

  ```mermaid
  flowchart TD
    R["read the overrides map from pnpm-workspace.yaml"] --> P{"key carries an at-range suffix?"}
    P -->|"no: plain pin"| PB{"exact, caret, tilde, or capped?"}
    PB -->|yes| SK["bounded: out of the floor and cap rules"]
    PB -->|no| EX
    P -->|yes| U{"key has a less-than bound, value has an at-least bound, value is a readable form?"}
    U -->|no| E2["exit 2: refused out loud, never skipped"]
    U -->|yes| F{"key upper bound equals value lower bound?"}
    F -->|no| E1A["exit 1: half-bump, failed by name"]
    F -->|yes| C{"value cap at most one major above the key major?"}
    C -->|no| E1B["exit 1: cap widened past its major"]
    C -->|yes| CP{"value carries a cap?"}
    CP -->|yes| OK["exit 0"]
    CP -->|no| EX{"listed in override-cap-exemptions.yaml with reason, reviewed, owner?"}
    EX -->|yes| OK
    EX -->|no| E1C["exit 1: uncapped override"]
  ```

  *The override-consistency gate's decision path: three failure modes on exit 1 (a half-moved floor, a
  widened cap, an uncapped override with no exemption) and one refusal on exit 2 (a half it cannot
  read). Plain pins are outside the floor and cap rules but must still be bounded (feature 117).*

  Three mechanical properties make the guard trustworthy rather than merely present. It is wired into
  `guardrails.yml`'s `naming` job as `--selftest` then scan with **no event guard**, because blocking a
  half-bumped proposal before merge is its entire purpose (contrast the schedule-only expiry check), and
  a guard test asserts both the presence of the step and the absence of an `if:`. Its entry condition is
  an `import.meta`-versus-`process.argv[1]` check so the module's parsers can be imported for reuse —
  `scripts/override-lever.mjs` imports `parseOverrideKey`, `inclusiveLowerBound`,
  `exclusiveUpperBound` and `compareVersions` from it, keeping one definition of how a version is parsed
  and ordered — without the importing process having its whole repo scanned or `process.exit`ed out from
  under it; CLI behaviour is byte-for-byte unchanged, which the file's own tests prove by shelling out.
  And every case is driven through the `--dir` seam against a throwaway `pnpm-workspace.yaml`, so no test
  reads or writes the real one.

  One more trap the same file records: `overrides` live in **`pnpm-workspace.yaml`, not
  `package.json`'s `pnpm` field**, because pnpm 11 stopped reading that field and only warns. That
  warning is a security event, not cosmetics — every override exists to force a vulnerable transitive
  dependency to a patched version, so ignoring them re-admits all of them at once and turns the `sast`
  gate red (or ships the vulnerable versions if the gate's view differs). If a future pnpm bump warns
  about ignored keys, **migrate them**.

- **Remediate, do not re-date.** Deleting or extending an `expiry` converts a time-box into a
  permanent suppression. There are two legitimate exceptions, and both require the evidence written
  into the `justification`: **no published fix exists at all**, and **a fix exists only outside the
  range the package's consumers declare** (step 4's third case in
  [`docs/runbooks/sast-scanning.md`](../../docs/runbooks/sast-scanning.md), and an operator decision
  rather than a reader's).
  Check npm/crates/PyPI before assuming: on feature 057 both "needs an acceptance" advisories turned
  out to have published fixes. The rule that follows from that check: **a fixable High (a patched
  version exists within the consumers' range) must be bumped, never allowlisted** —
  allowlisting a fixable High is the wrong call, and it is the one this file's history shows being
  made. Reach for an entry only when **no** fix is reachable.

  The committed file also records the inverse lesson: **a time-boxed acceptance can be discharged by a
  route its own justification did not anticipate.** The `image-size` entries were written as
  "re-evaluate when `image-size` publishes 2.0.3 AND metro widens its range"; 2.0.3 never shipped, and
  instead a Renovate lockfile-maintenance bump of `metro` dropped `image-size` from the tree entirely,
  so the advisories disappeared with no config change and no human in the loop. The entries were
  re-checked and deleted rather than renewed at expiry. A suppression that matches nothing only shows
  as `UNMATCHED` in a normal run's report-only output (the scheduled run cannot flag it for SAST — see
  above), and deleting it means a regression re-blocks — which
  is the convention this file follows everywhere.

  **An acceptance has a shape: pinned to the exact vulnerable version, short-dated, reachability
  written into the justification.** The pin (`^graphql-scalars@1\.26\.0$`, not `graphql-scalars@.*`)
  means a *different* version re-blocks for a fresh assessment rather than inheriting an acceptance
  written for the old one; the short expiry means it stops suppressing on its own. The two pnpm-audit
  entries in the committed file today are both the **second** exception — a fix exists only outside the
  range the consumers declare — and share the 2026-12-01 expiry: `zod` 3.25.75/3.25.76 (fixed only in
  zod 4, which CopilotKit / ag-ui still exclude) and `graphql-scalars` 1.26.0 (fixed only in 2.0.1,
  outside its dependents' `^1` ranges). Each was renewed once on re-measurement, with the re-check
  written into the entry, and each is a dated holding position, not a fix.

  Earlier acceptances show the ways an entry leaves. `@graphql-tools/utils@11.2.2` (the same second
  exception) was deleted on 2026-10-09 (item #674) when upstream widened its range and a lock refresh
  resolved the patched 12.0.3. The `node-forge` entry was deleted on 2026-11-04 (item #633) once a lock
  refresh moved the tree to the fixed 1.4.2 — keyed to 1.4.0, it had suppressed nothing since. The two
  `braces` entries — root, and one anchored to `tools/openwiki-generator:` because a root `^braces@`
  entry never reaches a `<workspace>:pkg@version` location — were deleted the same day (item #648)
  because GitHub **withdrew** the advisory, not because a fix shipped: braces 3.0.3 is still the latest
  release. The generator's measured behaviour outlives the withdrawal: there `braces` arrives via
  `openwiki > deepagents > micromatch`, deepagents' `glob`/`grep` tools pass the **model's** tool-call
  arguments to micromatch, and a ~40 KB nested-brace pattern aborts the whole process (V8 regexp
  compiler OOM, exit 134). The allowlist's tombstone comment records that, so a wiki run that dies with
  exit 134 has a first place to look. In every case deletion rather than expiry-extension is the
  direction that restores blocking if the vulnerable version returns.

- **…but the `runtime` tag is the AUDIT's scoping, not a reachability finding — do not read it as one
  when writing a justification.** The tag answers "does the whole-workspace `--prod` audit see this
  package", which is a different question from "is the vulnerable code path exercised". The
  `graphql-scalars` acceptance is tagged runtime through `@copilotkit/runtime`, yet its ReDoS is in the
  `GraphQLPhoneNumber` regex, which graphql-js runs only for a value of that scalar type — and the
  shipped dist of the pinned versions imports no such type (measured 2026-10-29). The deleted
  node-forge and root `braces` entries were the same case the other way round: tagged runtime only
  because `expo` lists `@expo/cli` as a production dependency, while the code paths were build/test
  tooling. That reasoning has to be **checked and written into the justification**, because the tag
  alone would have said the opposite — and the generator's `braces` path is the proof that the tag is
  not a verdict either way: it carried the same runtime tag, and there the code path *is* reachable.

- **`mcm-auth-before-authz` firing on a service-layer function is a false positive you must NOT "fix"
  by adding the guard — the correct response is a file-pinned allowlist entry.** The rule's structural
  limit (a guard textually earlier in the same function) means it cannot see authorization performed in
  a wrapper/HOF. Pushing a `requireMcUser` call down into a service-layer reader or writer would
  contradict [role enforcement is a layer](../gotchas/role-enforcement-is-a-layer.md) — the invariant
  that exists precisely to prevent a per-call-site check. The committed entries therefore pin the
  pattern to **specific files** (`backup-snapshot-reader.ts`, `backup-restore-writer.ts`,
  `account-deletion.ts`), each with its residual risk stated rather than implied: a *new* unguarded
  upstream client anywhere else still fails the gate. That pinning is the whole reason a file-scoped
  `locationPattern` is the right shape here, and the entries record which route layer performs the check.

- **`p/secrets` stays off.** `secret-scan.mjs` is the sole owner of credential detection (FR-006), as
  part of the wider [secrets management posture](../invariants/secrets-management.md).
  Do not double-gate with Semgrep's `p/secrets` ruleset. It is absent from
  `security/sast/semgrep.yaml` by design, and Semgrep runs with `--metrics=off
  --disable-version-check` so telemetry stays off by configuration rather than by network policy.

- **A red gate labelled `TRANSPORT/SERVICE ERROR` is a scanner outage, not a finding — re-run it.**
  All four scanners reach a third party over the network: `pip-audit` queries **osv.dev**,
  `cargo-audit` fetches the **RustSec advisory DB**, `pnpm audit` queries the **npm registry**
  advisory endpoint, and Semgrep fetches its community packs from the **Semgrep registry**. Any of them
  can fail for a reason unrelated to this repository. Semgrep joined the retried set in item #1108; on
  a registry 503 or 404 it exits 7 with an empty stderr and the reason only in its `--json` report's
  `errors[]`, so those messages are classified with stderr (a 429/5xx retries, a `HTTP 404` fails at
  once). Since item #449
  `sast-scan.mjs` classifies failures against a narrow `TRANSIENT_SIGNATURES` list (socket errors,
  HTTP 429/50x, DNS failures, git fetch failures) and re-attempts **3 times with exponential backoff
  (2 s, 4 s)** before issuing a verdict. What you see when it fires:
  ```
  [sast-scan] [pip-audit] transient transport/service failure on attempt 1/3 — retrying in 2000ms.
              This is NOT a security finding. Cause: …
  ```
  and when all attempts are exhausted:
  ```
  [pip-audit] TRANSPORT/SERVICE ERROR — the advisory service could not be reached, so this is NOT a
  security finding and nothing was detected in this repository. Failed all 3 attempt(s) over 6.0s of
  backoff and did not recover. Failing closed: a scanner that could not run must never report clean.
  ```
  Three properties are deliberate and must not be simplified away:
  - **Fail-closed is preserved.** After retries are exhausted the job still fails. Item #449 was
    about not failing on the first blip, never about tolerating a scanner that cannot run.
  - **The classification is deliberately narrow, and every signature is anchored.** A finding's own
    title often contains "error", "timeout" or even "Service Unavailable"; only signatures that can
    only originate below the scanner's own logic are listed. The HTTP-status forms require the
    **status code** next to the phrase (item #495) and `Read timed out` requires its terminating
    period (item #499) precisely because the bare forms match advisory titles. An unrecognised
    failure is treated as real and fails immediately — so a genuine red is not delayed by three
    identical tracebacks. `scripts/__tests__/sast-scan-retry.guard.test.mjs` pins both directions.
  - **The mechanism is shared, not copied.** Since item #495 the classifier and retry driver live in
    `scripts/lib/scanner-retry.mjs`, used by both `sast-scan.mjs` and `infra-image-scan.mjs` (Trivy's
    vulnerability-DB fetch). The hard part is the signature list, and a signature learned from one
    scanner's outage is the one the other needs next. That module also owns `readTail`, because
    truncating a scanner's output from the head hides the HTTP status that names the remedy.

  See `docs/runbooks/sast-scanning.md` § "When the gate goes red and NO finding was involved" for
  the full measured incident (run 3328, 2026-09-13) that produced this.

- **cargo-audit is the prebuilt release binary, sha256-pinned (item #1114).**
  `scripts/ci-install-rust-audit.sh` downloads `rustup-init` and the `x86_64-unknown-linux-musl`
  cargo-audit asset, and verifies each against the sha256 its publisher states. It replaced
  `curl sh.rustup.rs | sh` and a per-run `cargo install` compile, together with the apt step for
  `build-essential`/`pkg-config`/`libssl-dev` that existed only for that compile. rustup still installs
  no toolchain, because `rust-toolchain.toml` decides the version. Renovate's managers move only
  `RUSTUP_VERSION`/`CARGO_AUDIT_VERSION`; since feature 117 Renovate also runs
  `node scripts/refresh-pinned-sha256.mjs --write` as a `postUpgradeTasks` step, so the new checksum and
  its `*_SHA256_FOR` arrive in the same branch. The script downloads the release, hashes it, and writes
  the checksum only when it equals what the publisher states (item #1127); otherwise it writes nothing
  and the bump stays red. A hand run is only the fallback. guardrails' `renovate-config` job runs
  `--check` on every PR, re-verifying every pinned sha256 (all seven installers') against its publisher
  and failing on an installer that pins a sha256 without a `PINS` entry.

- **Paths in `locationPattern` must use forward slashes.** Allowlist entries are matched against
  paths normalized to forward slashes so they are portable across the Windows dev host and the Linux
  CI runner. A pattern written with backslashes matches nothing on the runner and passes silently on
  the Windows side — the gate accepts it, but the finding re-blocks in CI.

- **A rule that has gone BLIND produces the same gate output as a remediated one — read `RULES THAT
  COULD NOT RUN`, not just the finding count.** A Semgrep rule that could not execute is recorded in
  `errors[]`, never in `results[]`, so it contributes zero findings. Its allowlist entry lands in
  `UNMATCHED ENTRIES` with wording that implies the code is clean. Measured on `main` 2026-09-06:
  `gha-curl-pipe-shell` (from `p/owasp-top-ten`) re-parses a step's `run:` block as Bash via
  `metavariable-pattern` — but nearly every run-step here is wrapped in the ci-log-step heredoc
  (feature 042), which that sub-parser cannot read. Result: **36 errors, 0 findings**, while six
  `curl … | sh` lines sat in the workflows unexamined.

  `sast-scan.mjs` groups Semgrep's `errors[]` by rule into `scanners[].blindedRules`, and the gate
  prints a `RULES THAT COULD NOT RUN` section listing each blinded rule with its error and file
  counts; any `UNMATCHED` entry whose rule appears there is annotated `↳ this rule could not run`.
  This is advisory and never moves the exit code — these rules error on every run, and a
  gate that goes red on a standing condition stops being read. Attribution has to read the error
  **message** as well as the structured `rule_id`: tail-pinned semgrep 1.169.0 populates `rule_id`
  on an internal matching error but not on a `PartialParsing` one, where the rule name appears only
  in prose — 36 errors versus 3 on the run that prompted the fix. The replacement coverage is
  `mcm-ci-curl-pipe-shell` (item #224, `security/sast/rules/mcm-ci-curl-pipe-shell.yaml`), a
  text-level rule using `pattern-regex` / `pattern-not-regex` — no sub-parser, so the heredoc is
  irrelevant to it. `scripts/__tests__/ci-curl-pipe-shell-rule.guard.test.mjs` fails if anyone
  "improves" it back into a `metavariable-pattern` form.

- **Accepted `curl | sh` installers are named in the rule, not in `allowlist.yaml`.** An allowlist
  entry keys on `path:line`: accepting the six existing lines there is either line-pinned (every edit
  above them re-blocks an unrelated PR) or file-wildcarded (a NEW `curl | sh` in an already-listed
  workflow is suppressed unexamined). The accepted hosts live in `mcm-ci-curl-pipe-shell`'s
  `pattern-not-regex` instead; adding an installer means editing that list with a comment explaining
  why. Currently accepted (`sh.rustup.rs` was dropped in item #1119, when every CI job moved to a verified rustup-init): `astral.sh/uv/<VERSION>/install.sh` (version-pinned path
  only — the unversioned form is deliberately excluded), and `get.maestro.mobile.dev` (no versioned
  endpoint exists; the pin is enforced by `renovate-workflow.guard.test.mjs` instead).

- **On a pull request, only the CHANGED targets are scanned — a rule cannot fire on a file that was
  never handed to Semgrep.** `--scope changed` builds an explicit target list from
  `git diff --name-only` against the PR base, filtered by `isScanTarget()`; the
  `security/sast/.semgrepignore` exclusions are re-applied by hand because an explicit target
  bypasses Semgrep's `--exclude`. A rule's own `paths:` cannot widen what a PR is gated on.

  Two consequences of that construction, both of which look like a clean PR. First, **an empty target
  list is a legitimate no-op, not an error**: with no changed code files, Semgrep is skipped, an empty
  native report is emitted (`skipped: 'no changed code files'`), and SCA still runs full. Second, and
  **if the `git diff` against the base fails, the scan exits 2** (item #1109). It used to warn and
  scan an empty set — a green `sast` job that had examined no code. The CI job fetches the PR base ref
  (`git fetch --no-tags --depth=200 origin "$BASE_REF"`) before the scan because the diff needs the
  ref to exist; locally, a stale or missing `origin/main` now fails loudly — `git fetch origin main`
  and re-run.

- **Workflow YAML was not a scan target on pull requests until item #224.** Before that, workflow
  YAML was absent from that list, so a `curl … | sh` added to a workflow on a PR
  was gated on nothing and first appeared on the post-merge full scan. Both
  `.forgejo/workflows/*.y[a]ml` and `.github/workflows/*.y[a]ml` are now included. The scope was
  widened deliberately — not every `.yml` tree-wide, which would drag compose files, Komodo syncs,
  and the security config tree into a scan against packs written for TS/JS/Python code.

- **Dockerfiles were the same defect a second time, and the response is now a standing blocking
  guard rather than a third comment.** `--scope changed` matches code extensions and the two workflow
  trees; a Dockerfile has **no extension**, so PR #422's new Dockerfile (feature 069's from-source
  object-store image) was handed to nothing, its `guardrails / sast` was a real passing run, and the
  post-merge full scan reddened `main` on `dockerfile.security.missing-user-entrypoint` until an
  accepted-risk entry landed (item #426). Finding, entry and file are **all gone now**: the image set
  `USER 1000:1000` before its `ENTRYPOINT` (feature 070), and feature 080 then deleted the whole
  from-source MinIO build — workflow, Dockerfile, promotion script — in favour of an upstream-pulled
  RustFS image. No `dockerfile.*` entry remains in the allowlist, so a regression re-blocks.
  `DOCKERFILE_PATH_RE` now admits Dockerfile spellings (`Dockerfile`, `Dockerfile.prod`,
  `toolchain.Dockerfile`) without substring-matching `.dockerignore` or prose, and the first-party
  Dockerfiles that remain are all scanned.

  Because that class of bug is invisible from a green gate, the gate itself now reports it:
  `GATE-SCOPE ASYMMETRY (blocking on push, invisible on a pull request)` lists blocking SAST findings
  whose paths are not scan targets, and — unlike every other diagnostic section — **it moves the exit
  code** (its own blocking path, separate from the ordinary "this code is wrong" failure). Four
  properties matter:
  - It counts **suppressed** findings too, not just un-allowlisted ones. The feature 069 object-store
    Dockerfile case was an accepted risk with an allowlist entry, so the gate was green and the
    asymmetry was invisible *because* everything looked fine.
  - It runs only on a `--scope full` report; `generatedAtScope` is therefore **required**, and a
    report missing or carrying an unknown value is a hard `GateError` rather than a silent skip.
  - SCA findings are excluded — the three audit scanners ignore `--scope` entirely and always run over
    the whole lockfile set, so they cannot be scope-asymmetric.
  - The remedy it prints is to widen the changed-scope filter (`CODE_EXT_RE` / `WORKFLOW_PATH_RE` /
    `DOCKERFILE_PATH_RE` in `scripts/sast-scan.mjs`), **not** to add an allowlist entry — an allowlist
    entry is exactly what concealed item #426 for a merge cycle.

  The whole PR-visible surface was then enumerated once, by testing every full-scan finding's path
  against `isScanTarget`. After Dockerfiles were added, **zero blocking findings sit on a file class a
  pull request cannot see**. Two classes remain deliberately invisible and are recorded rather than
  closed: `.json` (e.g. `renovate.json`) and non-workflow `.yaml` (e.g. `pnpm-workspace.yaml`), whose
  findings are all Medium and so report-only on a push too. That residual
  is a **snapshot of today's rule set** — if a pack update promotes one of those rules to ERROR, the
  gap reopens silently and the enumeration method must be re-run.

- **`--test-rules` enforces fixtures; without it they were decoration for months.** The four original
  custom rules shipped with `semgrep --test` fixtures, but `--test-rules` appeared in no workflow, no
  Nx target, and no script until item #224 — so the `ruleid:`/`ok:` annotations had been decoration
  in the tier that decides whether a High blocks a merge. `sast-scan.mjs --test-rules` now runs ahead
  of the scan in the CI `sast` job. It also fails on a rule with **no** fixture — `semgrep --test`
  skips unfixtured rules silently and still prints `N/N ✓` (measured: `4/4 ✓` with five rule files
  present), which is the same false assurance as a blinded rule. A code rule's fixture shares its stem
  as `<rule>.ts` / `<rule>.py`; a YAML rule's fixture must be named `<rule>.test.yml`, because a bare
  `<rule>.yaml` would be loaded as a second rule by `--config security/sast/rules/`. The Semgrep pin
  lives only in `sast-scan.mjs` (Renovate tracks it there), so the workflow step carries no second
  copy to drift.

See [CI/CD pipeline](./ci-cd-pipeline.md) for how the `sast` job sits in the
`guardrails.yml` workflow, [infra-image scanning](../runbooks/infra-image-scanning.md) for the Trivy
allowlist this one shares the expiry mechanism and the retry module with,
[SAST scanning](../runbooks/sast-scanning.md) for the operator triage playbook when `main` goes red on
an advisory you never touched — and for the downgrade gate's full procedure and the 2026-11-01
dev-scope decision — and [Renovate](../runbooks/renovate.md) for the lockfile-refresh
schedule that clears most `OVERRIDE LEVERS` advice. [`security/sast/README.md`](../../security/sast/README.md)
is the full config reference and the home of the custom MCM rule definitions.

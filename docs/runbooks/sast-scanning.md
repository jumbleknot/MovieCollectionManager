# SAST & SCA Static Scanning — Operator Runbook (feature 033)

Keyless, config-as-code Static Application Security Testing (SAST) + Software Composition Analysis
(SCA). Complements DAST ([dast-scanning.md](dast-scanning.md)): where DAST exercises the *running* app,
this scans source and the dependency graph *at rest*. Four scanners → one normalized report → one
blocking `sast` CI gate. Config tree: [security/sast/](../../security/sast/).

| Kind | Scanner | Surface | How |
|---|---|---|---|
| SAST | Semgrep (OSS) | TS/JS tree (BFF + frontend) + Python agent layer | `uvx semgrep@<pin> scan` |
| SCA | cargo audit | Rust deps (root `Cargo.lock`) | `cargo audit --json` |
| SCA | pnpm audit | JS deps — **every committed `pnpm-lock.yaml`**: the root and `tools/openwiki-generator/` (discovered with `git ls-files`) | `pnpm [--dir <ws>] audit --json` (+ `--prod` for scope), per lockfile |
| SCA | pip-audit | Python deps — **all four** surfaces: `agents/movie-assistant`, `mcp-servers/{movie-mcp,spreadsheet-mcp,web-api-mcp}` | audits each **installed venv** (see gotcha) |

## Run it locally

Prereqs (no app stack needed — this is a static scan): Node ≥ 22.13 (the root `engines.node` floor), `uv`/`uvx`, a Rust toolchain with
`cargo-audit` (`cargo install cargo-audit --locked --version 0.23.0`, or the prebuilt binary CI uses —
`scripts/ci-install-rust-audit.sh`, Linux x86_64), pnpm, and **all four Python venvs synced**
(`uv sync` in `agents/movie-assistant` and in each `mcp-servers/*` — pip-audit audits the installed
env, per surface). An unsynced surface **fails** the scan; it is never silently skipped.

> **Adding a Python project?** Register it in `PYTHON_SURFACES` (`scripts/sast-scan.mjs`) and add a
> `uv sync` step to the `sast` job. Any directory holding a tracked `pyproject.toml` — **anywhere in the
> tree**, discovered with `git ls-files` (item #1110; it used to look only under `agents/` and
> `mcp-servers/`) — that is not a registered surface fails the scan by design (feature 068), and so
> does one with no committed `uv.lock`, which pip-audit cannot audit. Neither silently unscanned, nor
> silently auto-included with a runtime/dev classification nobody reviewed.

> **Adding a nested pnpm workspace?** Nothing to register: `pnpm-audit` audits every committed
> `pnpm-lock.yaml` (item #721), and `sast-scan.guard.test.mjs` fails if one is ever left out of the
> audit set. Audit is lockfile-only — the sast job needs no `node_modules` in the nested workspace.
> A nested workspace is audited as `pnpm --dir <ws> audit --json` from the repo root. **Which pnpm runs
> it is the INSTALLED one, not the root pin**: pnpm switches to the `packageManager` of the workspace
> it operates on, a nested workspace (its own `pnpm-workspace.yaml`) declares none, so `--dir` runs it
> on whatever pnpm is on PATH, from any cwd (measured 2026-11-15 on Node 26 with pnpm 12, no corepack). Under corepack the root cwd used to select the
> root pin; it no longer does. CI installs exactly the root pin (`scripts/install-pnpm.sh` in the
> `sast` job), so the audit still runs on it there; on a host, install the pinned pnpm first.
>
> A **root** pnpm finding's location is the bare `pkg@version`; a **nested** workspace's is
> `<workspace>:pkg@version` (`tools/openwiki-generator:braces@3.0.3`). So a root entry anchored at
> `^braces@` never covers the same package in the generator's tree — that needs its own entry with its
> own reachability, because the code paths differ. The `OVERRIDE LEVERS` advice is root-only for the
> same reason: the root `pnpm-workspace.yaml`'s overrides do not govern a nested workspace. To
> cross-check a nested finding by hand, run `pnpm --dir <ws> audit` / `pnpm --dir <ws> why <pkg>`.

Since feature 068 a Python finding's location is **project-qualified** —
`mcp-servers/web-api-mcp:click@8.5.0`, not `click@8.5.0` — so an allowlist `locationPattern` can, and
normally should, be anchored to one surface (`^mcp-servers/web-api-mcp:click@.*`). An entry anchored
to a surface that does not exist fails the scan: it could never match, so it would suppress
nothing — a real finding on the intended surface would still block. The failure is there to stop you
believing a suppression is in force when it is not. Drop the leading `^` only when
you deliberately mean the suppression to span every Python surface.

```bash
pnpm nx sast infrastructure-as-code        # or: node scripts/sast-scan.mjs --scope full
node scripts/check-sast-findings.mjs       # the gate (exit 0 pass / 1 fail / 2 bad input)
```

Reports land in `security/sast/reports/` (gitignored): `findings.json` (gate input), `findings.sarif`,
`summary.txt`, and `<scanner>-native.json`. A full local run is ~2–6 min (pip-audit's OSV lookups are
the long pole).

Scope flags: `--scope full` (default, whole tree) vs `--scope changed --base <ref>` (Semgrep scans only
files changed vs `<ref>`; **SCA always runs full**). If `git diff <ref>...HEAD` fails — a stale or
missing `origin/main` locally — the scan **exits 2** rather than scanning an empty set and reporting it
clean (item #1109); `git fetch origin main` and re-run. `--only <scanner,...>` restricts scanners for local
iteration. `--emit-allowlist` writes `reports/allowlist.proposed.yaml` (baseline-seeding aid).

## The CI gate

The blocking **`sast`** job in [.forgejo/workflows/guardrails.yml](../../.forgejo/workflows/guardrails.yml)
runs on every pull request and on every push to `main` (the `push:` trigger is branch-scoped; the
required contexts come from `pull_request`, auto-covered by the `guardrails*` branch-protection glob). Keyless — no scanner uses a
`${{ secrets }}` value (the only one in the job is the shared failure-digest step's). Steps: install uv + rustup and the prebuilt cargo-audit (`scripts/ci-install-rust-audit.sh`) + `pnpm install` + `uv sync` each of the
four Python venvs → `check-sast-findings.mjs --selftest` → `sast-scan.mjs --test-rules` → `sast-scan.mjs` (`--scope changed` on PRs, `--scope full`
on push; **SCA always full**) → `check-sast-findings.mjs` (the gate) → on PRs,
`check-dependency-downgrade.mjs` (the downgrade gate, below) → upload the `sast-report` artifact
(always, for triage). **No `paths:` filter** — a newly-published advisory can hit an unchanged dep, so
SCA must run regardless of what changed (FR-013).

Forgejo exposes no per-step logs through its API; if the `sast` job fails, read its failure digest
(`node scripts/ci-status.mjs failure --pr <n> --job sast`, or `--sha <sha>` after a push) — every step
is wrapped in `scripts/ci-log-step.sh`, so the digest names the failing step and carries its output
tail. The `sast-report` artifact (`findings.json` + `summary.txt`) is reachable from the web UI only.

### The downgrade gate — a PR must not move a package INTO an advisory, in any scope (item #776)

`check-dependency-downgrade.mjs --base origin/<base>` runs on pull requests only, after the scan. For each
committed pnpm lockfile it reads the pnpm-audit advisories the scan already fetched
(`security/sast/reports/pnpm-audit-native.json`) and the base lockfile from git, and fails when:

- a package was resolved at the base, and **none** of its base versions is inside an advisory's
  `vulnerable_versions` range; and
- the head resolves a version that **is** inside that range.

It ignores scope on purpose. The measured case: `nx@23.3.0` pins `undici: 7.29.0` exactly, so the nx 23
bump re-resolved undici 7.29.1 → 7.29.0, back into ten advisories (2 High). All ten were `pnpm-audit/dev`,
the gate above stayed green, and the bump was caught only by reading the lockfile by hand (#774, which
added the `undici@>=7.0.0 <7.29.1` floor in `pnpm-workspace.yaml`). Removing that floor today re-resolves
7.30.1 → 7.29.0, and this gate fails, naming 18 advisories (6 High). That mutation was run on 2026-11-01.

Two things are deliberately **not** regressions. A package that was already exposed at the base belongs
to the gate above and its allowlist. A package that is new to the lockfile is an ordinary finding, not a
change *from* anything. An unexpired allowlist entry for the exact `id` + location accepts a regression
too: it is the same loader and matcher as the main gate, so accepting a version is one decision, not two.
To clear a red: restore the clean resolution (usually a pnpm override floor, as #774 did), or allowlist it
with an operator's approval. The gate fails closed: a missing native report, or a vulnerable range it cannot
parse, is a failure, never a pass.

### Decision (2026-11-01, item #776): dev-scope High/Critical stays non-blocking

Should a dev-scope High/Critical in a package that runs in a **credentialed** CI job (nx holds the
remote-cache token, for example) block like a runtime one? **No. The dev/runtime split stays as it is.**

- **The failure that motivated the question is now gated directly.** What went wrong on #774 was a
  change that made the dev tree *worse*, and the downgrade gate blocks exactly that, in every scope.
- **Blocking standing dev advisories would block PRs that changed nothing.** A newly published advisory
  in build tooling would turn every PR red until someone allowlisted it. That is the advisory-churn shape
  in "When `main` goes red on SAST you didn't change" below, multiplied across the whole dev tree. Most of
  those packages have no patched release either (braces, for one), so the allowlist would grow with
  entries that carry no decision.
- **"Runs in a credentialed job" is not something the scan can see.** The audit knows dev from runtime.
  It does not know which jobs a package executes in, or which secrets those jobs hold. A rule keyed on it
  would need a hand-kept package list, which goes stale silently.

Revisit if a dev-scope advisory with a credential-exfiltration impact lands on a package that CI runs
with secrets. Handle that case by its own triage (a pnpm override, or removing the secret from that job),
not by flipping the whole tier.

## Triage / allowlist

The gate fails on any **blocking** finding (High/Critical that is SAST, or **runtime-scope** SCA) not in
[security/sast/allowlist.yaml](../../security/sast/allowlist.yaml). Medium/Low and **dev-scope** SCA are
warnings and never fail. To resolve a blocking finding: **fix it**, or triage it into the allowlist with
all required fields (`scanner`, `id`, `locationPattern` regex, `justification`, `addedBy`; optional
`expiry`). Suppression is gate-only — the finding stays visible in reports (FR-010). Full field rules,
expiry semantics, and baseline-seeding steps are in
[security/sast/README.md](../../security/sast/README.md#triage--allowlist-workflow).

## When the gate goes red and NO finding was involved (a scanner outage)

Three of the four scanners reach a **third party over the network** on the required gate's critical path:
`pip-audit` queries **osv.dev**, `cargo-audit` git-fetches the **RustSec advisory DB**, and `pnpm audit`
queries the **npm registry**'s advisory endpoint. Any of them can fail for a reason that has nothing to do
with this repository.

**Measured 2026-09-13, run 3328** (PR #444, the scheduled `openwiki-maintenance` PR) — `guardrails / sast`,
a **required** context, went red on:

```
[sast-scan] FAILED fast: [pip-audit] agents/movie-assistant produced non-JSON output:
  File ".../pip_audit/_service/osv.py", line 79, in query
    raise ServiceError from http_error
pip_audit._service.interface.ServiceError
```

The scan had otherwise **completed clean** — `scope=changed findings=16 blocking=0`, semgrep 0,
cargo-audit 0. osv.dev answered 200 minutes later, and the identical path passed on PRs #443 and #445 the
same day.

**Since item #449 these are bounded-retried — and since item #1108, so is Semgrep**, whose community
packs are fetched from the Semgrep registry at scan time. Semgrep needed one extra step: on a registry
503 or 404 it exits 7 with an **empty stderr** and writes the reason only into its `--json` report's
`errors[]` (measured, semgrep 1.185.0), so `sast-scan.mjs` classifies those messages together with
stderr. A 429/5xx is retried; a `HTTP 404` (a misspelled or withdrawn pack) fails at once. The classifier and retry driver live in
`scripts/lib/scanner-retry.mjs` — **shared** with `infra-image-scan.mjs` since item #495, which needed
the same thing for Trivy's vulnerability-DB fetch. It was extracted rather than copied on purpose: the
hard part is the `TRANSIENT_SIGNATURES` list, and a signature learned from one scanner's outage is
exactly the one the other needs next. A failure is classified transport/service against that list and
re-attempted **3 times with exponential backoff** (2s, 4s) before a verdict is given. What you will see in the job log when it fires:

```
[sast-scan] [pip-audit] transient transport/service failure on attempt 1/3 — retrying in 2000ms.
            This is NOT a security finding. Cause: …
```

and, if it never recovers, a verdict that says which kind of failure it was:

```
[pip-audit] TRANSPORT/SERVICE ERROR — the advisory service could not be reached, so this is NOT a
security finding and nothing was detected in this repository. Retried 3 time(s) over 6.0s and it did
not recover. Failing closed: a scanner that could not run must never report clean.
```

Two properties are deliberate and must not be "simplified" away:

- **Fail-closed is preserved.** After the retries are exhausted the job still fails. Item #449 was about
  not failing on the first blip, never about tolerating a scanner that cannot run.
- **The classification is narrow.** A finding's own title routinely contains "error" or "timeout", and a
  real fault (an unsynced venv, an unparseable lockfile, a panic) is **not** retried — it fails on the
  first attempt, so a genuine red is not delayed by the whole backoff budget behind three identical
  tracebacks. `scripts/__tests__/sast-scan-retry.guard.test.mjs` pins both directions.
- **The HTTP-status signatures require the status CODE, not just the phrase** (tightened by item #495).
  `Service Unavailable`, `Bad Gateway` and `Too Many Requests` also occur in advisory TITLES — the
  bare forms matched `net/http: HTTP/2 server does not limit Service Unavailable responses`, which
  would have retried a finding three times and then reported it anyway. Every failure #449 measured
  carries the code, so the anchor costs no coverage.

So: a red gate whose output says **TRANSPORT/SERVICE ERROR** is an outage that survived three attempts —
re-run it. A red gate listing findings is the section below.

## When `main` goes red on SAST you didn't change (advisory churn)

The SCA half runs **full every time** (a new advisory hits an *unchanged* dep — never path-gated,
FR-013), so the gate legitimately fails on freshly-published advisories against deps you never
touched. This is the gate working, not a defect — and it recurs. The playbook (used 2026-07-21, when
`main` went red four separate ways in one afternoon: brace-expansion, js-yaml, shell-quote, axios):

1. **Read the blockers self-serve** — don't hunt the runner logs:
   ```bash
   node scripts/ci-status.mjs failure --sha "$(git rev-parse origin/main)" --job sast   # or --pr N
   ```
   The digest names the failing step (`sast-gate`) and lists `Blocking (un-allowlisted): N` with each
   `[scanner] Sev ADVISORY — pkg@version`.

2. **Confirm each blocker is genuinely runtime.** Only **runtime-scope** SCA High/Critical blocks;
   dev/build-only deps are warnings. The gate is authoritative here — it derives scope from
   `pnpm audit --prod` across **all workspace packages**, so trust the digest's tag (`[pnpm-audit]`
   runtime vs `[pnpm-audit/dev]`). To cross-check by hand, you MUST go recursive:
   ```bash
   pnpm why <pkg> --prod -r   # -r spans the workspace; a runtime path shows e.g. `mcm-app (dependencies)`
   ```
   > ⚠️ **`pnpm why <pkg> --prod` WITHOUT `-r` runs at the repo ROOT only** and prints nothing for a
   > dep that's runtime-reachable via a *sub-package* (e.g. `mcm-app > @copilotkit/runtime >
   > @modelcontextprotocol/sdk > ajv > fast-uri`). That empty output is NOT "dev-only" — it's the
   > wrong scope. (This exact mistake wrongly accused the gate of a bug 2026-07-21; the gate was
   > right.) When in doubt, `pnpm audit --prod` is what the gate itself uses.

3. **Sweep for ALL runtime Highs at once — don't whack-a-mole.** More advisories may have landed than
   the one that happened to fail first (this cost three CI rounds before I swept):
   ```bash
   pnpm audit --json | node -e "…filter High/Critical…"   # then pnpm why --prod each to split runtime/dev
   ```

4. **Fix vs allowlist — but FIRST read the `OVERRIDE LEVERS` section, because the answer may not be a
   floor at all.** Since feature 058 the gate prints, for any finding whose package already carries an
   override:

   ```
   OVERRIDE LEVERS (advisory — does not affect this gate's result)
     Already permitted by an existing override — REFRESH THE LOCKFILE:
       • hono 4.12.29 — the override `>=4.12.25` ALREADY PERMITS 4.12.34; the lockfile is what pins
         4.12.29. The override needs no edit — refresh the lockfile: `pnpm update hono --lockfile-only`.
   ```

   > **This distinction cost ten days of red once already.** `fast-uri`'s override `>=3.1.4 <4`
   > already permitted the published fix 3.1.5; the *lockfile* pinned 3.1.4. The fix predated the
   > advisory by three days. A four-week allowlist acceptance was written for something
   > `pnpm update fast-uri --lockfile-only` would have cleared, because the gate named the vulnerable
   > version and the fixed version but not **which lever** to pull. `nanoid` repeated it eight days
   > later and reddened `main`. If the section says *refresh the lockfile*, editing the override is
   > wasted work — the range is already correct.
   >
   > It is **advisory only** and never changes the exit code, and it prints for **non-blocking**
   > findings too. That is the point: a finding in this state is cheap to clear *before* its severity
   > promotes it into a merge blocker. Renovate's scheduled `lockFileMaintenance` (also feature 058)
   > now clears most of them weekly without anyone reading this.

   Only when the section says **raise the floor** — or says nothing, because there is no override yet —
   does the rest of this step apply. A **fixable** High (a patched version exists) MUST be bumped, not
   allowlisted — allowlisting a fixable High is the wrong call. For a transitive dep, add an entry
   under `overrides:` in **`pnpm-workspace.yaml`** (not `package.json`: the pnpm 10.33 → 11 bump silently
   dropped every override left there — see the comment above `overrides:` in that file) in the existing
   `pkg@<vuln: '>=fixed'` form, **pinned within the major** so nothing jumps a version:
   ```yaml
   # pnpm-workspace.yaml → overrides  (matches the form used for form-data/brace-expansion/axios)
   overrides:
     brace-expansion@<5.0.9: '>=5.0.9'
     axios@>=1.15.2 <1.18.0: '>=1.18.0 <2'
   ```
   Then `pnpm install`, and re-verify `pnpm audit` reports zero High for the package. Only when **no**
   fix exists yet is a justified allowlist entry (with `expiry` for an imminent bump) correct.

   **The third case — a fix exists, but only outside the range its consumers declare.** Before
   writing an override, check what every package on the advisory's path asks for:
   `npm view <consumer>@latest dependencies.<pkg>` (the paths are in `pnpm audit --json` → `advisories.<id>.findings[].paths`).
   If even the consumers' **latest** releases still declare a range that excludes the patched version
   (the case on 2026-10-06: `@graphql-tools/utils` was fixed only in 12.0.1, while `graphql-yoga` and
   `@graphql-yoga/plugin-defer-stream` then required `^11.2.0`), the "pinned within the major" override
   above is impossible — the only bump forces a major the consumer does not support. This is **not**
   "fixable" in the sense of this step, and it is **never** decided by the reader alone: stop and put
   both options to the operator.
   - **(a) Cross-major override** — `pkg@<fixed: '>=fixed <next-major'` in `pnpm-workspace.yaml`,
     accepted only with the full required set green, including `app-e2e` when the consumer is on the
     app's runtime path.
   - **(b) Time-boxed acceptance** — an allowlist entry that says *"no fix within the range its
     consumers declare"* (not "no fix exists"), with the **reachability evidence written into the
     justification** (which consumer, which entry point, and why the vulnerable function is or is not
     on a request path — checked in the installed package, not assumed), pinned to the **exact**
     vulnerable version, a **short** expiry, and a backlog item whose acceptance criteria delete the
     entry rather than renew it. Worked example, now **closed**: the `@graphql-tools/utils` entry and
     backlog item #674 (operator chose (b), 2026-10-06). It was discharged by the route its item named:
     `graphql-yoga` 5.24.4 and `@graphql-yoga/plugin-defer-stream` 3.24.4 (published 2026-10-08)
     declare `^12.0.3`, lock refresh #695 resolved both, and the entry was **deleted** on 2026-10-09
     rather than left to expire — an entry that matches nothing fails `--check-expiring`, and deleting
     it is what restores blocking if 11.x ever returns. The tombstone comment in
     `security/sast/allowlist.yaml` records it.

5. **Note the local limit.** Semgrep's registry (`semgrep.dev`) may be unreachable from a dev
   environment (see the gotcha below), so the *full* gate is CI-authoritative; `--only pnpm-audit`
   (or the other SCA scanners) confirms the SCA portion locally. Push and let CI confirm.

**Structural fix — no longer just "worth considering" (feature 058, 2026-08-13).** This was a
recurring manual tax and two thirds of it is now automated. Renovate's `lockFileMaintenance` runs in
the Friday window and refreshes the lockfile **within existing ranges**, so a transitive fix an
override already permits is picked up without anyone reading an advisory. Two things to know:

- Its `schedule` key in `renovate.json` looks like a duplicate of the top-level one and **is not** —
  the option carries its own default (`before 4am on monday`) that beats the inherited value, and that
  window intersects neither cron under either DST offset. Delete it as redundant and the refresh is
  enabled and can never fire, silently. `renovate-workflow.guard.test.mjs` fails if it goes.
- These refresh PRs now run `app-e2e` (item #186): a bad transitive floor is a **build-time** break
  that `nx test` passes straight over, so the E2E tier is the only one that catches it.

What remains manual is the case the bot structurally cannot propose: a floor that must **rise** past
its own ceiling. The bot proposes only when the current range fails to satisfy the newest version, so
it will essentially never raise the lower bound of a keyed override — and when it rewrites one it
half-bumps, because it parses `fast-uri@<3.1.5` as an opaque depName and cannot rewrite it.
`check-override-consistency.mjs` fails that by name, which is the accepted cost recorded in
`renovate.json`.

**Advisories are found on main first (feature 117).** Every scheduled Renovate run (03:00 and 15:00
UTC daily, and the Friday window) starts with an `advisory-check` job:
`scripts/dependency-advisory-check.mjs` runs `sast-scan.mjs --scope full --only
cargo-audit,pnpm-audit,pip-audit` and this gate's `evaluate` with this allowlist, so it fails on
exactly what would fail the next lockfile-touching PR. It posts the commit status
`dependency-advisories` (success, failure, or error for "unable to check") on the commit it scanned,
and files one backlog item per blocking advisory ID (`type/bug`, `priority/p1`, titled
`Dependency advisory <ID> in <package> (<ecosystem>)`), unless an open item already carries the ID.
The status is never a required check, so it blocks nothing; Renovate's own job runs whatever it
concludes. Triage an item exactly as a red `sast` job: fix on main, or accept with a time-boxed entry.

## Non-obvious gotchas

- **pip-audit audits the INSTALLED venv, not a requirements file.** `pip-audit -r <requirements>`
  resolves the file in an ephemeral venv (downloads the whole 179-pkg graph, chokes on yanked versions —
  hangs >11 min). The orchestrator instead runs `uv run --no-sync --with pip-audit==<PIP_AUDIT_PIN> pip-audit -s osv`
  against the synced venv (~50 s) and intersects findings with the `uv export` dep-set to drop
  pip-audit's own injected deps. **CI must `uv sync` the agent layer first**, and a developer's venv must
  be synced for a local run.
- **pip-audit itself is pinned; its transitive deps deliberately are not (item #1120).**
  `PIP_AUDIT_PIN` in `scripts/sast-scan.mjs` (Renovate, `pypi`) is injected as `--with
  pip-audit==<pin>`, and before auditing any surface the scan runs `pip-audit --version` through the
  same `--with` and FAILS unless the resolved version equals the pin. It logs
  `[pip-audit] pip-audit <version> (pinned, item #1120)`. Before this, `--with pip-audit` took
  whatever was newest on PyPI every scan, so the tool deciding whether a Python advisory blocks a
  merge changed with nobody choosing it. **Why the transitives float.** `uv run --with` takes no
  lockfile, so pinning them would mean a hand-kept constraints file with no Renovate manager to keep
  it current. Worse, the one transitive that has bitten (`platformdirs`, below) changed *on purpose*,
  as a security hardening, and pinning it back would undo that. A transitive change shows up as a
  loud scan failure, as that one did, rather than as a different verdict from the same pip-audit.
  Revisit if a transitive is ever shown to change findings.
- **pip-audit gets its own `--cache-dir`, a `mkdtemp` (0700) directory per scan.** pip-audit's
  transitives are unpinned (see above), so they move under us: `platformdirs` 4.14.8 (2026-11-20) refuses a user cache
  dir whose nearest existing ancestor is writable by another user, and in the CI container that is
  `/root/.cache`. Every scan failed with `PermissionError: /root/.cache, writable by another user`,
  reported as `produced non-JSON output`. The flag keeps pip-audit away from platformdirs altogether.
  Do not pin `platformdirs` back instead; that would undo a hardening fix to keep a shared cache.
- **pip-audit repeats vulnerabilities; the normalizer keeps each once (item #1117).** Measured with
  pip-audit 2.10.1 (`-s osv`): `jinja2 3.1.2` came back with 10 `vulns[]` entries for 5 ids, `werkzeug
  2.2.2` with 20 for 11 — every entry verbatim twice. `normalizePipAudit` keys a finding by (package,
  version, advisory id). Ids that are each other's *aliases* (`PYSEC-2026-1860` / `PYSEC-2026-3417`
  for one werkzeug advisory) are deliberately **not** merged: a suppression matches an exact `id`, and
  folding one into the other would silently change which id it must name.
- **Keyless & fail-CLOSED (R7).** All rule/advisory data is fetched anonymously at scan time (Semgrep
  registry, RustSec DB, npm advisories, OSV/PyPI). If any fetch fails, that scanner **fails fast**
  (exit 1, `scanners[].error` recorded) rather than reporting a false clean. Residual: an upstream
  outage blocks the gate — re-run when it recovers. No secret is ever required.
- **Semgrep needs `semgrep.dev`, and a local green is worthless until you have CONFIRMED it is
  reachable (047, item #222).** Semgrep resolves the five `p/*` community packs in
  `security/sast/semgrep.yaml` from its public registry **at scan time**, so with that host blocked
  it fails closed (per the point above) and `security/sast/reports/findings.json` ends up **empty**
  — the reason recorded in `scanners[].error`, which is easy to miss. `check-sast-findings.mjs` then
  exits 0 on zero findings: a green that proves nothing about the code and nothing about a new
  allowlist entry. That was the standing state of every dev container from 047 until the host was
  added to `.devcontainer/egress-allowlist.json` on 2026-08-22.
- **…and adding it to the canonical list is only HALF the change.** Egress is enforced in two
  layers, and only one of them reads the committed file on its own: the in-VM iptables half
  re-applies from `init-firewall.sh`, while the **host-side sandbox policy is scoped per sandbox**
  and does not pick up a new destination until an operator re-applies it
  (`sbx policy allow network semgrep.dev --sandbox <name>` — see
  [devcontainer-sandbox.md](devcontainer-sandbox.md#4-egress-allowlist)). So the committed entry
  does not tell you which world you are in. One command does:

  ```bash
  curl -sS -o /dev/null -w '%{http_code}\n' https://semgrep.dev/   # DNS failure / 000 => still vacuous
  node scripts/sast-scan.mjs --scope full --only semgrep           # exit 1 + "[semgrep] TRANSPORT/SERVICE ERROR" after 3 attempts => unreachable (exit 2 = bad arguments)
  ```

  A Semgrep result you did not sanity-check this way is the same green either way, which is the
  whole trap.
- **Check the finding COUNT, not the exit code.** A report with 0 findings and a report with no
  *blocking* findings print the same green. This is the general form of the trap above and it
  outlives the allowlist fix — an upstream registry outage reproduces it exactly.
- **When Semgrep is unreachable for any reason, "the tier cannot run here" is still the wrong
  conclusion — `--only` gets you the SCA half (2026-08-13).** The vacuous pass is a fact about
  **Semgrep**, not about the gate. `pnpm-audit`, `cargo-audit` and `pip-audit` resolve their
  advisory data from sources the egress allowlist already permits, so the whole SCA half runs to
  completion regardless:

  ```bash
  node scripts/sast-scan.mjs --scope full --only pnpm-audit   # 55 findings, 2 blocking — a real report
  node scripts/check-sast-findings.mjs
  ```

  This matters because every dependency-floor remediation is an SCA finding, and those are exactly
  the changes you want to verify before pushing. Measured on feature 057: the full-scope run
  fail-closed on Semgrep and left a 0-finding report the gate passed vacuously, while `--only
  pnpm-audit` proved both target advisories were genuinely suppressed beforehand and genuinely gone
  afterwards.
- **An override floor has TWO halves and both must move.** Entries in `pnpm-workspace.yaml`'s
  `overrides:` map are a range keyed on a range — `fast-uri@<3.1.5: '>=3.1.5 <4'` — where the key
  names the vulnerable span excluded and the value the patched floor forced. Raise the value alone
  and you get an override that reads as remediated while no longer excluding the version its own key
  names. `scripts/check-override-consistency.mjs` enforces `key's exclusive upper bound == value's
  inclusive lower bound` on every pull request, scoped to keys carrying an `@<range>` suffix (the
  plain pins `react-dom`, `postcss`, `@expo/dom-webview` have no key half and are out of that rule).
  Renovate produces exactly this mismatch when it proposes a floor raise, so expect bot PRs against
  this map to need their key half fixed by hand.
- **Every override is bounded, or exempted with a reason (feature 117).** The same gate fails any
  override that admits every future major: a keyed floor or a plain pin written `>=X` with no `<` cap,
  or an `agents/*/pyproject.toml` `[tool.uv] override-dependencies` entry with no `<` or `==` bound.
  Bounded means an exact version, a caret or tilde range, or `>=A <B`. It reads every override
  location: both pnpm workspaces (the root and `tools/openwiki-generator/`) and each agent's
  pyproject (`constraint-dependencies` only narrow, so they are not overrides). Uncapped floors used to
  be named and passed; the 2026-12-11 catch-up took a breaking major (hono 5) through exactly such an
  override. Cap a new override below its next major, and check that the lockfile resolution does not
  move: pnpm and uv record overrides inside their lockfiles, so only those recorded lines change. When
  one genuinely cannot be capped, list its `location` and `key` in `security/override-cap-exemptions.yaml`
  with a `reason`, a `reviewed` ISO date and an `owner`. The gate fails an incomplete entry, and a stale
  one (no uncapped override carries that key any more). `frontend/mcm-app/package.json` once carried
  an npm-style `overrides` block; pnpm reads overrides only from the workspace root, so it was inert
  and was removed.
- **Remediate, do not re-date.** Deleting or extending an `expiry` is how a time-box becomes
  permanent. The legitimate exceptions — no published fix exists, or a fix exists only outside the
  range its consumers declare (step 4's third case, operator-approved) — require the evidence written into
  the justification (the `image-size` pair was the example until the dependency left the tree and its
  entries were deleted). Check npm before assuming: on
  feature 057 both "needs an acceptance" advisories turned out to have published fixes.
- **You now get 14 days' notice before an expiry blocks anything.** Both gates report `EXPIRING
  SOON` / `EXPIRED` / `UNMATCHED ENTRIES` on a normal run **without changing their exit code**, and
  `--check-expiring` runs twice weekly — Tuesday and Friday 04:00 UTC — in `infra-image-scan`
  (schedule-only, never on a pull request) and
  fails on an expiring or expired entry. For the **SAST** allowlist it cannot fail on an unmatched
  one: that job produces no SAST report, so unmatched detection is skipped there (the script says
  so in its log). The window is `WARNING_WINDOW_DAYS` in `scripts/allowlist-expiry.mjs`,
  the single definition both gates import. `UNMATCHED ENTRIES` is the one to read closely: it catches
  the measured trap where an entry keyed on an exact advisory id **does not expire, it just quietly
  matches nothing** once a scanner switches identifier namespace (pip-audit moving from CVE ids to
  PYSEC aliases) — and for SAST you only see it in a normal gate run's report-only output, never
  as a weekly failure. Full detail in [`security/sast/README.md`](../../security/sast/README.md).
- **A rule that has gone BLIND produces the same output as a remediated one — check the error count,
  not the finding count.** A Semgrep rule it could not RUN is reported in the native output's
  `errors[]`, never in `results[]`, so it contributes zero findings and its allowlist entry lands in
  `UNMATCHED ENTRIES` reading as "remediated already". Measured on `main` 2026-09-06:
  `gha-curl-pipe-shell` (from `p/owasp-top-ten`) re-parses a step's `run:` block as Bash, cannot read
  the ci-log-step heredoc that wraps nearly every run-step here, and produced **36 errors and 0
  findings** while six `curl … | sh` lines sat in the workflows. The gate now names this itself:
  `RULES THAT COULD NOT RUN` lists each rule with its error and file counts, and any `UNMATCHED`
  entry it explains is annotated `↳ this rule could not run`. Both are advisory and never move the
  exit code — these rules error on every run, and a gate that goes red on a standing condition stops
  being read. Coverage for that pattern is restored by the text-level custom rule
  `mcm-ci-curl-pipe-shell`; its accepted, pinned installer URLs live in the rule, not the allowlist.
- **On a pull request, only the CHANGED targets are scanned — a rule cannot fire on a file that was
  never handed to Semgrep.** `--scope changed` (the PR path) builds an explicit target list, so the
  extension filter in `isScanTarget()`, not the rule's own `paths:`, decides what a PR is gated on.
  Workflow YAML was absent from that list until item #224, which meant a `curl … | sh` added to a
  workflow was gated on nothing and first appeared on the post-merge full scan. Both workflow trees
  are now included; everything else non-code stays out deliberately.
- **`node scripts/sast-scan.mjs --test-rules` proves the custom rules before you trust a scan.** It
  runs `semgrep --test` over `security/sast/rules/` and fails if any rule lacks a fixture — that
  second check matters because `semgrep --test` SKIPS an unfixtured rule and still prints `N/N ✓`
  (measured: `4/4 ✓ All tests passed` with five rule files present). The Semgrep pin lives only in
  `sast-scan.mjs`, so the workflow step carries no second copy to drift.
- **`p/secrets` stays OFF** — `secret-scan.mjs` owns credential detection (FR-006). Do not double-gate.
- **Rust code is out of Semgrep scope** — clippy (`pnpm nx lint mc-service`) covers Rust patterns;
  cargo-audit covers only Rust *deps*. Consequently `mcm-no-jwt-payload-tracing` enforces the no-JWT-
  logging invariant on TS/JS + Python only; the mc-service (Rust) residual stays with clippy + review.
- **cargo-audit is the PREBUILT release binary, not a per-run compile (item #1114).**
  `scripts/ci-install-rust-audit.sh` downloads a `rustup-init` and the `x86_64-unknown-linux-musl`
  cargo-audit asset and verifies each against the sha256 its publisher states (rustup's
  `rustup-init.sha256`; the GitHub release asset's digest). It replaced `curl sh.rustup.rs | sh` plus
  `cargo install cargo-audit`, which compiled for minutes every run behind an apt step for
  `build-essential`/`pkg-config`/`libssl-dev` that existed only for that compile — both are gone.
  rustup still installs **no** toolchain (`--default-toolchain none`): the scan's `cargo tree` installs
  `rust-toolchain.toml`'s. **Bumping either pin:** Renovate moves `RUSTUP_VERSION` /
  `CARGO_AUDIT_VERSION` only; the matching `*_SHA256` and `*_SHA256_FOR` follow in the same branch,
  because Renovate runs `node scripts/refresh-pinned-sha256.mjs --write` itself as a `postUpgradeTasks`
  step (feature 117; item #1127 wrote the script). It downloads the new release, hashes it, and writes
  the checksum only when it equals what the publisher states — a checksum is never re-trusted on the
  download's word. When it cannot, it writes nothing, Renovate flags an artifact error on the PR, and
  the stale `*_SHA256_FOR` keeps the PR red (`renovate-workflow.guard.test.mjs`, and the installer
  itself). A hand run of `--write` on the branch is only the fallback for that case. guardrails'
  `renovate-config` job runs `--check` on every PR, re-verifying every pinned sha256 (all seven
  installers') against its publisher, and failing on a `scripts/` installer that pins a sha256 but has
  no entry in the script's `PINS`.
- **Paths are normalized to forward slashes** so allowlist `locationPattern`s are portable across the
  Windows dev host and the Linux CI runner.

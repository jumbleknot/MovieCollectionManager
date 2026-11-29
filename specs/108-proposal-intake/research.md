# Research: proposal intake (feature 108)

Sources read: BELAY at `cdaf325` (read-only clone; its runbook hand-off section, features 014/016 code, contracts and
tests), and this repository at `c514f05b` / `2b611be1`. Measurements are dated 2026-11-29.

## R1 — What is copied from BELAY, and what is MCM's own

**Decision**: Copy unchanged: the form (`mcp-servers/pdlc/contract/proposal.yaml` → `.forgejo/issue_template/proposal.yaml`),
the six labels, `scripts/lib/stage-trailer.mjs`, `scripts/lib/proposal-marker.mjs`,
`scripts/lib/collect-test-results.mjs`, the three trailer fixtures, and the `stage`/`record-tests` verbs' logic.
Keep the two master files as test fixtures under `scripts/__tests__/fixtures/pdlc-contract/` (MCM has no
`mcp-servers/pdlc/`), each with its BELAY path and commit in a sibling `SOURCE.md`. Write MCM's own: the close and
outcomes scripts (by feature number, `[Full Feature]`, per-job outcomes), the feature-dir resolver, the counter rule,
and the Spec Kit gate's hook registry.

**Rationale**: The form, labels, trailer grammar and stage table are contracts the `pdlc` server enforces; any local
change breaks `check_setup` or the server's parsing. Everything about how MCM's CI and branches are shaped is MCM's.

**Alternatives**: Vendoring BELAY's `backlog.mjs` wholesale — rejected: MCM's has diverged (910 vs 1126 lines, its own
credential and redaction rules); the verbs are ported into it.

## R2 — `status/bot-managed` keeps MCM's values

**Decision**: Spec A3. Measured in BELAY `mcp-servers/pdlc/src/setup-check.mjs:26-34`: `check_setup` requires every
master label name except `status/bot-managed`, compares **names only**, and never reads colour or description. A test
pins MCM's colour and description for that one label and BELAY's for every other.

## R3 — The ready listing keeps today's result for non-proposals

**Decision**: Port BELAY's `selectReadyItems` (`scripts/backlog.mjs:367-402` at `cdaf325`): it adds three hide reasons
(`status/proposal-draft`, `status/spec-in-progress`, `status/in-engineering`) and an `excluded` list; nothing else in
the selection or priority order changes. Trailers are read only for `status/ready-to-plan` survivors (one comments
call each). A test feeds today's fixture backlog with no proposals and asserts identical rows and order (FR-009).

## R4 — `.specify/feature.json` is tracked in MCM; untrack it, and resolve the folder from the branch

**Finding**: Spec Kit gitignores `feature.json` (`.specify/.gitignore:6`), but MCM committed it before that line
existed (first in `8bd0e1d3`), so git still tracks it and every spec commit updates it. A branch published from Claude
Desktop is cut from `main`, whose `feature.json` names the *previous* feature (107 today). BELAY's `feature-dir.mjs`
treats a `feature.json` naming an existing folder as authoritative, so in MCM it would plan the wrong spec.

**Decision**: `git rm --cached .specify/feature.json` (Spec Kit's own intent), and `scripts/feature-dir.mjs` resolves
in the order in [contracts/backlog-cli.md](contracts/backlog-cli.md): environment, then the branch's feature number,
then `feature.json`. The stage hook uses the same resolver.

**Alternatives**: keep it tracked and only change the resolver order — rejected: the tracked file keeps producing a
stale pointer on every branch and a needless diff in every spec commit.

## R5 — Feature numbering: the branch scripts read the last path segment

**Finding**: measured while creating this feature: `create-new-feature-branch.sh` proposed `1130` because
`chore/1129-security-cadence` existed. Both forms reduce a branch name to its last segment
(`create-new-feature-branch.sh:150`, `create-new-feature-branch.ps1:97`) before matching `^\d{3,}-`. MCM routinely
names item branches `<type>/<item>-<slug>` (five of the last merges). Extension files are in no
`.specify/integrations/*.manifest.json`, so the existing gate cannot see an edit to them, or its loss.

**Decision**: [contracts/feature-numbering.md](contracts/feature-numbering.md). When no scope prefix is configured,
names containing `/` are skipped; with a prefix, upstream behaviour is kept. Registered in a new `EXTENSION_EDITS`
list in the gate (marker string), and in the spec-kit runbook.

**Alternatives**: rename item branches (option C, not chosen); configure a `branch_template` (it cannot
express "only unprefixed names").

## R6 — Port BELAY's hook registry into MCM's Spec Kit gate

**Finding**: MCM's `check-speckit-overrides.mjs` (feature 101) checks the tasks-template fork, `LOCAL_EDITS` and
`PROJECT_OWNED`, but not `.specify/extensions.yml`. BELAY's version adds `EXTENSIONS` and `EXTENSION_HOOKS`
(`scripts/check-speckit-overrides.mjs:117-170` at `cdaf325`), with `local: true` for hand-added hooks, because a
`specify extension add` rewrites the file and silently drops them. MCM's `extensions.yml` today has no hand-added hook.

**Decision**: port the registry (MCM can read the YAML with the `yaml` package it already depends on), list every hook
present today plus the three new `mcm` hooks as `local: true`, and add both new skills to `PROJECT_OWNED`.

## R7 — Hook failure does not stop Spec Kit (clarification Q2)

**Decision**: the skill relays `stage`'s exit code; only exit 0 is quiet. Any refusal or forge failure prints the
`⚠ stage not recorded` line with the re-run command and lets the command finish. Two proposals on the Input line is
the one stop. `stage` is idempotent (BELAY: comment first, label second, `already <stage>` on re-run), so a later
re-run is always safe.

## R8 — Close on merge: feature number, PR title suffix, credentials

**Decision**: [contracts/feature-merged.md](contracts/feature-merged.md).
- The spec is found by the branch's leading feature number, not BELAY's `specs/<last branch segment>/`, so a feature's
  several PR branches map to one spec.
- The PR title (from `GET /commits/{sha}/pull`, falling back to the merge subject) decides full vs partial (Q3).
- `forge-pr.mjs open` refuses `[Full Feature]` with unchecked tasks (FR-016b).
- Token order: run token, then `CI_DIGEST_TOKEN` on 401/403 (A4). MCM's runbook (feature 051) says the run token
  cannot write issues; BELAY measured (016 T006, same forge host, later) that it can. The first close on `main`
  shows which; the runbook records the answer.
- `fetch-depth: 2` gives the parent; the counter reads both commits from git objects (no test run).

## R9 — No CI change to what runs (clarification Q4, FR-024a)

**Finding**: app-ci's `affected` job runs `nx affected --base=origin/main --head=HEAD` on push and PR alike
(`app-ci.yml:342`); on `main` HEAD equals `origin/main`, so no Jest or unit pytest runs there. Guardrails and app-ci
cancel older runs on `main` (`cancel-in-progress: true`).

**Decision**: leave it. The `affected` row reads `not run on main: tested in PR #<n>'s checks`. A cancelled run's
outcomes comment, if its step still ran, says the counts may be partial.

## R10 — Outcomes sources, with no new dependency

**Finding** (CI map, 2026-11-29): no runner writes a machine-readable report today. Every step's output is already
teed to `$HOME/mcm-ci-step-logs/<run>/<job>/<name>.log` by `ci-log-step.sh`. Precedents for reading it:
`e2e-failure-set.mjs` (Playwright dot summary), the integration guard's libtest parser, the full mobile suite's TSV.

**Decision**: per [contracts/outcomes.md](contracts/outcomes.md): built-in report flags where the runner has one
(node:test reporter, pytest `--junitxml`, Jest `--json --outputFile`, Playwright `json` reporter beside `dot`),
and the existing step log where it does not (libtest summary lines, the DAST harness's last line, dev-usage's final
summary, a TSV appended by the mobile script after its existing loop). JUnit XML is parsed with a small, tested
reader for the fixed shape pytest writes; no XML dependency.

**Alternatives**: cargo-nextest for JUnit (a new toolchain, rejected); Maestro `--format junit` per attempt (adds
arguments inside a retry loop the guard tests pin; the TSV is one line per flow after the loop).

## R11 — Counting rule

**Decision**: [contracts/counting-rule.md](contracts/counting-rule.md). Measured at `c514f05b`: 54 `it.each` lines, 26
single-line and 28 spanning lines; 20 `test.skip(` lines under the Playwright tree (18 in specs, 2 in helpers), all
conditional skips, all counted today; 47 Maestro flows and 8 sub-flows; 9 Rego `test_` rules in 2 files; 2
`*.test.sh` harnesses. Expected total 6165 → 6231. **Corrected in T050** (2026-11-29): the script, unlike a
line-by-line grep, already counts 19 of the 28 multi-line tables (its `[^)]*` spans lines), so the old method gives
**6184**, not 6165; the new rule gives 6231, with Playwright helpers under the e2e tree following the Playwright rule.

## R12 — The count tasks are emitted only for proposal specs

**Decision**: the tasks-template override gains BELAY's two tasks (`record-tests --point baseline` in Phase 1,
`--point close-out` before Open the PR), inside a block the template's own instructions tell `/speckit-tasks` to keep
only when the spec's Input line has `Proposal #<n>` (A11). The override gate's required markers stay the sweep and the
TDD checkpoint; the count tasks are conditional, so they are not required markers. The **Open the PR** task gains the
`[Partial Feature]` / `[Full Feature]` title rule for proposal specs.

## R13 — No dependency on the `pdlc` server

**Decision**: copy BELAY's `pdlc-independence.guard.test.mjs`, scanning `scripts/*.mjs`, `scripts/lib/`, `.specify/`,
`.claude/skills/`, `.forgejo/issue_template/` and `.forgejo/workflows/` for the server's folder, its tool prefix
`mcp__pdlc__` and an install check. The contract fixtures under `scripts/__tests__/` are data, not the server.

## R14 — Wiki and docs

**Decision**: changed sources with a wiki summary: `docs/runbooks/backlog.md` → `openwiki/runbooks/backlog.md`;
`docs/runbooks/spec-kit.md` → `openwiki/runbooks/spec-kit.md`; `docs/runbooks/ci-diagnostics.md` (token measurement) →
`openwiki/runbooks/ci-diagnostics.md`. `openwiki/process/spec-driven-development.md` is canonical, so it is edited
directly. Each is refreshed in the PR that changes its source (V17).

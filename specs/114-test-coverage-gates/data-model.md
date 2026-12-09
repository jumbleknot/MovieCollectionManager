# Data Model: Test Coverage Gates

Nothing is stored in a database. The entities live in one committed file (the policy), in files that CI jobs write and
pass between themselves (results and manifests), and in published reports (the verdict). The spec's Key Entities
map to them as follows:

| Spec entity | Where it lives |
|---|---|
| Coverage policy, Project, Tier status, Policy decision | `scripts/coverage-policy.json` ([contract](contracts/coverage-policy.md)) |
| Coverage result | `coverage/<project>/<tier>/lcov.info` + `manifest.json`, uploaded as artifact `coverage-<job>` |
| Gated figure, Informational report | computed by `scripts/coverage-gate.mjs`, carried in the verdict |
| Coverage verdict | `coverage-verdict.json` + the PR comment + generic package `mcm-coverage/<head sha>` ([contract](contracts/coverage-check.md)) |

## Coverage policy (`scripts/coverage-policy.json`)

| Field | Type | Rule |
|---|---|---|
| `bars.changedLines` | integer % | `80` (FR-006) |
| `bars.changedLinesShell` | integer % | `50` (FR-007) |
| `raiseDueMargin` | integer points | `2` (FR-016) |
| `aspiration` | integer % | `75`, reported only, never compared (FR-026) |
| `projects` | map name → Project | exactly the seven projects; an unknown or missing name fails the policy guard |
| `decisions` | Policy decision[] | append-only; entries are never edited or removed (guard compares with merge-base) |

### Project

| Field | Type | Rule |
|---|---|---|
| `root` | repo path | must match a project root in Nx; must be matched by app-ci's `changes.app` filter (FR-021 guard) |
| `measured` | glob[] | files whose lines are measured (e.g. `src/**/*.{ts,tsx}`) |
| `exclude` | glob[] | test files, mocks, type declarations, generated code (FR-022); the tool configs must agree (guard) |
| `shell` | glob[] | may be empty (FR-023); a shell file stays measured (FR-024) |
| `tiers` | map tier → `gated` \| `informational` \| `not-measured` | tier names: `unit`, `integration`, `golden`, `integration-live`, `e2e-web-gate` |
| `floor` | integer % \| `null` | projects without a shell split; `null` fails the check (FR-019) |
| `floors.nonShell`, `floors.shell` | integer % \| `null` | mcm-app only (FR-011); exactly one of `floor` / `floors` is present |
| `touchedBy` | glob[] | optional extra paths that count as touching the project (mc-service: `Cargo.lock`, `**/Cargo.toml`, `rust-toolchain.toml`) |

Initial tier statuses (spec scope table):

| Project | unit | integration | golden | integration-live | e2e-web-gate |
|---|---|---|---|---|---|
| mcm-app | gated | gated | — | — | informational |
| design-system | gated | — | — | — | — |
| mc-service | gated | gated | — | — | — |
| movie-assistant | gated | — | gated | informational | — |
| movie-mcp, spreadsheet-mcp, web-api-mcp | gated | gated | — | — | — |

### Policy decision

| Field | Type | Rule |
|---|---|---|
| `date` | ISO date | |
| `by` | string | role and name, e.g. `Architect (jumbleknot)` |
| `project` | project name | must exist |
| `field` | `floor` \| `floors.shell` \| `floors.nonShell` \| `tiers.<tier>` \| `initial-floor` | what changed |
| `from`, `to` | number \| status | must equal the base and head values of that field |
| `reason` | non-empty string | FR-004, FR-014, FR-018 |

**Validation against the merge-base** (the check, R8): for every project, if head `floor` < base `floor`, or a tier status
differs from base, a decision added in this PR with matching `project`/`field`/`from`/`to` is required. At bootstrap (base
has no policy file) every floor below its FR-014 lower bound needs an `initial-floor` decision.

## Coverage result (one project × one tier × one commit)

`coverage/<project>/<tier>/lcov.info` — LCOV, `SF:` repo-relative, filtered to the project's `measured` minus `exclude`.

`coverage/<project>/<tier>/manifest.json`:

| Field | Type | Rule |
|---|---|---|
| `project`, `tier` | string | must match the policy. **No `sha` field**: a remote-cache hit legitimately restores a result produced on an earlier commit with identical inputs; staleness across runs is impossible because results reach the check only as artifacts of the same CI run |
| `outcome` | `passed` \| `failed` \| `errored` | from the test command's exit and report |
| `suites` | `{total, runtimeErrors}` | Jest only; `runtimeErrors > 0` ⇒ treated as `errored` (R13) |
| `tool` | string + version | e.g. `jest-istanbul 30.x`, `coverage.py 7.x`, `cargo-llvm-cov 0.6.x`, `mcr 2.x` |
| `source` | `in-process` \| `container` | mcm-app integration has one manifest per half (`integration` and `integration-container`), both mapped to tier `integration` |
| `flaky` | integer | informational tiers only (edge case: "run with failures") |

State per (project, tier) as seen by the check: `present-passed` → usable; `present-failed`/`errored` → project fails
("tests failed in <tier>"); `absent` or unreadable → project fails ("no coverage result from <tier>") if the tier is gated
and the project is judged; shown "not measured: <reason>" if informational.

## Derived figures (computed, never stored by hand)

- **Line set** of a tier: `{(file, line) : DA present}`; **hit set**: `{(file, line) : DA hits > 0}`.
- **Gated figure** = |∪ hit sets of gated tiers| / |∪ line sets of gated tiers|, computed separately for shell and non-shell files; mc-service
  lines after the first `#[cfg(test)] mod` in a file are removed first (R5).
- **Informational figure** = same over the informational tier alone; **combined** = over gated ∪ informational.
- **Changed executable lines** = changed lines (R7 diff) ∩ gated line set, minus JS/TS blank/comment-only lines.
- **Changed-lines share** = |changed ∩ gated hit set| / |changed executable|; no changed executable lines ⇒ pass (FR-009).

## Coverage verdict (`coverage-verdict.json`)

| Field | Type |
|---|---|
| `sha`, `base` | 40-hex |
| `result` | `pass` \| `fail` |
| `projects[]` | `{name, judged: both\|floor-only\|not-affected, gated: {nonShell, shell?, byTier}, floor(s), changedLines: {nonShell, shell, uncovered: [{file, line}]}, raiseDue?, informational?: {tier, figure, combined, state, reason?}, failures: [{gate, message}]}` |
| `policyErrors[]` | unexplained floor lowering / tier change, unknown project |

State transitions: a project's floor moves only by a policy edit — up when `raiseDue` was reported and the feature closes out
(FR-017, rounded down), down only with a decision (FR-018). A tier moves gated ↔ informational only with a decision and a
floor re-measure (FR-004).

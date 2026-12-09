# Implementation Plan: Test Coverage Gates

**Branch**: `114-test-coverage-gates` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/114-test-coverage-gates/spec.md` (proposal item #1207)

## Summary

Every pull request gets a required check, `app-ci / coverage`, that applies two gates per project:
- 80% of changed executable lines covered (50% for shell files);
- no gated figure below the project's recorded floor.

Coverage is collected, in one format, from exactly the tiers the spec's scope table marks gated. Two tiers are measured for information only. The documents are corrected to say what is enforced.

**Approach** (see [research.md](research.md)):
- **One format (R1, R2)**: every tier writes LCOV with repository-relative paths.
  - Jest uses its V8 provider (mcm-app, design-system). Istanbul breaks a zod test (087 T063).
  - pytest-cov for the four Python projects.
  - cargo-llvm-cov replaces the unused tarpaulin for mc-service.
  - monocart-coverage-reports maps V8 coverage from the BFF bundle and from Chromium through source maps.
- **Switched on by configuration (R3)**: each tier target gains a `coverage` Nx configuration whose LCOV is a declared, cached output. The tests run once and a remote-cache hit restores the report.
- **The BFF container (R4)**: CI builds the image with source maps. The dev BFF runs with `NODE_V8_COVERAGE`, and a `SIGUSR2` handler (inert unless that variable is set) takes a snapshot after the integration step and another after the E2E gate tier, so the two tiers stay separate.
- **Golden replay (R6)** also runs in app-ci, where the check lives. The guardrails gate is unchanged.
- **The check (R7)** is a new `app-ci` job with `if: always()` that downloads every job's `coverage-<job>` artifact and runs `scripts/coverage-gate.mjs`. Missing input fails. A touched project must have every gated tier. The check proves itself with node:test fixtures.
- **The policy (R8)** is one JSON file. The check compares it with the merge-base, so lowering a floor or changing a tier status without a recorded decision fails.
- **Reporting (R10)**: a PR comment, and on merge the figures are posted to the proposal from the PR head's published verdict.
- **Bootstrap (R11)**: floors are recorded from the implementing PR's own run and merge with the check.

## Technical Context

**Language/Version**:
- Node 26 (the gate script and the guards: ES modules, built-ins only);
- TypeScript (mcm-app's `server.js` handler and the Playwright fixture);
- Python ≥ 3.13 (the four uv projects);
- Rust stable, pinned by `rust-toolchain.toml` (mc-service);
- YAML (Forgejo workflows).

**Primary Dependencies**:
- New:
  - `pytest-cov` (dev group in four `pyproject.toml`/`uv.lock`);
  - `monocart-coverage-reports` (mcm-app devDependency);
  - `cargo-llvm-cov` (pinned CI binary and devcontainer tool) with `llvm-tools-preview`.
- Removed: the `cargo-tarpaulin` dev-dependency and its devcontainer install.
- Existing: Jest 30 / jest-expo, Playwright 1.60, Nx 24.1.0, `actions/upload-artifact@v3`, and `actions/download-artifact@v3` (spike S3).

**Storage**: none. The policy is a committed JSON file. Results move as CI artifacts. Verdicts are published to the forge's generic package registry (`mcm-coverage`) and as PR or proposal comments.

**Testing**:
- node:test for the gate and the guards (`scripts/__tests__/`, run by guardrails' scripts step);
- each project's existing tiers, now run with `-c coverage`;
- the gate's own fixtures cover every failure class (FR-028).

**Target Platform**: Forgejo Actions. `ubuntu-latest` (container runner) for `affected`, `mc-service-checks` and `coverage`; `kvm` (host runner) for `app-e2e` and `mc-service-checks-integration`.

**Project Type**: CI and test infrastructure across a polyglot Nx monorepo (seven projects, three languages).

**Performance Goals**:
- Collection plus the check add ≤ 5 min to a PR's CI run (SC-009). Integration jobs that run only because of FR-021 are not counted.
- The coverage job itself is ~1–2 min (artifact download and the script).

**Constraints**:
- No false green: absence fails, and the check runs `if: always()`.
- Deterministic verdicts (FR-029).
- Tests selected and run exactly as today (FR-005).
- No new external service (FR-031).
- No source maps in production images.
- Every forge-published text is redacted.

**Scale/Scope**:
- 7 projects, 4 workflow jobs changed and 1 added;
- about 10 `project.json`/config files;
- 1 Dockerfile ARG, 1 `server.js` handler, 1 Playwright fixture;
- 1 gate script, 1 diff script, 2 guard tests;
- the constitution and about 9 documents.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design.*

| Principle | Status | How |
|---|---|---|
| Spec is technology-agnostic | ✅ | Every tool choice is in research.md R1–R5. The spec names none. |
| TDD / RED-GREEN checkpoints | ✅ planned | The gate is written test-first against fixtures (R7 self-proof). Each tier's coverage configuration has a Verify step that the LCOV exists and is filtered (quickstart §2). |
| Test Type Integrity | ✅ | Nothing is mocked to obtain coverage. The BFF container half is measured from the real container (R4). Integration tiers stay against real dependencies. Golden keeps its sanctioned cassette seam unchanged. |
| Testing tiers split (`@gate` / `@model-decision`) | ✅ | Only the gate tier contributes an informational figure. The model tier and mobile flows contribute none (FR-040, R9). |
| Nx as the task runner | ✅ | Coverage runs through Nx configurations on the existing targets (R3). `scripts/coverage-gate.mjs` and its tests run with `node` directly under the v2.12.0 sanctioned exception for `scripts/` CI scripts. |
| No false green / skip escalation | ✅ | `if: always()`, missing manifest equals fail, `sha` must match, unknown CLI flag is exit 2, and a changed file absent from LCOV fails (R7). |
| Guards updated at the cause | ✅ planned | `app-e2e-env.guard.test.mjs` is extended for `E2E_COVERAGE_DIR` in the same change as the forwarding (R9). `feature-outcomes-config.guard.test.mjs` gains the coverage job. New guards are listed in [contracts/coverage-policy.md](contracts/coverage-policy.md). |
| Security: production surface | ✅ | Source maps are built only with the CI build arg. The `SIGUSR2` handler registers only when `NODE_V8_COVERAGE` is set, which production never sets. There is no new endpoint and no inspector port (R4 alternatives). |
| Secrets / redaction | ✅ | The PR comment and the published verdict go through `ci-digest-redact.mjs`. Verdicts contain paths, line numbers and percentages only. |
| Dependency pinning | ✅ | New packages are locked by `pnpm-lock.yaml` and the four `uv.lock` files. The cargo-llvm-cov binary is pinned by version and checksum, and `uv` stays at its pinned version. |
| Doc-impact sweep (v2.10.0) | ⏳ at `/speckit-tasks` | Terms: `70%`, `tarpaulin`, `coverageThreshold`, `--coverage`, `test:coverage`, "coverage floor", "line coverage". Starting hits are listed in research R14. Re-run at close-out. |
| Constitution amendment | ✅ compatible; amendment planned | The feature is compatible with v2.12.0 as written: "Minimum 70% for new features" is met by the stricter 80% changed-lines bar, so the amendment does not block implementation. The three lines are replaced so the constitution states what is enforced (FR-042). This is v2.13.0 MINOR, following the v2.12.0 precedent of restating a rule as the enforced policy (R14). It needs the Architect's approval under Governance §2 before merge. |
| Same-PR openwiki refresh | ⏳ at implementation | `testing-tiers.md`, `feature-validation-checklist.md` and `mc-service.md` change with their `resource` documents. Run `wiki-refresh` in the same PR (V17). |
| PR titles | ⏳ | `[Partial Feature]` for each PR, and `[Full Feature]` for the one that completes tasks.md and closes item #1207. |

**Post-design re-check**: passing.
- Phase 1 added one committed config file, one script pair and CI artifacts. There is no new service or datastore.
- The one production-image change is a build ARG that defaults to off.
- Two items are risks, not violations: the BFF source-map spike (S2, with a recorded fallback) and the constitution amendment, which needs approval.

## Project Structure

### Documentation (this feature)

```text
specs/114-test-coverage-gates/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0 — R1–R14, spikes S1–S3
├── data-model.md        # Phase 1 — policy, result, manifest, verdict
├── quickstart.md        # Phase 1 — validation scenarios
├── contracts/
│   ├── coverage-policy.md
│   └── coverage-check.md
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
scripts/
├── coverage-policy.json                 # NEW — the single policy (R8)
├── coverage-gate.mjs                    # NEW — the check: merge, diff, both gates, comment, publish, --from-merge (R7, R10)
├── coverage-diff.mjs                    # NEW — DA-set determinism probe (R12)
├── lib/coverage/{lcov,diff,policy,classify,report}.mjs   # NEW — parser, changed lines, policy+base compare, shell/test-module filter, rendering
├── mc-service-integration-guard.mjs     # + --coverage (cargo llvm-cov, zero-test rule kept) (R5)
├── feature-outcomes.mjs / .config.json  # + `coverage` runner, job app-ci/coverage (R10)
└── __tests__/
    ├── coverage-gate.test.mjs           # NEW — every failure class + pass cases (FR-028)
    ├── coverage-policy.guard.test.mjs   # NEW — policy ↔ Nx roots ↔ app-ci filters/steps/artifacts ↔ tool configs
    ├── app-e2e-env.guard.test.mjs       # + E2E_COVERAGE_DIR
    └── feature-outcomes-config.guard.test.mjs   # + app-ci/coverage

.forgejo/workflows/
├── app-ci.yml                           # coverage configs in affected / mc-service-checks / -integration / app-e2e; uploads; NEW job `coverage`
└── registry-retention.yml               # + mcm-coverage package

frontend/mcm-app/
├── project.json                         # test / test:integration `coverage` configurations + outputs
├── package.json                         # jest: coverageProvider v8, reporters, `@/` moduleNameMapper (R13); drop coverageThreshold; + monocart-coverage-reports
├── jest.integration.config.js           # coverage keys for the in-process half
├── Dockerfile                           # ARG EXPORT_SOURCE_MAPS (default false) (R4)
├── server.js                            # SIGUSR2 → v8.takeCoverage() only when NODE_V8_COVERAGE is set
├── scripts/convert-v8-coverage.mjs      # NEW — MCR: container snapshot + browser V8 → LCOV, shell split
└── tests/e2e/web/fixtures/coverage.ts   # NEW — gate-tier Chromium JS coverage when E2E_COVERAGE_DIR set (R9)

infrastructure-as-code/docker/bff/       # CI override: NODE_V8_COVERAGE + job-private mount for the dev BFF

packages/design-system/{project.json,jest.config.js}       # coverage configuration, v8 provider
backend/mc-service/{project.json,Cargo.toml}               # test:unit/test:integration coverage configs; − cargo-tarpaulin
agents/movie-assistant/{project.json,pyproject.toml,uv.lock}   # pytest-cov; test, test:golden, test:integration coverage configs
mcp-servers/{movie,spreadsheet,web-api}-mcp/{project.json,pyproject.toml,uv.lock}
.devcontainer/toolchain.Dockerfile       # cargo-tarpaulin → cargo-llvm-cov
nx.json                                  # (only if spike S1 needs a targetDefaults outputs entry)

.specify/memory/constitution.md          # v2.13.0 (R14)
README.md, docs/proposals/MCM-Testing-Strategy.md, docs/templates/feature-test-tasks-template.md,
docs/runbooks/dev-environment-setup.md, docs/MCM-Learnings.md, docs/runbooks/doc-drift.md (shell-bar review item),
openwiki/invariants/{testing-tiers,feature-validation-checklist}.md, openwiki/projects/mc-service.md
```

**Structure Decision**: there is no new Nx project. The check follows the repository's pattern for CI gate scripts: `scripts/*.mjs` with `scripts/lib/<area>/` and `scripts/__tests__/`, run directly by node (the v2.12.0 exception). Each product project changes only its own test configuration.

**PR batching** ([PR batching](../../openwiki/process/pull-request-batching.md); split only where a failure would be ambiguous): one PR, opened early as `[Partial Feature]` (tasks.md T037) so its own CI run produces the bootstrap measurement. Its `coverage` job moves from report-only to enforcing as tasks land. It is retitled `[Full Feature]` when every task is checked. If the BFF container work turns red for reasons unrelated to the gate, it moves to its own PR.

## Complexity Tracking

No constitution violation. Two choices are worth stating:

| Choice | Why needed | Simpler alternative rejected because |
|---|---|---|
| Measuring the BFF inside its container (source-mapped V8 + `SIGUSR2` snapshot) | 31 of 63 mcm-app integration suites reach BFF code only over HTTP. Without it, FR-002 under-credits real integration testing, the outcome the proposal set out to avoid. | In-process Jest coverage only: silently understates mcm-app. Istanbul-instrumenting the bundle changes the artifact under test (FR-005). A coverage-dump endpoint adds attack surface. |
| Golden replay run a second time inside app-ci | The check needs golden lines in the same workflow run (FR-002). It cannot `needs:` a guardrails job. | Moving the golden gate into app-ci changes when a blocking test runs. Polling guardrails across workflows repeats item #1204's fragility. |

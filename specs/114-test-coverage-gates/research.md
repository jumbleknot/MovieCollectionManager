# Research: Test Coverage Gates

**Feature**: `114-test-coverage-gates` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

Each section records a decision, its rationale and the alternatives rejected. Facts are cited from the tree at
`2dba74cf` (main `4e2e5323` plus the approved spec). Every "spike" item is a measurement task that tasks.md must
schedule **before** the code that depends on it. Each one names a fallback, so a failed spike changes the plan
rather than stalling it.

## Baseline facts (what exists today)

| Project | Gated tiers (spec) | Runner and how the code is reached | Coverage today |
|---|---|---|---|
| mcm-app | unit, integration | Jest (`jest-expo`). Unit: `nx test mcm-app`, cwd = project root. Integration: `jest.integration.config.js`, 63 suites. 47 import `@/…` **in-process**, 31 drive the **BFF container** on `:8082` over HTTP, and 18 do both. | `coverageThreshold.lines 70` in `package.json:118-122`, applied only with `--coverage`, which nothing in CI passes |
| design-system | unit | Jest (`jest.config.js`) | none |
| mc-service | unit, integration | `cargo test --lib` (`test:unit`). Integration: `scripts/mc-service-integration-guard.mjs` runs `cargo test --test <bin>` per binary, router **in-process** via `tower::ServiceExt::oneshot`, against real Mongo and Keycloak | `cargo-tarpaulin` dev-dependency (`Cargo.toml:72`); no target or job runs it |
| movie-assistant | unit, golden | pytest via uv. Golden: `pytest tests/integration -m golden`, **in-process** node functions, `LLM_CASSETTE_MODE=replay`, run in **guardrails** `agent-gates` (`guardrails.yml:334-337`) | none |
| movie-mcp, spreadsheet-mcp, web-api-mcp | unit, integration | pytest via uv. Integration **in-process** (`src.tools`/`src.server`) against real Keycloak, mc-service, Redis and TMDB | none |

The informational tiers are:
- movie-assistant's `-m "not golden"` live-stack integration run in `app-e2e`, which is in-process: FastAPI `TestClient` and a uvicorn thread;
- the web E2E **gate** tier in `app-e2e`, Playwright in a container against the BFF container `mcm-bff:latest` on `:8082`.

Other facts the design depends on:
- ~~Branch protection requires the `app-ci*` glob, so a new job in `app-ci` is required with no protection change.~~ **Corrected 2026-12-09 (T081)**: `main`'s protection lists one glob per job (`app-ci / changes*`, `app-ci / affected*`, `app-ci / mc-service-checks*`, `app-ci / app-e2e*`, `app-ci / app-image-scan*`, plus `guardrails*` and `infra-image-scan / infra-image-scan*`), so `app-ci / coverage` stays advisory until the operator adds `app-ci / coverage*` (SC-001). The `ci-status.mjs` fallback list is a subset of live protection by design and is extended only after that change. A **skipped** required check settles to `success`, so the new job must never be skippable: it runs `if: always()`.
- Forgejo's act_runner supports `actions/upload-artifact@v3`, used in `app-ci.yml:1826`. It does not support v4 (`cd-deploy.yml:81`).
- `nx affected` is remote-cache-backed. `test` is `cache: true` with **no `outputs`** (`nx.json:57-63`), so today a cache hit would restore no coverage file.
- On a push to `main` the `affected` set is empty by design. `feature-outcomes.config.json` marks it `"onMain": "not-run"`.
- The BFF image exports with **no `--source-maps`** (`frontend/mcm-app/Dockerfile:54`). `server.js` registers no signal handlers. The API routes and `src/bff-server/**` exist only inside the Metro bundle (`server.js:146-150`).
- Feature 087 (T063) measured that Istanbul's instrumentation (`new Function(...)`) breaks `zod-jitless › web: zod does not probe once the module has loaded` under `jest --coverage`.

## R1 — One report format: LCOV, repository-relative paths

**Decision**: Every tier of every project writes **LCOV** (`SF`/`DA`/`LF`/`LH`), with `SF:` paths rewritten to be relative to the repository root. The coverage check reads only LCOV.

**Rationale**:
- All four toolchains below emit LCOV natively, so a single parser can apply both gates (the Architect's first suggestion in the proposal).
- Line-level `DA` records are exactly what the changed-lines gate needs: which lines are executable, and whether each was hit.
- Merging across tiers is a per-line union, which is FR-002's definition of the gated figure.

**Alternatives**:
- Cobertura XML: heavier to parse, and llvm-cov's support is weaker.
- Each tool's native JSON: three parsers, and three places for drift.

## R2 — Tool per toolchain

| Toolchain | Decision | Rejected |
|---|---|---|
| Jest (mcm-app, design-system) | Jest's built-in coverage with the default **Istanbul** (`babel`) provider, `coverageReporters: ['lcovonly']`, written to `coverage/<project>/<tier>/`. *Revised 2026-12-09 (T015)*: V8 was first chosen, but measured on design-system it counts comments (178 lines), blank lines (117) and TypeScript `interface` bodies as uncovered, which breaks FR-022 and every TypeScript changed-lines verdict. The zod probe test that made Istanbul look unusable (087 T063) was already fixed at its cause by feature 089: it counts only zod's `new Function("")`. | V8 provider: miscounts TypeScript, as measured. A separate nyc or c8 wrapper adds a second instrumenter. |
| Python (four projects) | **pytest-cov** (coverage.py) with `--cov=src --cov-report=lcov:<path>`. `[tool.coverage.run]` sets `source=["src"]`, `relative_files=true` and `omit` for tests. Added to each project's `dev` dependency group and locked in its `uv.lock`. | `coverage run -m pytest`: same engine, but it moves the target command away from pytest. |
| Rust (mc-service) | **cargo-llvm-cov**, which uses rustc's `-C instrument-coverage`. It replaces cargo-tarpaulin: the dev-dependency is removed (it also stops compiling tarpaulin into every dev build) and `.devcontainer/toolchain.Dockerfile` swaps the install. Pinned release binary plus `rustup component add llvm-tools-preview`. | Tarpaulin: ptrace-based, and its own documentation warns of inaccuracies (the proposal's second suggestion). grcov: more moving parts for the same compiler data. |
| V8 from a bundle (BFF container, browser) | **monocart-coverage-reports** (MCR), a dev-dependency of mcm-app. It converts raw V8 coverage plus the bundle's source maps to LCOV for both the Node server process and Playwright's Chromium coverage. | c8 handles Node only, not Playwright browser coverage, so it would mean a second tool. Instrumenting the bundle with Istanbul changes the built artifact the E2E tests run (FR-005) and its bundle budget. |

## R3 — How coverage is switched on: a `coverage` configuration per test target

**Decision**: The tier targets the gates use get a `coverage` **configuration**:
- `test` on all seven projects;
- `test:unit` and `test:integration` on mc-service;
- `test:integration` on mcm-app and the three MCP servers;
- `test:golden` and `test:integration` on movie-assistant (the latter for the informational figure).

The configuration adds the tool's flags and writes to `{workspaceRoot}/coverage/{projectName}/{tier}/`. Each of these targets declares that directory in `outputs`, so a **remote-cache hit restores the LCOV** along with the result. CI runs, for example, `nx affected -t test -c coverage` and `nx run mcm-app:test:integration:coverage`. A developer's plain `nx test` stays unchanged and fast.

**Rationale**:
- The tests run **once** (FR-005, SC-009). There is no second "coverage" target re-running the same suite.
- Exactly the seven projects define `test` (every `project.json` checked), so `-c coverage` on `test` cannot hit a project that lacks the configuration.
- Cache determinism: the same inputs give the same LCOV (FR-029).

**Spike S1**:
1. Confirm Nx 24.1 restores a configuration-specific output on a cache hit.
2. Confirm it keys the cache by configuration, so a non-coverage `test` run never serves a coverage request without the LCOV.

Fallback: give coverage its own `outputs` path per configuration, or mark `test` `cache:false` under `-c coverage`. The second costs time and is measured against SC-009.

**Alternatives**:
- A separate `test:coverage` target: runs the suites twice, or replaces `test` in CI, so CI no longer runs what developers run.
- An env var toggle: it is not an Nx cache input unless declared, so it is easy to get a stale cache hit with no LCOV.

## R4 — mcm-app integration: in-process Jest plus the BFF container's V8 coverage

The 31 HTTP-driven suites run BFF code **inside the container**, so in-process Jest coverage alone would under-count. FR-002 requires mcm-app's integration tier to count.

**Decision**:
1. **In-process half**: `test:integration:coverage` adds V8 coverage to `jest.integration.config.js` with the same `collectCoverageFrom` as unit.
2. **Container half**:
   - **Build**: the Dockerfile gains `ARG EXPORT_SOURCE_MAPS=false`. When `true`, the builder passes `--source-maps`. Only app-ci's `nx docker-build mcm-app` in `app-e2e` sets it. cd-deploy's production build leaves it off, so no source maps ship to production and no client `.map` is served there.
   - **Runtime**: the CI compose override sets `NODE_V8_COVERAGE=/coverage` on the dev BFF and mounts a job-private host directory there.
   - **Flush**: `server.js` gains a `SIGUSR2` handler, registered **only when `NODE_V8_COVERAGE` is set**, that calls `v8.takeCoverage()`. This writes a file and **resets the counters** (Node `v8.takeCoverage` docs). CI sends `docker kill -s USR2` immediately after the BFF integration step, producing the integration snapshot. It does the same after the web E2E gate tier (informational, R9). There is no restart, so the E2E run is unchanged.
   - **Convert**: `docker cp` copies `dist/` (bundle and maps) out of the container, and MCR maps the snapshot to `frontend/mcm-app/src/**`. Only files under `src/` are kept, which excludes `node_modules` and polyfills of dependencies.
3. **Merge**: union of 1 and 2 by line (R7).

**Rationale**:
- This is the only way the HTTP path is credited without mocking.
- The signal handler is inert in production, because `NODE_V8_COVERAGE` is unset there.
- Taking a snapshot rather than restarting keeps the integration lines separate from the E2E lines (FR-040), with the server's startup lines in the integration snapshot. Startup happens before the integration tests, and it is deterministic.

**Spike S2** (the riskiest item, so tasks.md schedules it first):
1. Build the image with `EXPORT_SOURCE_MAPS=true`, run one HTTP integration suite, send `SIGUSR2`, convert, and confirm lines in `src/app/bff-api/**+api.ts` and `src/bff-server/**` map with correct line numbers.
2. Run it twice on one commit and compare the `DA` sets to test FR-003 determinism. Watch for timer-driven code such as the backup tick scheduler.

Fallback if the mapping is unreliable: count only the in-process half for mcm-app integration and record a FR-004 decision that the container half is informational. That is a recorded plan change, not a silent downgrade.

**Alternatives**:
- A test-only HTTP endpoint that dumps coverage: it adds an attack surface to the BFF.
- `--inspect` and CDP `Profiler.takePreciseCoverage` from the host: this exposes the inspector port and misses module-load lines unless started before load.
- `--enable-source-maps` plus Node's `source-map-cache`: it changes runtime stack-trace behaviour (FR-005 risk), and `docker cp` gives the same maps.

## R5 — mc-service: llvm-cov over unit and integration

**Decision**:
- `test:unit:coverage` runs `cargo llvm-cov --lib --lcov --output-path coverage/mc-service/unit/lcov.info` in `mc-service-checks`.
- The integration guard gains `--coverage`. Each `cargo test --test <bin>` becomes `cargo llvm-cov --no-report --test <bin> -- --test-threads=1`, then `cargo llvm-cov report --lcov`. The guard's **zero-tests-per-binary** failure is kept unchanged.
- It runs both where integration runs today: the rust container in `app-e2e` and `mc-service-checks-integration`. Each installs `llvm-tools-preview` and the pinned cargo-llvm-cov binary with its checksum.
- `--ignore-filename-regex` excludes `tests/`.

**Inline test modules**: unit tests live in `#[cfg(test)] mod …` at the **bottom** of the tested file ([testing-tiers](../../openwiki/invariants/testing-tiers.md)). llvm-cov counts them as lines of `src/*.rs`, which would inflate the figure and break FR-022. The check therefore drops every `DA` line from the first `#[cfg(test)]` that opens a `mod` to the end of the file. A guard test fails if any `src/**/*.rs` has non-test code after such a module, so the convention the exclusion relies on is enforced rather than assumed.

Stable Rust has no `coverage(off)` attribute. The nightly-only one is rejected, because `rust-toolchain.toml` pins stable.

**Time**: llvm-cov **replaces** the plain test build (one instrumented build instead of one plain build). The integration container already compiles cold into `/tmp/mc-int-target`, so the extra cost is instrumentation overhead plus the component download. This is measured for SC-009.

## R6 — movie-assistant golden replay runs inside app-ci

The golden gate runs in **guardrails**. The coverage job cannot `needs:` a job in another workflow, and polling a sibling workflow is the fragility item #1204 just paid for.

**Decision**: app-ci's `affected` step adds `test:golden` to the coverage invocation (`nx affected -t test,test:golden -c coverage`) with `LLM_CASSETTE_MODE=replay`. It is keyless, offline and in-process, and `agent-gates` runs it on the same `ubuntu-latest` image. The guardrails golden **gate is unchanged** and remains the blocking check for golden-pair correctness. The app-ci run is an extra execution for measurement.

The precedent is movie-assistant's unit tests, which already run in both workflows. If a golden test fails in the app-ci run, the step fails too: it is the same test on the same commit, so it is not a new verdict source.

**FR-005 reading**: the golden tier's selection (`-m golden`), its replay mode and its blocking gate in guardrails are unchanged. The app-ci run is an additional execution of the same selection, not a change to which tests the tier runs.

**Rationale**: the gated figure (FR-002) needs golden lines in the same run as the check. The duplicate is seconds of replay and is measured for SC-009.

**Alternatives**:
- Move the golden gate out of guardrails: it would then run only when movie-assistant is affected, changing when a blocking test runs (spec: "keeps running and blocking … exactly as today").
- A cross-workflow hand-off through the package registry with polling: adds race conditions and latency.

## R7 — The coverage check (`app-ci / coverage`)

**Decision**: a new job `coverage` in `app-ci`. It sits in the same workflow as every producing job, so it inherits the required `app-ci*` glob (FR-030).
- `needs: [changes, affected, mc-service-checks, mc-service-checks-integration, app-e2e]`
- `if: always()`, so it is never skipped and never settles to green by absence.
- `runs-on: ubuntu-latest`

Each producing job uploads one v3 artifact, `coverage-<job>`, holding `coverage/<project>/<tier>/{lcov.info, manifest.json}`. The manifest records project, tier, gated or informational status, test outcome, commit and tool ([data-model.md](data-model.md)). The check job downloads them all and runs `node scripts/coverage-gate.mjs`. This direct `node` use is the constitution's v2.12.0 exception for `scripts/` CI scripts.

**Which projects are judged**:
- A project is **touched** when the PR changes a file under its root. mc-service is also touched by `Cargo.lock`, `**/Cargo.toml` and `rust-toolchain.toml`, the `cargo` filter.
- A touched project is **judged on both gates**, and every gated tier must have a manifest with outcome `passed` and a readable LCOV. Otherwise it fails (FR-027, SC-005).
- A project measured but not touched (nx-affected through a dependency) is judged on the **floor** only. This is the case where a dependency change can lower it.
- A project that is neither touched nor measured is reported "not affected" and is not judged.

**FR-021 holds structurally**:
- Every project root is inside `changes.app` (`frontend/**`, `agents/**`, `mcp-servers/**`, `backend/**`, `packages/**`), so a touched project always runs `app-e2e` and therefore its integration tier.
- The Cargo files select `mc-service-checks-integration`.
- A new guard test (`coverage-policy.guard.test.mjs`) asserts that every project root in the policy is matched by `changes.app`, and that every gated tier in the policy has a producing step that uploads it. Moving either one fails the guard.

**Changed lines**:
- Source: `git diff --unified=0 --find-renames --diff-filter=AMR <merge-base>...HEAD`. A pure rename has no hunks (edge case).
- A changed line is **executable** only if it has a `DA` record in the project's merged gated LCOV.
- In JS/TS, blank and comment-only lines are also dropped, because the V8 provider can attribute them to a covered range. Spike S3 measures whether this matters.
- A changed file inside a project's measured globs that appears in **no** LCOV fails the check as "not measured", never as "nothing executable". Every tool is configured to report unloaded files (Jest `collectCoverageFrom`, coverage.py `source`), so absence means a broken pipeline.

**Verdict**:
- Gates are applied per project and per class, shell or non-shell (FR-006/007, FR-010/011).
- Failure text names the project, the file:line list or the floor and measured value, and what to do (SC-008).
- A raise is reported as due when the figure is at least the floor plus 2 points (FR-016).
- Exit 1 on any failure.

**Self-proof (FR-028)**: `scripts/__tests__/coverage-gate.test.mjs` (node:test, run by guardrails' existing scripts step) drives the gate with fixture LCOVs and diffs for each failure class: low changed-lines share, breached floor, missing result, missing floor, a failed tier outcome, an unmeasured changed file, and an unexplained floor lowering. It asserts each one exits 1 with the named message.

**Spike S3**: confirm `actions/download-artifact@v3` works on this act_runner across jobs. The repository uses only upload today. Fallback: the job-private generic-package hand-off already used for failure-digest bundles.

## R8 — Policy file and recorded decisions

**Decision**: a single file, `scripts/coverage-policy.json`, beside `feature-outcomes.config.json`, parsed with built-ins only ([contracts/coverage-policy.md](contracts/coverage-policy.md)). It holds:
- the bars (80 and 50);
- the 75 aspiration;
- per project: root, measured globs, exclusions, shell globs, each tier's status, and floors (one, or `nonShell`/`shell` for mcm-app);
- a `decisions[]` log, each with who, when, why and what.

The check reads only this file (FR-025). The tool configurations repeat the exclusions in each tool's native syntax, so the guard test asserts they agree: no second source that can drift unchecked.

**Lowering a floor or changing a tier status (FR-004, FR-018)**: the check reads the policy at the merge-base as well. Any floor lower than the base value, or any tier status changed, must be matched by a `decisions[]` entry added in this PR naming that project and field. Otherwise the check fails. This turns "recorded decision" from a review convention into a gate.

**Shell classification (FR-023)**:
- mcm-app: `src/app/**/*.tsx` (19 screen and layout route files) and `src/assistant-polyfills*.ts`. The BFF routes `src/app/bff-api/**/*+api.ts` are **not** shell.
- mc-service: `src/main.rs`, the process entry.
- The four Python projects record **none** at first. Their entry modules carry tool registration and logic, not only wiring, so a lower bar would under-test real code.
- FR-023 allows "none". Adding a file later is a policy change visible in review (edge case).

**Review of the 50% shell bar**: at the first quarterly doc-drift audit after merge ([doc-drift runbook](../../openwiki/runbooks/doc-drift.md)), using the check's history. This answers the proposal's open question. The audit checklist gains the item.

## R9 — Informational figures

**mcm-app, web E2E gate tier**:
- *Browser*: a Playwright fixture starts `page.coverage.startJSCoverage()` and stops it per page. It is active only when `E2E_COVERAGE_DIR` is set and `E2E_TIER=gate`, and Chromium only. It writes raw V8 to the mounted workspace.
- *Server*: the second `SIGUSR2` snapshot is taken after the gate tier and **before** the model tier, so the model tier contributes nothing (FR-040).
- MCR maps both, using the client and server maps from `docker cp`, and the gate tier's figure is split into shell and non-shell (FR-037).
- `E2E_COVERAGE_DIR` is added to the `docker run -e` list, and `app-e2e-env.guard.test.mjs` and `contracts/e2e-env-forwarding.md` (spec 051) are updated in the same change, as that contract requires.

**movie-assistant, live-stack integration**: `test:integration:coverage` with `-m "not golden"` as today.

**Failure handling (FR-039, edge cases)**:
- The figure is "not measured: <reason>" when the tier did not run or its conversion failed. It is "measured (run had N failures/flaky)" when tests failed or retried.
- A conversion failure is `continue-on-error`, so it never changes the tier's own result or the verdict (FR-038).
- The combined figure is the union of gated and informational.

## R10 — Where figures are shown

**On the pull request (FR-032, FR-041)**:
- The check posts one PR comment with the `<!-- mcm-coverage -->` marker, edited in place on each run. It shows a per-project table (gated figure, each tier's contribution, floor, verdict, raise due), then the informational and combined rows labelled informational, then the uncovered lines.
- It uses the same token pair and redaction as `ci-failure-digest.mjs`.
- The same text goes to the job log.

**On the proposal at merge (FR-033, FR-041)**:
- On a PR run, the check also publishes its verdict JSON to the generic package `mcm-coverage`, version `<head sha>`.
- On a push to `main`, the `coverage` job does not gate: nothing is measured, because the affected set is empty. Instead it locates the merged PR (`lib/feature-locator.mjs`), downloads that PR head's verdict JSON into `runner.temp`, and `feature-outcomes.mjs` posts it through a new `coverage` runner.
- `registry-retention.yml` gains the package with the same retention as `mcm-ci-failures`.

**Alternative rejected**: measuring again on `main`. That adds test runs on main purely for reporting (feature 108 established that reporting reads existing runs and never adds one), and the merged head's measurement is of the same commit content.

## R11 — Initial floors and bootstrap

**Decision**: the implementing PR changes every project's `project.json`, adding the coverage configuration, so all seven are nx-affected and touched. Its CI run therefore measures all seven.
- Floors start as `null`. The check fails with "no recorded floor" (FR-019), which blocks **only this PR**.
- The floors are then written into the policy from that run, rounded down, as a commit on the same PR. Because the check and the floors merge atomically, no unrelated PR is ever blocked by a missing floor (the spec's edge case).
- design-system was to be fixed at 89 (FR-012). Measured on 2026-12-09 it is 76.1%: the 89.5% of 2026-12-07 was 357/399 lines with no `collectCoverageFrom`, leaving out 70 lines of files no test loads. The policy counts them (FR-027), so the floor is 76 with an `initial-floor` decision, and FR-012 carries the amendment.
- If any figure falls below its FR-014 lower bound, a `decisions[]` entry records why. The spec's assumption notes `main` has moved since `73f7173d`.

## R12 — Determinism (FR-003, FR-029, SC-014)

**Decision**:
- **In-process tiers**: each is run **twice locally** on one commit, and the `DA` sets are compared with a small script that implementation leaves in `scripts/coverage-diff.mjs`. This covers Jest unit and integration-in-process, pytest unit and integration, golden and llvm-cov. It is also how an Architect later tests a suspect tier.
- **Container tiers**: the BFF container half and web-api-mcp against live TMDB (the proposal's open question) are compared across **two CI runs of the implementing PR on the same commit**. That needs one operator-approved re-run, because CI is not re-run by default.
- Any tier whose `DA` sets differ moves to informational under FR-004, with a `decisions[]` entry. Its floor is re-measured.

## R13 — The "37 of 171 suites" question

**Finding**:
- mcm-app's unit config has no `@/` `moduleNameMapper`. The alias comes from jest-expo's `withTypescriptMapping`, which reads `tsconfig.json` resolved from the **process cwd** (`jest-expo/src/preset/withTypescriptMapping.js:56-60`).
- The Nx target runs with cwd equal to the project root, so CI resolves `@/`. A run from another cwd loses it. That matches the 37 load failures seen on 2026-12-07.
- A suite that fails to load also fails the Jest run, so it cannot understate coverage silently: the step goes red.

**Decision**:
- Make it explicit and cwd-independent: add `'^@/(.*)$': '<rootDir>/src/$1'` to the unit `moduleNameMapper`, matching `jest.integration.config.js:30-34`.
- The manifest records Jest's `numTotalTestSuites` and `numRuntimeErrorTestSuites`. The check fails a tier with any runtime-error suite, even if a future flag lets Jest exit 0.

## R14 — Documents and the constitution (FR-042 to FR-044)

**Decision**: constitution **v2.13.0 (MINOR)**:
- The three "Code Coverage: Minimum 70% for new features" lines (`constitution.md:286, 405, 513`) are replaced by one reference to the enforced policy: the changed-lines gate (80% / 50% shell), the floors and the ratchet, scope by tier, the 75% aspiration, and informational figures carrying no target.
- The precedent is v2.12.0, which "restated … as the policy the repo enforces" as MINOR.
- It is flagged for the Architect's approval under Governance §2, because it tightens a stated standard.

Documents that state the flat rule or tarpaulin (found by search on 2026-12-09; the doc-impact sweep at `/speckit-tasks` re-runs it):
- `README.md:230`
- `docs/proposals/MCM-Testing-Strategy.md:35,73,83,311`
- `docs/templates/feature-test-tasks-template.md:129,148`
- `docs/runbooks/dev-environment-setup.md:76,259-270`
- `docs/MCM-Learnings.md:524`
- `openwiki/invariants/testing-tiers.md:17`, which also gains the guard tier (FR-043)
- `openwiki/invariants/feature-validation-checklist.md:23,46-59`
- `openwiki/projects/mc-service.md:248-251`
- `backend/mc-service/Cargo.toml:72`
- `.devcontainer/toolchain.Dockerfile:275`

The template's close-out section gains the floor-raise step (FR-017). `scripts/check-speckit-overrides.mjs` is checked in case it pins the template text it replaces. The openwiki pages are refreshed in the same PR as their `resource` (V17).

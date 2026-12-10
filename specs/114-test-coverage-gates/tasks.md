---

description: "Task list for feature 114: Test Coverage Gates"
---

# Tasks: Test Coverage Gates

**Input**: Design documents from `specs/114-test-coverage-gates/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: REQUIRED in this repository (constitution "Test-Driven Development", NON-NEGOTIABLE).
- Every test task names the acceptance scenarios it covers and gives a **Verify RED** command with the expected failure.
- The implementation task that follows carries a **Verify GREEN** command with the expected pass.
- Config and documentation tasks use the "Done when" form of `docs/templates/feature-test-tasks-template.md`.

**Organization**: grouped by user story.
- Phase 2 builds the measurement pipeline every story needs: per-project LCOV, manifests, artifacts, and the `coverage` job running in report mode.
- US1 adds the changed-lines gate.
- US2 adds the floors.
- US3 adds integrity and reporting.
- US4 corrects the documents.
- US5 adds the informational figures.

**Working directory**: the worktree `/home/coder/worktrees/114-test-coverage-gates`, with a real `CI=true pnpm install --frozen-lockfile`. Never symlink `node_modules` into it.

**Resource limits on this VM** (several sessions share 15 GB):
- Jest `--maxWorkers=1` and Playwright `--workers=1`;
- one heavy step at a time;
- never a Docker build alongside a test run;
- push WIP before each heavy step.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1–US5)

---

## Phase 1: Setup (Shared Infrastructure)

- [X] T001 **Doc-impact sweep** (constitution "Documentation").
  - **Identifiers this feature removes or changes the meaning of**:
    - `tarpaulin` / `cargo-tarpaulin` (removed);
    - the flat `70%` coverage rule (replaced);
    - `coverageThreshold` (removed from `frontend/mcm-app/package.json`);
    - `test:coverage` (the mcm-app npm script, replaced by the Nx `coverage` configuration);
    - `--coverage` as a documented command;
    - "line coverage";
    - "coverage floor".
  - **Command**, run 2026-12-09 at `cb7dd0dd`: ``git grep --untracked -n -F -i -- "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'``
  - **Hits and dispositions**:
    - `README.md:226` (toolchain list naming `cargo-tarpaulin`) and `:230` (≥70% "Jest / tarpaulin") → T061
    - `docs/runbooks/dev-environment-setup.md:76` (tarpaulin dev-dependency), `:259-270` ("Coverage gates" table, `--coverage`, 70%) → T062
    - `docs/templates/feature-test-tasks-template.md:129` (≥70%) and `:148` (tarpaulin ≥70%) → T063
    - `docs/MCM-Learnings.md:524` ("The 70% coverage minimum is a principle, not a gate") → T064
    - `openwiki/invariants/feature-validation-checklist.md:4,23,48-59` → T065
    - `openwiki/invariants/index.md:4` (repeats that page's description) → T065
    - `openwiki/invariants/testing-tiers.md:17` (Jest ≥70% enforced) → T066
    - `openwiki/projects/mc-service.md:248-251` (tarpaulin ≥70%) → T067
    - `.specify/memory/constitution.md:286,405,513` → T060
    - `docs/MCM-Learnings.md:141,237,542` → no change: they match "70%" only by unrelated text (TDD and security rows), not a coverage rule.
    - `docs/proposals/MCM-Testing-Strategy.md:35,73,83,311` sits under `docs/proposals/`, which the sweep excludes, but spec FR-042 names "the testing strategy" → T068.
    - Non-markdown: `backend/mc-service/Cargo.toml:72` → T004; `.devcontainer/toolchain.Dockerfile:275` → T069.
  - **Done when**: every hit above has a task or a reason. Re-searched at T077.
  - **Result**: sweep run at generation (above); re-search at T077.
- [X] T002 **Record the test baseline** (feature 108, FR-027). Before the first code task, run `node scripts/backlog.mjs record-tests --spec specs/114-test-coverage-gates --point baseline` and record here the count and the commit it prints. When the issue is not an open proposal, nothing is posted and that is not a failure. On a non-zero exit (3 credential, 4 authorisation, 5 transport), record the counts and the exit code here, say so, and continue.
  - **Result**: `test declarations at 36e6a3e: 6572 (nodeTest 2605, jest 2138, playwright 213, pytest 1210, rust 348, maestro 47, rego 9, shell 2)`; posted on proposal #1207; exit 0.
- [X] T003 **Worktree install, safely** (memory: worktree symlink relink trap).
  1. First check that `find /workspaces/mcm/frontend/mcm-app/node_modules /workspaces/mcm/node_modules /workspaces/mcm/packages -path '*/node_modules/.pnpm' -prune -o -maxdepth 4 -type l -lname '*worktrees*' -print` prints nothing.
  2. Then run `CI=true pnpm install --frozen-lockfile` in the worktree.
  - **Done when**: `pnpm nx show projects` lists the seven projects, and the same `find` still prints nothing.
  - **Result**: main showed 0 worktree links before and after; `CI=true pnpm install --frozen-lockfile` 7m28s; `nx show projects` lists the seven plus infrastructure-as-code (which has no `test` target).
- [X] T004 [P] **Dependencies** (research R2):
  - add `pytest-cov` to the `dev` dependency group of `agents/movie-assistant/pyproject.toml`, `mcp-servers/movie-mcp/pyproject.toml`, `mcp-servers/spreadsheet-mcp/pyproject.toml` and `mcp-servers/web-api-mcp/pyproject.toml`, and re-lock each with the pinned uv (`uv lock` in each project);
  - add `monocart-coverage-reports` to `frontend/mcm-app/package.json` devDependencies (`pnpm --filter mcm-app add -D`);
  - remove `cargo-tarpaulin` from `backend/mc-service/Cargo.toml` `[dev-dependencies]` and update `Cargo.lock` (`cargo update -p mc-service --offline` or `cargo tree` to refresh).
  - **Done when**: `git diff --stat` shows only those manifests and lockfiles, `uv lock --check` passes in each of the four projects, and `cargo metadata --manifest-path backend/mc-service/Cargo.toml --format-version 1 | grep -c tarpaulin` prints `0`.
  - **Result**: pytest-cov 7.1.0 (coverage 7.18.0) locked in four uv.lock with the pinned uv 0.13.12; monocart-coverage-reports ^3.3.1 (no new build script: `pnpm ignored-builds` unchanged); cargo-tarpaulin removed, Cargo.lock −673 lines, `cargo metadata … | grep -c tarpaulin` = 0. Local Rust runs use `RUSTUP_TOOLCHAIN=1.100.0`: the pinned 1.100.1 and the `llvm-tools-preview` component cannot be fetched here (`static.rust-lang.org`: DNS failure, `curl 000`), so llvm-cov runs are verified in CI. Trap found: `.gitignore` has `coverage*.json` and `lcov.info`, which would ignore `scripts/coverage-policy.json` and LCOV fixtures; T012 adds a negation, fixtures use `.lcov`.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: every project writes a repository-relative LCOV and a manifest for each measured tier. CI uploads them, and the `coverage` job downloads them and reports without gating. All five stories read these results.

### Spikes (decide the plan's open mechanics first)

- [X] T005 **Spike S1: Nx configuration outputs and the cache** (research R3).
  1. Add a throwaway `coverage` configuration to `packages/design-system/project.json` `test` that writes `coverage/design-system/unit/x.txt`, with `outputs: ["{workspaceRoot}/coverage/{projectName}/unit"]`.
  2. Run `pnpm nx run design-system:test:coverage` twice, deleting `coverage/` between the runs. Confirm the second run is a cache hit **and** restores `x.txt`.
  3. Then run plain `pnpm nx test design-system` and confirm it does **not** replay the coverage run.
  - Record the result here. If it fails, adopt R3's fallback (separate `outputs` per configuration, or `cache:false` under `coverage`) and note it in research.md R3.
  - **Done when**: the result and the chosen form are recorded, and the throwaway is reverted.
  - **Result**: PASSED on Nx 24.1.0: `nx run design-system:test:coverage` twice with `coverage/` deleted between → second run `[local cache]` and `x.txt` restored byte-identical; plain `nx test design-system` then ran fresh (15 suites, 144 tests), not replaying the coverage entry. Form chosen: target-level `outputs: ["{workspaceRoot}/coverage/{projectName}/<tier>"]` + a `coverage` configuration overriding `command`. Throwaway reverted.
- [X] T006 **Spike S2: BFF container coverage** (research R4). This is the riskiest item, so it is done before building anything on it.
  1. Locally, build `mcm-bff` with the Dockerfile change from T027 (`EXPORT_SOURCE_MAPS=true`).
  2. Run the container with `NODE_V8_COVERAGE=/coverage` and a host-mounted directory, using the `docker create` + `docker cp` + `docker start` pattern from memory, because scratch bind mounts arrive empty.
  3. Hit one BFF route (for example `GET /bff-api/health` or an auth route) and send `docker kill -s USR2`.
  4. Convert with T028's script and confirm `frontend/mcm-app/src/app/bff-api/**` and `src/bff-server/**` lines appear with correct line numbers: spot-check 3 lines against the source.
  5. Repeat on the same image and compare with `node scripts/coverage-diff.mjs` (T010) to test FR-003.
  - Record the outcome here. If the mapping is unreliable, apply R4's fallback: the in-process half only, plus a `decisions[]` entry in T049 making the container half informational.
  - **Done when**: the outcome and its evidence are recorded. Stop the container and `docker rmi` the image.
  - **Result** (2026-12-09): **mapping reliable; the container half stays gated.** `mcm-bff:cov-spike` built with `EXPORT_SOURCE_MAPS=true`; run with `NODE_V8_COVERAGE=/tmp/v8-coverage` (an in-container directory collected by `docker cp`, not a bind mount; see T029); `/bff-api/auth/init` and `/login` requested from inside the container; `docker kill -s USR2` wrote `coverage-1-…json` and the container kept running. Two findings fixed in T028: Metro's maps name sources workspace-absolute (`/src/bff-server/keycloak.ts`) with **no `sourcesContent`**, so the converter fills it from this checkout in a staged copy of `dist/`. Result: 7 files, all `frontend/mcm-app/src/…`; spot-check `init+api.ts` DA 12, 17, 20, 23, 55 = import, `BASE_URL`, `return withRequestContext`, `async function _get`, `return Response.json`, all correct. A second fresh container with the same requests: `coverage-diff.mjs` → `DA sets identical` (FR-003). **Line-semantics risk confirmed**: V8/MCR lists a sparse line set that includes imports Istanbul does not count, so the gate lets a container result only MARK lines an in-process result already measures (`results.mjs`, pinned in `coverage-gate.test.mjs`). Container removed, image `docker rmi`'d.
- [X] T007 **Spike S3: cross-job artifact download on act_runner** (research R7). It is verified on the PR's first CI run, when T036 runs. If `actions/download-artifact@v3` fails, switch T036 to the generic-package hand-off used by `ci-failure-digest.mjs` and note it in research R7.
  - **Done when**: the run id and the outcome are recorded here.
  - **Result** (2026-12-09): `actions/download-artifact@v3` works on act_runner. app-ci run **9295** (PR #1208, head `ccfa8889`): the `coverage` job downloaded every `coverage-*` artifact into `coverage-results/` and judged all seven projects (verdict published as `mcm-coverage/ccfa8889…/coverage-verdict.json`, HTTP 200 on read-back). No switch to the generic-package hand-off was needed; research R7 stands.

### Shared libraries (TDD)

- [X] T008 [P] Test the LCOV library in `scripts/__tests__/coverage-lcov.test.mjs`. Cases:
  - parse `SF`/`DA`/`LF`/`LH`/`end_of_record`;
  - make absolute and project-relative `SF` repository-relative given a project root;
  - per-line union of two reports, where a line is covered if any report hit it (FR-002);
  - filter by `measured`/`exclude` globs (FR-022);
  - drop mc-service lines from the first `#[cfg(test)]` that opens a `mod` to end of file (R5);
  - a malformed file raises a named error, never returns an empty report.
  - **Scenarios covered**: US1-AC3, US3-AC3
  - **Verify RED**: `node --test scripts/__tests__/coverage-lcov.test.mjs` → expected: fails with `Cannot find module '../lib/coverage/lcov.mjs'`
  - **Result**: RED: `ERR_MODULE_NOT_FOUND … scripts/lib/coverage/lcov.mjs`.
- [X] T009 Implement `scripts/lib/coverage/lcov.mjs` (built-ins only: `parse`, `normalize`, `union`, `filter`, `dropRustTestModules`, `serialize`) (prerequisite: T008 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-lcov.test.mjs` → expected: `# fail 0`, `# skipped 0`
  - **Result**: GREEN: `tests 11, pass 11, fail 0, skipped 0`.
- [X] T010 [P] Implement `scripts/coverage-diff.mjs` (`<a.info> <b.info>`: exit 0 when the DA sets are identical, otherwise exit 1 with the first 20 differences). Add its test `scripts/__tests__/coverage-diff.test.mjs` first, RED (`ENOENT`) then GREEN. It is used by T006 (Spike S2) and T050, so it is built here in Phase 2.
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-diff.test.mjs` → expected: `# fail 0`
  - **Result**: RED `tests 5, fail 5` (ENOENT); GREEN `tests 5, pass 5, fail 0`.
- [X] T011 [P] Test the policy library in `scripts/__tests__/coverage-policy.test.mjs` against data-model.md **Coverage policy** (`bars.changedLines`, `bars.changedLinesShell`, `raiseDueMargin`, `aspiration`, `projects`, `decisions`), **Project** (`root`, `measured`, `exclude`, `shell`, `tiers`, `floor`, `floors.nonShell`, `floors.shell`, `touchedBy`) and **Policy decision** (`date`, `by`, `project`, `field`, `from`, `to`, `reason`). Cases:
  - a valid policy loads;
  - an unknown project, a missing project, both `floor` and `floors`, a floor outside 0–100, an unknown tier name or status, or a decision with an empty `reason` each fail with a message naming the field;
  - `isShell(file)` follows the project's `shell` globs;
  - `projectFor(file)` resolves by `root`, or by `touchedBy` for mc-service.
  - **Scenarios covered**: US1-AC5, US2-AC4
  - **Verify RED**: `node --test scripts/__tests__/coverage-policy.test.mjs` → expected: fails with `Cannot find module '../lib/coverage/policy.mjs'`
  - **Result**: RED: `ERR_MODULE_NOT_FOUND … scripts/lib/coverage/policy.mjs`.
- [X] T012 Implement `scripts/lib/coverage/policy.mjs`. Create `scripts/coverage-policy.json` per [contracts/coverage-policy.md](contracts/coverage-policy.md):
  - all seven projects;
  - tiers per data-model.md "Initial tier statuses";
  - shell globs per research R8;
  - `design-system` `floor: 89` (FR-012); every other floor `null`;
  - `decisions: []`.
  Fields per data-model.md **Coverage policy** (`bars.changedLines`, `bars.changedLinesShell`, `raiseDueMargin`, `aspiration`, `projects`, `decisions`) and **Project** (`root`, `measured`, `exclude`, `shell`, `tiers`, `floor`, `floors.nonShell`, `floors.shell`, `touchedBy`). Its `//` header states, for the engineer reading a failure: the two bars, what a floor is, how a `raise due` is applied at close-out (FR-017), that lowering a floor or changing a tier needs a `decisions[]` entry (FR-018, FR-004), and that 75% is an aspiration, not a gate (FR-026).
  (prerequisite: T011 verified RED)
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-policy.test.mjs` → expected: `# fail 0`; and `node -e "JSON.parse(require('fs').readFileSync('scripts/coverage-policy.json'))"` exits 0
  - **Result**: GREEN: `tests 12, pass 12, fail 0`. `.gitignore` gains `!scripts/coverage-policy.json` (its `coverage*.json` rule would have hidden the file; `git check-ignore -v` now shows the negation). design-system floor recorded as 76 with an `initial-floor` decision (see T015).
- [X] T013 [P] Test the collection wrapper in `scripts/__tests__/coverage-run.test.mjs`. `node scripts/coverage-run.mjs --project <p> --tier <t> --tool <name> [--jest-json <file>] -- <command…>`:
  - runs the command with inherited stdio and **exits with its exit code**;
  - rewrites `coverage/<p>/<t>/lcov.info` to repository-relative, filtered paths (T009, T012);
  - writes `coverage/<p>/<t>/manifest.json` per data-model.md **Coverage result** (`project`, `tier`, `outcome`, `suites`, `tool`, `source`, `flaky`), with `outcome` = `passed`/`failed` from the exit code;
  - for Jest, `suites.runtimeErrors` > 0 gives `errored` (R13);
  - an unknown flag exits 2 (contract CLI rule);
  - a missing LCOV after a passing command gives `errored` and exit 1, never a passing manifest.
  - Uses fixture commands (`node -e …`) that write a small LCOV.
  - **Scenarios covered**: US3-AC2, US3-AC3
  - **Verify RED**: `node --test scripts/__tests__/coverage-run.test.mjs` → expected: fails with `Cannot find module` / `ENOENT scripts/coverage-run.mjs`
  - **Result**: RED: `tests 7, pass 0, fail 7`.
- [X] T014 Implement `scripts/coverage-run.mjs`, writing the manifest fields of data-model.md **Coverage result** (`project`, `tier`, `outcome`, `suites`, `tool`, `source`, `flaky`; no `sha`) (prerequisite: T013 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-run.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN: `tests 7, pass 7, fail 0` (one fixture corrected: design-system measures `components/**`, not `src/`). The wrapper also expands a literal `{coverageDir}` in the command, so configs need no shell.

### Per-project collection (config; each task verifies its own LCOV)

Each project's `coverage` configuration wraps its tier command in `node <root>/scripts/coverage-run.mjs --project <p> --tier <t> --tool <tool> -- …`. Its `outputs` is `{workspaceRoot}/coverage/{projectName}/<tier>`, in the form T005 chose. The tool's own excludes must equal the policy's `exclude`; T047 guards that.

- [X] T015 [P] **design-system**: `packages/design-system/project.json` `test` gets a `coverage` configuration (Jest `--coverage --coverageProvider=babel --coverageReporters=lcovonly --coverageDirectory=<root>/coverage/design-system/unit --json --outputFile=…`). `packages/design-system/jest.config.js` gets `collectCoverageFrom` matching the policy.
  - **Done when**: `pnpm nx run design-system:test:coverage --output-style=static` passes and `coverage/design-system/unit/lcov.info` has only `SF:packages/design-system/…` non-test paths, and the manifest says `outcome: passed`.
  - **Result**: `nx run design-system:test:coverage` → 15 suites / 144 tests passed; LCOV 44 files under `packages/design-system/`; manifest `passed`, `suites {total 15, runtimeErrors 0}`. **Provider revised to Istanbul (`--coverageProvider=babel`)**: V8 counted 178 comment, 117 blank and 80 import/type lines (TypeScript `interface` bodies) as uncovered (77.5%, meaningless); research R2 updated. Istanbul: 357/469 = **76.12%**. The 2026-12-07 evidence doc gives 357/399 = 89.5%, measured without `collectCoverageFrom`, i.e. leaving out the 70 lines of files no test loads. Floor set to 76 with a decision; FR-012 annotated in spec.md.
- [X] T016 [P] **mcm-app unit** (R2, R13):
  - in `frontend/mcm-app/package.json` `jest`: add `'^@/(.*)$': '<rootDir>/src/$1'` to `moduleNameMapper`; remove `coverageThreshold`; set `collectCoverageFrom` to the policy's measured minus exclude; remove the `test:coverage` npm script;
  - in `frontend/mcm-app/project.json`: a `test` `coverage` configuration (Istanbul provider, LCOV, `--json --outputFile` for the suite count).
  - **Done when**:
    - `pnpm nx run mcm-app:test:coverage --output-style=static -- --maxWorkers=1` passes;
    - `zod-jitless` passes under coverage (it counts only zod's probe, feature 089);
    - the manifest's `suites.total` equals plain `nx test mcm-app`'s suite count, with `runtimeErrors: 0`;
    - running `npx jest --listTests` from the repository root with `--rootDir frontend/mcm-app` resolves `@/` with no "Cannot find module '@/…'".
  - **Result**: `nx run mcm-app:test:coverage -- --maxWorkers=2` → 171 suites / 1838 tests passed in 49 s (zod-jitless among them); manifest `passed`, `suites {total 171, runtimeErrors 0}`, equal to `jest --listTests` (171). LCOV 233 files, all `SF:frontend/mcm-app/src/…`; **3744/5657 = 66.18%** (the evidence doc's 3,745/5,657). `jest --rootDir frontend/mcm-app --listTests` from the repository root: 0 "Cannot find module '@/".
- [X] T017 [P] **mcm-app integration, in-process half**: `frontend/mcm-app/jest.integration.config.js` gets the same `collectCoverageFrom`. `frontend/mcm-app/project.json` `test:integration` gets a `coverage` configuration writing tier `integration` (`source: in-process`).
  - **Done when**: `pnpm nx show project mcm-app --json | node -e "const t=JSON.parse(require('fs').readFileSync(0)).targets['test:integration'];process.exit(/coverageProvider=babel/.test(JSON.stringify(t.configurations?.coverage))?0:1)"` exits 0. It needs the live stack, so CI (T033) is where it runs.
  - **Result**: `collectCoverageFrom` mirrors the unit tier; the Done-when probe exits 0. Runs in CI (T033).
- [X] T018 [P] **movie-mcp**: in `mcp-servers/movie-mcp/pyproject.toml`, `[tool.coverage.run] source=["src"]`, `relative_files=true`, `omit=["tests/*"]`. In `mcp-servers/movie-mcp/project.json`, `coverage` configurations on `test` (tier `unit`) and `test:integration` (tier `integration`): `uv run pytest … --cov --cov-report=lcov:<root>/coverage/movie-mcp/<tier>/lcov.info`.
  - **Done when**: `pnpm nx run movie-mcp:test:coverage --output-style=static` passes with an LCOV of `SF:mcp-servers/movie-mcp/src/…` only.
  - **Result**: 25 passed; LCOV 5 files (all of `src/`), every `SF:` under `mcp-servers/movie-mcp/src/`; manifest `passed`. The `test:integration` configuration is the same shape (CI, T033).
- [X] T019 [P] **spreadsheet-mcp**: same as T018 in `mcp-servers/spreadsheet-mcp/{pyproject.toml,project.json}`.
  - **Done when**: `pnpm nx run spreadsheet-mcp:test:coverage --output-style=static` passes with an LCOV under `mcp-servers/spreadsheet-mcp/src/`.
  - **Result**: 34 passed; 6 files under `mcp-servers/spreadsheet-mcp/src/`, 60.4%; manifest `passed`.
- [X] T020 [P] **web-api-mcp**: same as T018 in `mcp-servers/web-api-mcp/{pyproject.toml,project.json}`.
  - **Done when**: `pnpm nx run web-api-mcp:test:coverage --output-style=static` passes with an LCOV under `mcp-servers/web-api-mcp/src/`.
  - **Result**: 23 passed; 4 files under `mcp-servers/web-api-mcp/src/`, 64.1%; manifest `passed`.
- [X] T021 [P] **movie-assistant**: `[tool.coverage.run]` as in T018. `coverage` configurations on `test` (tier `unit`), `test:golden` (tier `golden`) and `test:integration` (tier `integration-live`, informational; consumed by US5) in `agents/movie-assistant/{pyproject.toml,project.json}`.
  - **Done when**: `pnpm nx run movie-assistant:test:coverage` and `LLM_CASSETTE_MODE=replay pnpm nx run movie-assistant:test:golden:coverage` both pass with LCOVs under `agents/movie-assistant/src/`.
  - **Result**: unit 1341 passed / 1 skipped (pre-existing), 46 files, 92.3%; golden (replay) 51 passed, 46 files, 28.4%; both under `agents/movie-assistant/src/`, manifests `passed`.
- [X] T022 [P] **mc-service unit**: `backend/mc-service/project.json` `test:unit` `coverage` configuration: `cargo llvm-cov --manifest-path backend/mc-service/Cargo.toml -p mc-service --lib --lcov --output-path coverage/mc-service/unit/lcov.info --ignore-filename-regex '/tests/'`, wrapped by `coverage-run.mjs`. Install locally with the pinned cargo-llvm-cov release binary and `rustup component add llvm-tools-preview`.
  - **Done when**: `pnpm nx run mc-service:test:unit:coverage --output-style=static` passes, and the LCOV has `SF:backend/mc-service/src/…` with no line after any file's `#[cfg(test)] mod` (T009's filter).
  - **Result**: configuration added (`--output-path {coverageDir}/lcov.info`, tool `cargo-llvm-cov`). **Not runnable locally**: `llvm-tools-preview` for rustc's LLVM 23 cannot be fetched (static.rust-lang.org and apt.llvm.org do not resolve in this VM; bookworm's LLVM is too old for the profile format). Verified in CI by T031's first run.
- [X] T023 Test the integration guard's coverage mode in `scripts/__tests__/mc-service-integration-guard.test.mjs`. Create it (no test exists for the guard today). Add an injectable runner seam to the guard first (export a `run(argv, {spawn})` and keep the CLI entry as a thin caller) so the test can record the commands without invoking cargo. With `--coverage`:
  - each binary runs as `cargo llvm-cov --no-report --test <bin> -- --test-threads=1`;
  - then `cargo llvm-cov report --lcov --output-path coverage/mc-service/integration/lcov.info` runs once;
  - a binary that runs 0 tests still fails (the existing rule);
  - without `--coverage` the commands are byte-identical to today (FR-005).
  - **Scenarios covered**: US3-AC1, US3-AC4
  - **Verify RED**: `node --test scripts/__tests__/mc-service-integration-guard.test.mjs` → expected: the `--coverage` cases fail (`expected cargo llvm-cov …, got cargo test …`)
  - **Result**: seam is a pure `plan(argv, {binaries, env})` plus `verdict(captured, n)` rather than `run(argv, {spawn})`: it records the commands without a fake spawn. The binaries keep running in ONE cargo invocation (as today), so the single `--test-threads=1` pin that `mc-service-lint-all-targets.guard.test.mjs` counts is unchanged. RED: `does not provide an export named 'plan'` (link error, so `main()` never ran).
- [X] T024 Implement `--coverage` in `scripts/mc-service-integration-guard.mjs`, and add a `coverage` configuration on `backend/mc-service/project.json` `test:integration` that passes it through `coverage-run.mjs` (tier `integration`) (prerequisite: T023 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/mc-service-integration-guard.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN, `# pass 25 / # fail 0` over this test, `mc-service-lint-all-targets.guard` (13) and `feature-outcomes-config.guard`; `--selftest` OK. The report is written to `$COVERAGE_RUN_DIR/lcov.info`, with `coverage/mc-service/integration` as the default. Live run in CI (T032).

### BFF container half (research R4)

- [X] T025 [P] Test the coverage flush handler in `frontend/mcm-app/tests/unit/bff-server-coverage-flush.test.ts`. Model it on `bff-server-adapter.test.ts`, which spawns `node server.js` with `NODE_PATH`:
  - with `NODE_V8_COVERAGE=<tmp>` set, sending `SIGUSR2` writes a new `coverage-*.json` into `<tmp>` and the process **keeps serving** (a second request still answers);
  - without `NODE_V8_COVERAGE`, `process.listenerCount('SIGUSR2')` reported by the child is `0`.
  - **Scenarios covered**: US3-AC1 (mcm-app integration counted), FR-005
  - **Verify RED**: `cd frontend/mcm-app && npx jest tests/unit/bff-server-coverage-flush.test.ts --maxWorkers=1` → expected: 1 failing, `no coverage file written after SIGUSR2`
  - **Result**: RED as expected, `1 failed, 1 passed`, `no coverage file written after SIGUSR2` (the default SIGUSR2 action terminated the server).
- [X] T026 Implement the handler in `frontend/mcm-app/server.js`: `if (process.env.NODE_V8_COVERAGE) process.on('SIGUSR2', () => require('node:v8').takeCoverage())`, with a comment on why it is inert in production (prerequisite: T025 verified RED).
  - **Verify GREEN**: same command → expected: `Tests: 2 passed`; then `npx jest tests/unit/bff-server-adapter.test.ts tests/unit/bff-server-trust-proxy.test.ts --maxWorkers=1` still passes
  - **Result**: GREEN, 3 suites / 25 tests (flush test + adapter + trust-proxy). `openwiki/gotchas/expo-router-and-transport-traps.md` (resource `server.js`) refreshed and recorded in the same PR (V17).
- [X] T027 [P] `frontend/mcm-app/Dockerfile`: add `ARG EXPORT_SOURCE_MAPS=false`; the builder's `npx expo export --platform web` adds `--source-maps` only when it is `true`. `frontend/mcm-app/project.json` `docker-build` forwards `--build-arg EXPORT_SOURCE_MAPS=${EXPORT_SOURCE_MAPS:-false}`.
  - **Done when**: a default build's `/app/runtime/dist` has **no** `*.map` (`docker run --rm --entrypoint sh <img> -c 'find /app/runtime/dist -name "*.map" | wc -l'` prints `0`), and the `true` build has server and client maps. Verified within T006. `docker rmi` both images.
  - **Result**: ARG + forwarding added. **Premise corrected**: a default build is NOT map-free: `mcm-bff:latest` from main already ships 38 server function `*.map` (Expo writes them unconditionally). `EXPORT_SOURCE_MAPS=true` adds the client maps (40 in total). The production image is therefore unchanged by this feature (FR-005), which is what matters. Spike image removed.
- [X] T028 [P] `frontend/mcm-app/scripts/convert-v8-coverage.mjs` (MCR): `--v8 <dir> --dist <dir> --out <lcov> [--browser <dir>]`.
  - It maps raw V8 coverage through the bundle's source maps, then rewrites sources to `frontend/mcm-app/src/…`, keeps only the policy's `measured` minus `exclude`, and writes LCOV.
  - A V8 directory with no coverage files exits 1 with `no V8 coverage in <dir>`. It is never an empty success.
  - **Done when**: it produces the mapped LCOV in T006, and `node frontend/mcm-app/scripts/convert-v8-coverage.mjs --v8 /nonexistent …` exits 1 with that message.
  - **Result**: `--v8 /nonexistent` → `no V8 coverage in /nonexistent`, exit 1. Produces the mapped LCOV in T006 (after filling `sourcesContent`).
- [X] T029 `infrastructure-as-code/docker/bff/`: a CI-only compose override (the file `app-e2e` already layers for the dev BFF, or a new `compose.coverage.yaml` it adds with `-f`). It sets `NODE_V8_COVERAGE=/coverage` on `bff-nonsecure` and mounts a job-private host directory there.
  - **Done when**: `docker compose … config` with the override shows the env var and the mount, and without it shows neither.
  - **Result**: `infrastructure-as-code/docker/bff/compose.coverage.yaml` sets `NODE_V8_COVERAGE=/tmp/v8-coverage`; **no mount** (deviation): the image runs as non-root `mcm`, and memory/R4 show bind mounts are unreliable from a containerised runner, so the directory is collected with `docker cp` after SIGUSR2. `docker compose … -f compose.coverage.yaml config` shows the variable on `mcm-bff-service-nonsecure` (merging into the included service); without it: 0 occurrences.

### CI wiring (report-only)

- [X] T030 `.forgejo/workflows/app-ci.yml` job `affected`: split the nx step into
  - `nx affected --target=lint,typecheck,bundle-budget …`, unchanged otherwise;
  - `nx affected --target=test,test:golden --configuration=coverage --base=origin/main --head=HEAD --exclude=mc-service` with `LLM_CASSETTE_MODE: replay` (R6).
  Then add an `actions/upload-artifact@v3` step, `if: always()`, name `coverage-affected`, path `coverage/`, `if-no-files-found: ignore`. The gate decides what is missing, not the upload.
  - Keep the `--json --outputFile` report that `feature-outcomes.config.json` reads (`mcm-outcomes-nx-affected.json`) and its exact step name, or update the config and its guard together.
  - **Done when**: `node --test scripts/__tests__/feature-outcomes-config.guard.test.mjs scripts/__tests__/app-ci-*.guard.test.mjs` passes.
  - **Result**: kept ONE step under its existing name (the outcomes config references it) running two nx invocations, both always run, the step fails if either did. Upload `coverage-affected`, `retention-days: 7`. Guards: feature-outcomes-config, app-ci-*, upload-artifact-retention pass.
- [X] T031 `app-ci.yml` job `mc-service-checks`: the unit step runs `pnpm nx run mc-service:test:unit:coverage`. Install cargo-llvm-cov, pinned version and sha256, plus `llvm-tools-preview` before it. Upload `coverage-mc-service-checks` (`if: always()`).
  - **Done when**: `node --test scripts/__tests__/mc-service-lint-all-targets.guard.test.mjs scripts/__tests__/feature-outcomes-config.guard.test.mjs` passes, and the job's step names match the outcomes config.
  - **Result**: `scripts/ci-install-cargo-llvm-cov.sh` pins **v0.9.2** (19 days old; v0.9.3/0.9.4 are inside the 3-day supply-chain cooldown or days old) with the sha256 GitHub publishes for the musl asset, then `rustup component add llvm-tools-preview` for rust-toolchain.toml's channel. Step ids unchanged (`mc-service-unit`). Live verification: the first CI run.
- [X] T032 `app-ci.yml` jobs `mc-service-checks-integration` and `app-e2e` (mc-service step): inside the `rust:1-bookworm` container, install `llvm-tools-preview` and the pinned cargo-llvm-cov, then run the guard with `--coverage` through `coverage-run.mjs`. Upload `coverage-mc-service-checks-integration` and include `coverage/mc-service/integration` in `coverage-app-e2e`.
  - **Done when**: the YAML parses (`node -e "require('yaml').parse(require('fs').readFileSync('.forgejo/workflows/app-ci.yml','utf8'))"`), and `node --test scripts/__tests__/app-ci-*.guard.test.mjs` passes.
  - **Result**: the docker run is wrapped by `coverage-run.mjs` ON THE HOST (Debian's Node 18 in the rust container lacks `path.matchesGlob`); inside, the installer then `guard --coverage`, with a trap that hands `/work/coverage` back to the workspace owner. Both copies changed identically (the lint-all-targets guard's equality). The guard passes `--remap-path-prefix` so SF paths are workspace-relative (the container sees `/work`). `app-e2e-bff-coverage` recorded on the step backstop.
- [X] T033 `app-ci.yml` job `app-e2e`:
  - the MCP integration steps call `:test:integration:coverage`;
  - the BFF integration step calls `mcm-app:test:integration:coverage`;
  - the image build passes `EXPORT_SOURCE_MAPS=true`;
  - the dev BFF comes up with T029's override;
  - after the BFF integration step, an `if: always()` step sends `docker kill -s USR2 <bff container>`, copies `dist/` out (`docker cp`), and runs T028 through `coverage-run.mjs --project mcm-app --tier integration-container` into `coverage/mcm-app/integration-container/`;
  - `coverage-app-e2e` is uploaded with `if: always()`.
  - Keep every existing `--junitxml`/`--json` report flag and step name that `feature-outcomes.config.json` reads.
  - **Done when**: `node --test scripts/__tests__/app-e2e-env.guard.test.mjs scripts/__tests__/feature-outcomes-config.guard.test.mjs scripts/__tests__/app-ci-*.guard.test.mjs` passes.
  - **Result**: all six bullets done; report flags and step names kept. Guards pass (app-e2e-env, feature-outcomes-config, app-ci-*). `argv-mutating-default.guard` now records `coverage-run.mjs` (it had been failing since T013).
- [X] T034 Test the gate's report mode in `scripts/__tests__/coverage-gate.test.mjs` (fixtures under `scripts/__tests__/fixtures/coverage/`).
  - `--report-only` prints each measured project's gated figure (shell/non-shell for mcm-app) and each tier's contribution, and always exits 0.
  - An unknown flag exits 2.
  - **Scenarios covered**: US3-AC1
  - **Verify RED**: `node --test scripts/__tests__/coverage-gate.test.mjs` → expected: fails with `ENOENT scripts/coverage-gate.mjs`
  - **Result**: RED, `Cannot find module …/scripts/coverage-gate.mjs` (4 tests). Fixtures are generated into a temp dir: the repo ignores `lcov.info` and `coverage/`.
- [X] T035 Implement `scripts/coverage-gate.mjs` (CLI, argument validation, result loading, per-project union through T009, figures) and `scripts/lib/coverage/report.mjs` (text rendering) (prerequisite: T034 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-gate.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN `# pass 4`, including the container-half rule from T006. Real local results print all seven projects (mcm-app 66.2%, non-shell 67.5%, shell 11.0%; design-system 76.1%; movie-assistant 92.5%; movie-mcp 48.7%; spreadsheet 60.4%; web-api 64.1%; mc-service not measured locally).
- [X] T036 `app-ci.yml`: new job `coverage`.
  - `needs: [changes, affected, mc-service-checks, mc-service-checks-integration, app-e2e]`, `if: always()`, `runs-on: ubuntu-latest`, `timeout-minutes: 15`.
  - Steps: checkout with `fetch-depth: 0`; setup-node 26.14.0; `actions/download-artifact@v3` for all `coverage-*` (T007); `node scripts/coverage-gate.mjs --results <dir> --base origin/main --report-only` (T034); the failure-digest step.
  - `trigger-cd`'s `needs` is unchanged. The new context `app-ci / coverage` falls under the required `app-ci*` glob (FR-030).
  - **Done when**: the YAML parses, `node --test scripts/__tests__/app-ci-trigger-cd.guard.test.mjs` passes, and the job carries the standard `Publish failure digest` step (its own guard passes).
  - **Result**: job added; `download-artifact` v3 pinned to `9bc31d5c…` (the v3 tag, as upload's `ff15f030…` is). `mcm-ci-failures`/`ci-failures` `keepNewest` raised 650 → 700 (25 runs × 27 bundle-publishing jobs), as `registry-retention.test.mjs` requires. All 2847 script tests pass bar one known timing flake (`cc-usage-hook` Stop < 1 s under load).
- [X] T037 **Open the PR as WIP** (from a real branch: `git push origin HEAD:114-test-coverage-gates`, then `node scripts/forge-pr.mjs open`), titled `feat(ci): test coverage gates (item #1207) [Partial Feature]`. Its first CI run:
  - proves T007 (artifact download);
  - proves every project's LCOV is produced in CI;
  - produces the **bootstrap measurement** for T049.
  - Record here the PR number, the run id, and each project's gated figure from the `coverage` job log.
  - **Done when**: the `coverage` job ran with all seven projects measured. Any missing project is fixed before Phase 3.
  - **Result** (2026-12-09): PR **#1208**; first runs 9290 (`e3d5be05`: `sast` and `app-e2e` failed; fixed by the serde_json bump and `singleOutputFile`) and **9295** (`ccfa8889`: all required checks green). Gated figures from run 9295's PR comment and published verdict: mcm-app 82.8% non-shell / 11% shell (unit 66.2%, integration 36.1%); design-system 76.1%; mc-service 78.6% (unit 42.3%, integration 66.2%); movie-assistant 92.4% (unit 92.4%, golden 28.4%); movie-mcp 78.2% (unit 48.7%, integration 64.9%); spreadsheet-mcp 64% (unit 60.4%, integration 36.8%); web-api-mcp 76.6% (unit 64.1%, integration 64.7%). All seven measured. Informational: movie-assistant integration-live 72%; mcm-app `e2e-web-gate` **not measured** (no LCOV after the convert step). Its job log is unreadable, so `coverage-run.mjs` now tees the command's stderr and puts the exit code and last stderr line into the manifest reason, and the converter tolerates a missing browser directory and adds browser files one at a time. The next run's comment names the cause. This tier is informational and gates nothing.

**Checkpoint**: every project is measured in CI and reported, and nothing is gated yet.

---

## Phase 3: User Story 1 — Changed code must be tested (Priority: P1) 🎯 MVP

**Goal**: a PR fails when fewer than 80% of a project's changed executable lines, or 50% of its changed shell lines, are covered by gated tiers. The failure lists the lines.

**Independent Test**: a fixture diff adding an untested function fails and lists its lines. Adding coverage of those lines from any gated tier passes.

### Tests for User Story 1 ⚠️

- [X] T038 [P] [US1] Test changed-line extraction in `scripts/__tests__/coverage-diff-lines.test.mjs`. It covers `scripts/lib/coverage/diff.mjs` over a temporary git repository built in the test:
  - added and modified lines are reported per file;
  - a pure rename reports no lines (`--find-renames`);
  - a deletion-only change reports none;
  - the base is the merge-base;
  - JS/TS blank and comment-only lines (`//`, `/* … */`, ` * …`) are dropped.
  - **Scenarios covered**: US1-AC7, the edge cases for renames and moves
  - **Verify RED**: `node --test scripts/__tests__/coverage-diff-lines.test.mjs` → expected: fails with `Cannot find module '../lib/coverage/diff.mjs'`
  - **Result**: RED, `Cannot find module '…/scripts/lib/coverage/diff.mjs'`. 5 cases over a real temp git repo, including a main-only commit after the branch point (proves the merge-base).
- [X] T039 [P] [US1] Extend `scripts/__tests__/coverage-gate.test.mjs` with changed-lines cases. Each uses a fixture LCOV and a diff file through `--diff-file` (a test seam):
  - 80% covered passes (US1-AC1);
  - 3 of 5 fails with the contract message listing each uncovered `file:line` (US1-AC2, SC-008);
  - a line hit only by tier `integration` counts (US1-AC3);
  - a line hit only by an informational tier does not count (US1-AC4);
  - shell-only changes judged at 50%, failing at 1 of 3 and passing at 2 of 4 (US1-AC5);
  - mixed shell and non-shell changes each judged on their own bar, both required (US1-AC6);
  - no executable changed lines passes (US1-AC7, FR-009);
  - two changed lines with one uncovered fails listing that one line (edge case);
  - two projects, one failing, fail the whole check (edge case);
  - a changed in-scope file absent from every LCOV fails "not measured" (R7).
  - **Scenarios covered**: US1-AC1 to US1-AC7
  - **Verify RED**: `node --test --test-name-pattern "changed lines" scripts/__tests__/coverage-gate.test.mjs` → expected: ≥10 failing (the gate has no changed-lines logic yet). Node's flags go **before** the path.
  - **Result**: RED, `node --test --test-name-pattern "changed lines" …` → `# fail 10`. One regex aligned to the contract, which labels every verdict `(non-shell)`/`(shell)`.

### Implementation for User Story 1

- [X] T040 [US1] Implement `scripts/lib/coverage/diff.mjs` (`git diff --unified=0 --find-renames --diff-filter=AMR <merge-base>...HEAD`, hunk parsing, JS/TS comment filter) (prerequisite: T038 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-diff-lines.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN `# pass 5`. `parseDiff` is exported for the `--diff-file` seam; block-comment state is carried across added lines within a hunk.
- [X] T041 [US1] Implement the changed-lines gate in `scripts/coverage-gate.mjs` and `scripts/lib/coverage/classify.mjs` (FR-006 to FR-009), using `bars.changedLines` and `bars.changedLinesShell` from data-model.md **Coverage policy**. Add `--diff-file` (test only) and enforcement on by default, `--report-only` off (prerequisite: T039 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-gate.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN `# pass 14` (4 report-mode + 10 changed-lines). A touched project with a missing or failed gated tier also fails (the integrity rule US3 extends). Shell bar applies wherever the policy lists shell globs (mcm-app, mc-service `src/main.rs`); the shell/non-shell FLOOR split stays mcm-app's only.
- [X] T042 [US1] `app-ci.yml` `coverage` job: drop `--report-only`, so the changed-lines gate enforces. The floor gate stays off until T049 records floors: `--floors=report` until then. Remove that flag in T049.
  - **Done when**: `node --test scripts/__tests__/coverage-gate.test.mjs` passes, and the PR's next run shows a changed-lines verdict per touched project.
  - **Result**: Done: the `Coverage check` step runs `--floors=report` (no `--report-only`) on PRs; `coverage-gate.test.mjs` 40/40. The per-project changed-lines verdict is read on the next PR run (see T037).

**Checkpoint**: US1 enforced on the PR.

---

## Phase 4: User Story 2 — Coverage cannot silently decline (Priority: P1)

**Goal**: each project has a floor. Going below it fails. A raise is reported as due at floor + 2. Lowering a floor needs a recorded decision.

**Independent Test**: fixture results below a floor fail and name the project, the floor and the measured value. A floor lowered without a `decisions[]` entry fails.

### Tests for User Story 2 ⚠️

- [X] T043 [P] [US2] Extend `scripts/__tests__/coverage-gate.test.mjs` with floor cases. The policy fields come from data-model.md **Project** (`floor`, `floors.nonShell`, `floors.shell`) and **Coverage policy** (`raiseDueMargin`).
  - at or above the floor passes (US2-AC1);
  - below fails with `FAIL <p> floor: gated X% < floor Y%` and the per-tier figures (US2-AC2, FR-015);
  - deleting covered code while staying at or above the floor passes (US2-AC3);
  - a `null` floor fails `no recorded floor` (US2-AC4, FR-019);
  - mcm-app's two floors are judged separately (FR-011);
  - floor + 2 passes with `NOTE … raise due … (to N)`, where N is rounded down (US2-AC5, FR-016);
  - a project that is measured but untouched is judged on the floor only (R7);
  - the 75% `aspiration` is shown as a reference column and never fails a project, even one at 10% (FR-026).
  - **Scenarios covered**: US2-AC1 to US2-AC5
  - **Verify RED**: `node --test --test-name-pattern "floor" scripts/__tests__/coverage-gate.test.mjs` → expected: ≥8 failing
  - **Result**: RED `# fail 14` over `floor|policy` (9 floor cases, including `--floors=report` never failing).
- [X] T044 [P] [US2] Extend `scripts/__tests__/coverage-gate.test.mjs` with policy-change cases. They use a base policy file through `--base-policy-file` (a test seam) and data-model.md **Policy decision** (`project`, `field`, `from`, `to`, `reason`).
  - a floor lowered 90 → 88 with no entry fails `policy: floor of <p> lowered 90 → 88 with no decisions[] entry` (US2-AC7, FR-018);
  - the same change with a matching entry passes;
  - a tier status changed gated → informational with no entry fails (FR-004);
  - an edited or removed earlier decision fails as append-only;
  - with no policy at the base (bootstrap), a floor below its FR-014 lower bound needs an `initial-floor` decision (FR-014).
  - **Scenarios covered**: US2-AC7, FR-004, FR-014, FR-018
  - **Verify RED**: `node --test --test-name-pattern "policy" scripts/__tests__/coverage-gate.test.mjs` → expected: ≥5 failing
  - **Result**: RED within the same 14. The bootstrap case uses an absent `--base-policy-file` (main has no policy yet).

### Implementation for User Story 2

- [X] T045 [US2] Implement the floor gate and raise-due in `scripts/coverage-gate.mjs` (FR-010, FR-011, FR-015, FR-016, FR-019) (prerequisite: T043 verified RED).
  - **Verify GREEN**: `node --test --test-name-pattern "floor" scripts/__tests__/coverage-gate.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN. Floors judge every project whose gated tiers ALL reported, touched or not; an untouched project with a partial result (mc-service unit runs on every PR, integration only on Rust/app changes) prints `NOTE … floor not judged` rather than failing on a partial figure. The US1 test helper runs `--floors=report` (floors are not under test there and are null until T049).
- [X] T046 [US2] Implement the merge-base policy comparison in `scripts/lib/coverage/policy.mjs`: `git show <merge-base>:scripts/coverage-policy.json`, where absent means bootstrap (FR-004, FR-014, FR-018) (prerequisite: T044 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-gate.test.mjs scripts/__tests__/coverage-policy.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN `# pass 68` across the six coverage suites. `compareWithBase` + `policyAtMergeBase` in policy.mjs; `INITIAL_FLOOR_LOWER_BOUNDS` carries FR-012/FR-014's values (design-system's 76 < 89 is covered by its existing `initial-floor` decision).
- [X] T047 [P] [US2] Test and implement the policy guard `scripts/__tests__/coverage-policy.guard.test.mjs`, following [contracts/coverage-policy.md](contracts/coverage-policy.md) "Guards" 1–5:
  - roots are Nx project roots and matched by `changes.app` (FR-021);
  - each gated or informational tier has a producing `:coverage` step and an artifact upload in `app-ci.yml`, and each not-measured tier has none;
  - `exclude` agrees with the Jest `collectCoverageFrom`, coverage.py `omit` and llvm-cov `--ignore-filename-regex`;
  - no mc-service non-test code follows a `#[cfg(test)] mod`;
  - `decisions[]` is append-only.
  - **Mutation RED**: temporarily remove `'packages/**'` from `changes.app`, and separately set movie-mcp `tiers.integration` to `not-measured`. Each time, `node --test scripts/__tests__/coverage-policy.guard.test.mjs` → expected: 1 failing, naming the project. Revert.
  - **Verify GREEN**: same command on the real tree → expected: `# fail 0`
  - **Result**: GREEN, 10/10 on the real tree. Mutation RED, each 1 failing naming the project: `packages/**` removed from changes.app → design-system; movie-mcp `tiers.integration` = not-measured → movie-mcp (produced in app-e2e); also the upload renamed → mc-service. Guard 2 found a REAL gap on first write: `mc-service-checks-integration` measured integration coverage and uploaded nothing — fixed with a `coverage-mc-service-checks-integration` upload. The coverage machinery (policy, gate, run, lib, llvm-cov installer) added to `changes.app`. Guard 5 compares with origin/main's merge-base when present; the coverage job enforces it on every PR either way.
- [X] T048 [US2] Add the close-out floor-raise step (FR-017) to the Completion Checklist in `docs/templates/feature-test-tasks-template.md`: "For each `raise due` the coverage check reports on the final PR run, raise that project's floor in `scripts/coverage-policy.json` to the reported value." If `scripts/check-speckit-overrides.mjs` pins the checklist text, update its expectation at the cause.
  - **Done when**: `node scripts/check-speckit-overrides.mjs` exits 0.
  - **Result**: Done: `node scripts/check-speckit-overrides.mjs` exit 0 (the checklist is not pinned). The `≥70% line coverage` wording on the unit line now points at the `app-ci / coverage` check.
- [X] T049 [US2] **Record the initial floors** (FR-012 to FR-014, research R11) in `scripts/coverage-policy.json` from T037's CI measurement, rounded down:
  - design-system stays 89;
  - mcm-app gets `floors.nonShell` and `floors.shell`;
  - any value below its FR-014 lower bound (mcm-app non-shell 67, shell 10, movie-assistant 90, movie-mcp 48, spreadsheet-mcp 60) gets an `initial-floor` decision with the reason.
  Then remove `--floors=report` from the `coverage` job.
  - **Done when**: the next PR run's `coverage` job judges every floor and passes, and the recorded values are listed here with the run id.
  - **Recorded** (2026-12-09, from run 9295): mcm-app `floors` non-shell **82**, shell **10**; design-system **76** (unchanged, see its decision); mc-service **78**; movie-assistant **92**; movie-mcp **78**; spreadsheet-mcp **63**; web-api-mcp **76**. Rounded down, except where the published figure is a whole number at one decimal (`64`, `11`): the gate compares the unrounded percentage, so a displayed 64.0 may be 63.95. Those two take the integer below. Every value is at or above its FR-014 lower bound, so no `initial-floor` decision is needed. `--floors=report` removed from both judging branches of the `Coverage check` step.
  - **Result** (2026-12-09): run 9309 on `3dacfdb6` judged every floor: all seven pass (comment "Floor" column filled; verdict `pass`). The same run measured the informational `e2e-web-gate` tier for the first time (non-shell 86.3%, shell 50%) after the converter change. Container-tier figures (mcm-app integration 36.1%, web-api-mcp integration 64.7%) are identical to run 9295 on `ccfa8889`, whose measured source is unchanged. That is supporting evidence for T050; it is not the same-commit re-run T050 asks for.
- [X] T050 [US2] **Determinism evidence** (FR-003, R12):
  - **In-process tiers**: run `movie-mcp`, `spreadsheet-mcp`, `design-system` and `movie-assistant` (unit and golden) coverage twice locally with `--skip-nx-cache`, and compare each pair with `scripts/coverage-diff.mjs`.
  - **Container tiers**: compare the BFF container half and web-api-mcp integration across two CI runs of the **same commit**. This needs one CI re-run of an unchanged head, approved by the operator; ask before dispatching it.
  - Any differing tier moves to `informational` with a decision and a re-measured floor.
  - **Done when**: each tier's result is recorded here.
  - **Partial result (in-process, 2026-12-09, at 24d1d5cc)**: movie-mcp, spreadsheet-mcp, design-system, movie-assistant unit and movie-assistant golden, each run twice with `--skip-nx-cache`: both runs `passed`, and `coverage-diff.mjs` exit 0 for all five pairs (DA sets identical). Instrument checked: a cross-project pair and a mutated copy both report differences (132 for the mutation). **Container tiers pending**: they need one same-commit CI re-run, which awaits operator approval.
  - **Result (container tiers, 2026-12-09)**: by operator decision, recorded from two existing runs instead of a same-commit re-run: run 9295 (`ccfa8889`) and run 9309 (`3dacfdb6`). The measured source of both tiers did not change between the commits; the diff touches only the coverage scripts, the E2E converter, the policy, the workflow and documents. mcm-app integration 36.1% and web-api-mcp integration 64.7% are identical in both runs, as are every other gated figure (mcm-app 82.8% / shell 11%, design-system 76.1%, mc-service 78.6%, movie-assistant 92.4%, movie-mcp 78.2%, spreadsheet-mcp 64%, web-api-mcp 76.6%). The figures are compared at one decimal, as published; no tier moves to informational.

**Checkpoint**: US1 and US2 enforced; floors recorded.

---

## Phase 5: User Story 3 — Every project is measured the same way (Priority: P2)

**Goal**: a gated figure for every project, the same exclusions everywhere, and failure on any missing result. The figures are visible on the PR and posted to the proposal on merge.

**Independent Test**: a fixture run with one gated tier's manifest missing fails naming the project and the tier. On the real PR, the comment shows seven projects with per-tier contributions.

### Tests for User Story 3 ⚠️

- [X] T051 [P] [US3] Extend `scripts/__tests__/coverage-gate.test.mjs` with integrity cases. The manifest fields come from data-model.md **Coverage result** (`outcome`, `suites`):
  - a touched project missing one gated tier's manifest fails `no coverage result from tier <t>` (US3-AC2, FR-027);
  - an unreadable LCOV fails the same way;
  - `outcome: failed` fails `tests failed in tier <t>` (edge case);
  - `errored` from runtime-error suites fails (R13);
  - an informational tier missing does **not** fail (FR-038);
  - every gated tier present → per-tier contribution rows (US3-AC1, FR-032).
  - **Scenarios covered**: US3-AC1, US3-AC2, US3-AC3
  - **Verify RED**: `node --test --test-name-pattern "integrity" scripts/__tests__/coverage-gate.test.mjs` → expected: ≥6 failing
  - **Result**: RED: 1 of 6 failing — the runtime-error rule (a manifest saying `passed` with `suites.runtimeErrors > 0`). The other five already held from US1's integrity work, recorded rather than broken to manufacture a RED.
- [X] T052 [P] [US3] Test the PR comment and publication in `scripts/__tests__/coverage-gate-publish.test.mjs`. Use an injected `request` (the pattern in `scripts/__tests__/feature-outcomes.test.mjs`):
  - `--comment` creates one comment ending `<!-- mcm-coverage -->`, and a second run edits it in place;
  - the text is redacted through `ci-digest-redact.mjs`;
  - uncovered lines are capped at 50 per project, with a count of the rest;
  - `--publish` PUTs `coverage-verdict.json` to `packages/<owner>/generic/mcm-coverage/<sha>/coverage-verdict.json`;
  - a forge error is one warning line and never changes the exit code;
  - `--from-merge --sha <s>` locates the merged PR via `lib/feature-locator.mjs` and downloads its head's verdict.
  - **Scenarios covered**: US3-AC1, US3-AC5, FR-032, FR-033
  - **Verify RED**: `node --test scripts/__tests__/coverage-gate-publish.test.mjs` → expected: fails (`--comment` is an unknown flag, exit 2)
  - **Result**: RED: `ERR_MODULE_NOT_FOUND` for `lib/coverage/publish.mjs`, and the flags were unknown. Adds a 409 → DELETE → PUT case (a re-run of one commit) and the not-a-merge / never-published skips.
- [X] T053 [P] [US3] Extend `scripts/__tests__/feature-outcomes.test.mjs` with a `coverage` runner case. It reads `coverage-verdict.json` and posts a row per project (gated figure, floor, result). A missing verdict gives `not run` with the reason, never 0. Extend `scripts/__tests__/feature-outcomes-config.guard.test.mjs` to expect job `app-ci/coverage`.
  - **Scenarios covered**: US3-AC5
  - **Verify RED**: `node --test scripts/__tests__/feature-outcomes.test.mjs scripts/__tests__/feature-outcomes-config.guard.test.mjs` → expected: the new cases fail (`unknown runner coverage`, `job app-ci/coverage not configured`)
  - **Result**: RED: the coverage-table case and four config-guard cases failed; 'missing verdict is not run' already held through the generic missing-report path.

### Implementation for User Story 3

- [X] T054 [US3] Implement the integrity rules in `scripts/coverage-gate.mjs` (prerequisite: T051 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-gate.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN: `loadResults` maps `passed` + `suites.runtimeErrors > 0` to `errored`; coverage-gate 40/40.
- [X] T055 [US3] Implement `--comment`, `--publish` and `--from-merge` in `scripts/coverage-gate.mjs`, writing `coverage-verdict.json` with the fields of data-model.md **Coverage verdict** (`sha`, `base`, `result`, `projects[]`, `policyErrors[]`), reusing `forgeRequester`, `tokenFallback` and `redactForPublication` (prerequisite: T052 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-gate-publish.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN: `scripts/lib/coverage/publish.mjs` (commentBody, upsertComment, publishVerdict, mergedVerdict, rawRequester) and the CLI flags `--comment --pr`, `--publish`, `--sha`, `--from-merge`; reporting failures are one warning line each. 12/12 plus coverage-gate 40/40.
- [X] T056 [US3] Add the `coverage` runner in `scripts/lib/test-results/` and `scripts/feature-outcomes.mjs`, and job `app-ci/coverage` in `scripts/feature-outcomes.config.json` (prerequisite: T053 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/feature-outcomes.test.mjs scripts/__tests__/feature-outcomes-config.guard.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN: `scripts/lib/test-results/coverage-verdict.mjs` and its branch in `feature-outcomes.mjs` (its own table; no empty test-count table); config job `app-ci/coverage`. 20/20 plus the config guard. Import graph checked without node_modules (the coverage job has no install).
- [X] T057 [US3] Wire it in `app-ci.yml`'s `coverage` job:
  - on `pull_request`: `--comment --publish` with `CI_DIGEST_TOKEN` and `GITHUB_TOKEN`;
  - on a push to `main`: `--from-merge --sha "$GITHUB_SHA" --out "${{ runner.temp }}"`, then the standard "Post the suite outcomes" step for `app-ci/coverage`.
  In `.forgejo/workflows/registry-retention.yml`, retain `mcm-coverage` like `mcm-ci-failures`.
  - **Done when**: `node --test scripts/__tests__/feature-outcomes-config.guard.test.mjs scripts/__tests__/app-ci-*.guard.test.mjs` passes, and the YAML parses.
  - **Result**: Done: the `Coverage check` step judges, comments and publishes on PRs (PR number and head SHA through env); runs `--from-merge` on pushes to main; the outcomes step sits before the digest. Retention: `mcm-coverage` keepNewest 200 / keepDays 45 in `infrastructure-as-code/forgejo/registry-retention.yaml` (the config the workflow reads; unlisted packages are never deleted). Guards pass (feature-outcomes-config, coverage-policy, registry-retention).

**Checkpoint**: US1–US3 complete; every figure is visible on the PR.

---

## Phase 6: User Story 4 — The documents say only what is enforced (Priority: P3)

**Goal**: no document states a flat 70% gate or a measurement that no job runs; the testing-tiers page lists the guard tier.

**Independent Test**: the quickstart §7 search returns no current-practice hit.

- [X] T058 [P] [US4] Test that no current-practice document states the retired rule. In `scripts/__tests__/coverage-docs.guard.test.mjs`, for the files named by FR-042 and T001, assert:
  - no "≥70%" or "Minimum 70%" coverage wording;
  - no `cargo tarpaulin`;
  - `openwiki/invariants/testing-tiers.md` names a guard tier (FR-043);
  - the constitution and testing-tiers mention that informational figures carry no target (FR-044).
  - **Scenarios covered**: US4-AC1 to US4-AC3
  - **Verify RED**: `node --test scripts/__tests__/coverage-docs.guard.test.mjs` → expected: ≥8 failing (one per stale file)
  - **Result**: RED: 16 failing across all 10 files (≥8). The sweep missed `docs/MCM-Learnings.md:141,237,542`: each restated the 70% minimum (as a constitution summary or as 'not a CI gate'), so they were corrected too. The regex never matches a bare '70%'.
- [X] T059 [US4] (prerequisite: T058 verified RED) Edit each document per the tasks below, then:
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-docs.guard.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN: `coverage-docs.guard.test.mjs` 16/16.
- [X] T060 [US4] **Constitution v2.13.0** (research R14), in `.specify/memory/constitution.md`:
  - replace lines 286, 405 and 513 with one shared reference to the enforced policy: the changed-lines gate 80% / 50% shell, per-project floors and the ratchet, scope by tier, the 75% aspiration, and informational figures carrying no target;
  - add a VERSION HISTORY entry;
  - bump the footer to `2.13.0`, last amended 2026-12-09.
  - **Operator approval required** under Governance §2: ask before marking this done.
  - **Done when**: the operator approves, and `node scripts/check-speckit-overrides.mjs` and `pnpm nx okf-governance infrastructure-as-code` pass.
  - **Result** (2026-12-09): **approved by the operator.** As approved: a shared `### Code Coverage Policy` section placed before `### Logging & Monitoring`; the three per-standard `**Code Coverage:**` lines REMOVED rather than repointed, because the policy applies to every project (operator decision); the v2.12.0 and v2.13.0 history entries slimmed to one line each; footer 2.13.0, last amended 2026-12-09. `check-speckit-overrides.mjs` and okf governance pass; the `openwiki/process/constitution.md` fingerprint is recorded.
- [X] T061 [P] [US4] `README.md:226,230`: tarpaulin → cargo-llvm-cov in the toolchain list; the coverage bullet states the two gates and links the policy file.
  - **Done when**: T058's README case passes.
  - **Result**: Done: toolchain list names cargo-llvm-cov; the coverage bullet states both gates and links the policy.
- [X] T062 [P] [US4] `docs/runbooks/dev-environment-setup.md:76,259-270`: replace the tarpaulin note and the "Coverage gates" table with the per-project `…:coverage` commands (quickstart §2) and a pointer to `scripts/coverage-policy.json`. Keep the "unit-only mc-service coverage is low by design" explanation, now framed as the gated figure combining unit and integration.
  - **Done when**: T058's case passes.
  - **Result**: Done: the tarpaulin note → cargo-llvm-cov; the 'Coverage gates' table → a 'Coverage' section with the `…:coverage` commands and the gate command; unit-only explanation kept, now framed as the combined gated figure.
- [X] T063 [P] [US4] `docs/templates/feature-test-tasks-template.md:129,148`: the checklist line becomes "`app-ci / coverage` passes (changed-lines and floor gates)", and the backend bullet drops tarpaulin. The T048 floor-raise item is kept.
  - **Done when**: T058's case passes and `node scripts/check-speckit-overrides.mjs` exits 0.
  - **Result**: Done: checklist line is '`app-ci / coverage` passes (changed-lines and floor gates…)'; backend bullet drops tarpaulin; the T048 item kept. check-speckit-overrides exit 0.
- [X] T064 [P] [US4] `docs/MCM-Learnings.md:524`: rewrite as the learning, "a stated threshold nothing ran let coverage fall to 65–66% unnoticed; feature 114 made it a required gate", with a link to the spec.
  - **Done when**: T058's case passes.
  - **Result**: Done: rewritten as the learning, linked to the spec.
- [X] T065 [P] [US4] `openwiki/invariants/feature-validation-checklist.md` (canonical page; front matter `description`, `:23`, `:46-59`) and its index line `openwiki/invariants/index.md:4`: the coverage section describes the two gates, scope by tier and the policy file.
  - **Done when**: `pnpm nx okf-lint infrastructure-as-code` passes and T058's cases pass.
  - **Result**: Done: description, checklist line, and a 'Coverage' section (two gates, scope by tier, policy file); index line matches. okf-lint and okf-governance pass.
- [X] T066 [P] [US4] `openwiki/invariants/testing-tiers.md:17`: drop "≥70% line coverage enforced"; add a guard-tier row (`scripts/__tests__`, node:test, run by guardrails `naming`, not measured for coverage) (FR-043); add a short "Coverage by tier" section with the spec's table and "informational figures carry no target" (FR-044).
  - **Done when**: `pnpm nx okf-lint infrastructure-as-code` passes and T058's cases pass.
  - **Result**: Done: '≥70% enforced' dropped; **Guard** row added; 'Coverage by tier' section with the spec's table and 'informational figures carry no target'.
- [X] T067 [P] [US4] `openwiki/projects/mc-service.md:248-251`: tarpaulin → cargo-llvm-cov; the floor is the policy's, over unit and integration together. Its `resource` (`docs/MCM-Architecture.md`) is unchanged, so no fingerprint re-record is needed. Run `node scripts/wiki-refresh.mjs --stale` to confirm.
  - **Done when**: `--stale` prints nothing for this page.
  - **Result**: Done: tarpaulin → cargo-llvm-cov, floor from the policy over unit + integration. `--stale` printed nothing for the page.
- [X] T068 [P] [US4] `docs/proposals/MCM-Testing-Strategy.md:35,73,83,311` (spec FR-042, "the testing strategy"): restate the coverage floors as the enforced policy.
  - **Done when**: T058's case passes.
  - **Result**: Done: lines 35, 73, 83, 311 and 312 restated as the enforced policy.
- [X] T069 [P] [US4] `.devcontainer/toolchain.Dockerfile:275`: install the pinned cargo-llvm-cov release binary instead of cargo-tarpaulin, and add `llvm-tools-preview` to the rustup components. **Operator, after merge**: rebuild the toolchain image.
  - **Done when**: `grep -c tarpaulin .devcontainer/toolchain.Dockerfile` prints `0` and `node --test scripts/__tests__/*devcontainer*.test.mjs` passes, if such tests exist.
  - **Result**: Done: `cargo-llvm-cov@0.9.2` replaces cargo-tarpaulin in the `cargo install` layer; `llvm-tools-preview` added to the rustup components; the Renovate manager now also matches the Dockerfile. `grep -c tarpaulin` → 0; devcontainer, toolchain, pin and Renovate tests 308/308. **Operator, after merge**: rebuild the toolchain image.
- [X] T070 [P] [US4] `docs/runbooks/doc-drift.md`, section "The quarterly drift audit (layer 3)", which is the `resource` of `openwiki/runbooks/doc-drift.md`: add "review the 50% shell bar against the coverage check's history" (research R8).
  - **Done when**: the item is present and `node scripts/wiki-refresh.mjs --stale` prints nothing after refreshing `openwiki/runbooks/doc-drift.md` (`--diff`, edit only what it invalidates, `--record`).
  - **Result**: Done: procedure step 10 reviews the 50% shell bar; the wiki page was refreshed (one sentence) and recorded, along with constitution (v2.13.0 text), repository and dev-environment-setup (fingerprint-only). `--stale` prints nothing.

**Checkpoint**: US4 complete.

---

## Phase 7: User Story 5 — See what the non-gated tiers exercise (Priority: P3)

**Goal**: informational and combined figures for mcm-app (the web E2E gate tier) and for movie-assistant (live-stack integration). They never change the verdict.

**Independent Test**: fixture results with an informational tier at 1% leave the verdict unchanged and show `informational`/`combined` rows. With the tier absent, the rows show `not measured: <reason>`.

### Tests for User Story 5 ⚠️

- [X] T071 [P] [US5] Extend `scripts/__tests__/coverage-gate.test.mjs` with informational cases. The fields come from data-model.md **Coverage result** (`flaky`) and the derived "Informational figure" and "combined":
  - an informational tier at 1% does not change the verdict (US5-AC3, FR-038, SC-012);
  - its informational and combined figures are rendered under "Informational (no gate, no target)" (US5-AC1, US5-AC2, FR-036);
  - mcm-app's split into shell and non-shell (US5-AC5, FR-037);
  - an absent informational tier gives `not measured: <reason>`, never `0%` (US5-AC4, FR-039);
  - `flaky > 0` gives "(run had N failures/flaky)" (edge case);
  - the published verdict labels these rows informational (US5-AC6, FR-041).
  - **Scenarios covered**: US5-AC1 to US5-AC6
  - **Verify RED**: `node --test --test-name-pattern "informational" scripts/__tests__/coverage-gate.test.mjs` → expected: ≥6 failing
  - **Result**: RED as expected, then GREEN with T073: `coverage-gate.test.mjs` 34/34.
- [X] T072 [P] [US5] Extend `scripts/__tests__/app-e2e-env.guard.test.mjs`. `E2E_COVERAGE_DIR` must be forwarded (`-e E2E_COVERAGE_DIR`) to the **gate-tier** Playwright `docker run`, and must **not** be forwarded to the model tier (FR-040). Update `specs/051-ci-diagnostics-closure/contracts/e2e-env-forwarding.md`'s list in the same change.
  - **Scenarios covered**: US5-AC1, FR-040
  - **Verify RED**: `node --test scripts/__tests__/app-e2e-env.guard.test.mjs` → expected: 1 failing, `E2E_COVERAGE_DIR not forwarded to the gate tier`
  - **Result**: RED as expected (`E2E_COVERAGE_DIR not forwarded to the gate tier`), GREEN after T075 (16/16 with feature-outcomes-config). Contract updated.

### Implementation for User Story 5

- [X] T073 [US5] Implement the informational and combined figures in `scripts/coverage-gate.mjs` and `scripts/lib/coverage/report.mjs` (prerequisite: T071 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/coverage-gate.test.mjs` → expected: `# fail 0`
  - **Result**: GREEN: coverage-gate 34/34; informational lines carry tier, state and the flaky split.
- [X] T074 [US5] Collect browser coverage in the gate tier only.
  - Add `frontend/mcm-app/tests/e2e/web/fixtures/coverage.ts`: a `page` fixture extension that runs `page.coverage.startJSCoverage({resetOnNavigation:false})` / `stopJSCoverage()` and writes the raw entries to `$E2E_COVERAGE_DIR/browser/<testId>.json`.
  - It is active only when `E2E_COVERAGE_DIR` is set **and** `E2E_TIER === 'gate'` **and** the browser is Chromium.
  - Compose it into the fixture chain the specs already import (`fixtures/worker-session.ts`), so no spec file changes.
  - **Done when**: with the variable unset, `cd frontend/mcm-app && npx playwright test --list --workers=1` lists the same test count as before.
  - **Result**: Done: `playwright test --list` 198 tests in 30 files with and without `E2E_COVERAGE_DIR`; `mcm-app:typecheck` passes.
- [X] T075 [US5] `app-e2e` steps (prerequisite: T072 verified RED):
  - the gate-tier `docker run` forwards `-e E2E_COVERAGE_DIR`, pointed at a workspace path;
  - after the gate tier and **before** the model tier, a `continue-on-error: true`, `if: always()` step sends the second `SIGUSR2` and converts server and browser V8 with T028 (`--browser`) into `coverage/mcm-app/e2e-web-gate/` through `coverage-run.mjs --tier e2e-web-gate`;
  - the agent live-integration step calls `movie-assistant:test:integration:coverage` (tier `integration-live`, with `-m "not golden"` as today);
  - both are included in `coverage-app-e2e`.
  - **Verify GREEN**: `node --test scripts/__tests__/app-e2e-env.guard.test.mjs scripts/__tests__/coverage-policy.guard.test.mjs scripts/__tests__/feature-outcomes-config.guard.test.mjs` → expected: `# fail 0`
  - **Result**: Done: gate step env `E2E_COVERAGE_DIR=/mcm-reports/e2e-coverage`, forwarded bare; new step `app-e2e-e2e-coverage` (second SIGUSR2, keeps only files new since the integration flush, converts server + browser into `coverage/mcm-app/e2e-web-gate`), before the `coverage-app-e2e` upload; backstop row added. Verified in CI only.

**Checkpoint**: all five stories complete.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [X] T076 **Whole-suite regression for touched tiers** (AGENTS.md: run the tiers the diff touches):
  - `node --test scripts/__tests__/*.test.mjs` (watch the skip count);
  - `pnpm nx run-many -t lint,test --projects=mcm-app,design-system,movie-assistant,movie-mcp,spreadsheet-mcp,web-api-mcp --output-style=static --parallel=1`;
  - `pnpm nx run mc-service:lint`;
  - `pnpm nx typecheck mcm-app`.
  - **Done when**: all pass. Record the counts here.
  - **Result**: All pass (2026-12-09): scripts 2929/2929 (0 failing); lint for 6 projects; design-system 15 suites / 144 tests; movie-assistant 1341 passed, 1 skipped (pre-existing); movie-mcp 25, spreadsheet-mcp 34, web-api-mcp 23 (corrected at T078: the first record swapped the labels); mcm-app 172 suites / 1840 tests; mcm-app typecheck. mc-service `cargo fmt --check` and `clippy --all-targets -D warnings` clean, run on the installed 1.100.0 toolchain because the pinned 1.100.1 cannot be downloaded here (no DNS to static.rust-lang.org); mc-service unit 161/161.
- [X] T077 **Close-out re-search**: re-run T001's searches for `tarpaulin`, `70%`, `coverageThreshold`, `test:coverage` and `--coverage`. Every remaining hit in a document that states current procedure is fixed, or justified here.
  - **Result**: Re-searched: no `tarpaulin`, `coverageThreshold` or `--coverage` hit. `70%` remains only in `docs/MCM-Learnings.md:524` (the learning describes the retired rule) and `openwiki/process/constitution.md:23` (the amendment history); `test:coverage` only as the new Nx configuration in the dev-environment runbook. Quickstart §7's wider search caught `.devcontainer/verify/verify-toolchain-present.sh`, which checked for cargo-tarpaulin and would have failed on the rebuilt image: it now checks for cargo-llvm-cov.
- [X] T078 **SC-009 time budget**: compare this PR's final run with the most recent comparable PR run before it (`node scripts/ci-status.mjs`). Sum the duration deltas of `affected`, `mc-service-checks`, `mc-service-checks-integration`/`app-e2e`, plus the `coverage` job. Read existing runs only; no extra run.
  - **SC-013** from the same two runs: per measured tier, the pass, fail and flaky counts with collection equal those of the last comparable run on the same test files (read from the existing reports, not re-run).
  - **Done when**: the numbers are recorded here and are ≤ 5 min. If they are over, record it and open a backlog item with the measured breakdown.
  - **Result** (2026-12-09): **≈ 1.7 min measured, within 5 min.** Run 9295 (this PR) against the most recent comparable runs before the feature, per step from the published `step-durations.tsv`:
    - `app-e2e` vs run 9243: `app-e2e-bff-coverage` +16 s and `app-e2e-e2e-coverage` +17 s (new steps); `mc-service-integration` 93 vs 85 s (+8); `app-e2e-bff-integration-tests` 38 vs 32 s (+6); `web-e2e` 128 vs 120 s (+8). Total **+55 s**.
    - `mc-service-checks`: `mc-service-unit` uncached under llvm-cov 77 s vs 47 s in run 9265 (the last uncached run before), **+30 s**; `install-llvm-cov` **+3 s**. Clippy (56 vs 42 s) does not run under coverage and is cache noise.
    - `affected`: `affected-nx` 78 s in run 9290 (every project affected, coverage configurations) vs 63 s in run 9280, **≤ +15 s**; run 9295 hit the Nx cache (16 s). `affected-expo-doctor` ran because the lockfile changed and is unrelated.
    - `coverage` job: its steps take 1 s. Checkout and artifact download are not timed: the forge's jobs endpoint returns 404.
    - `mc-service-checks-integration` was path-gated on this PR (FR-021 duration excluded by the spec).
  - **SC-013** (2026-12-09, local, same commit, with and without collection): mcm-app unit 172 suites / 1840 passed both ways; design-system 15 / 144 both; movie-mcp 25, spreadsheet-mcp 34, web-api-mcp 23 passed both ways; movie-assistant 1341 passed + 1 skipped both ways (T050 and T076 runs). No fail or flaky count differs. CI reports for passing jobs are not published, so the comparison is local.
- [X] T079 Run [quickstart.md](quickstart.md) §1, §2, §3 and §7 locally and record the results. §4 and §5 are covered by the PR's own runs (T037, T049) and by T083.
  - **Result**: §1: 78/78, skipped 0 (gate, publish, policy guard, docs guard). §2: each project's `…:coverage` writes LCOV (T050's runs and T076). §3: see T050 (in-process identical). §7: see T077 (one miss found and fixed). §4/§5 come from the PR runs.
- [X] T080 **Record the test count** (feature 108, FR-027). After the last code commit and immediately before marking the PR ready, run `node scripts/backlog.mjs record-tests --spec specs/114-test-coverage-gates --point close-out` and record here the count, the delta since the merge-base and the exit code. When the issue is not an open proposal, nothing is posted and that is not a failure. On a non-zero exit, record the counts and the exit code here, say so, and continue.
  - **Result** (2026-12-09, at `66c38f5`): 6691 test declarations (nodeTest 2722, jest 2140, playwright 213, pytest 1210, rust 348, maestro 47, rego 9, shell 2), **+119** since the merge base `4e2e532`. Posted on proposal #1207; exit 0.
- [X] T081 **Open the PR** from a real branch (`git push origin HEAD:114-test-coverage-gates`; the PR was opened at T037). When every task above is checked, retitle it `feat(ci): test coverage gates (item #1207) [Full Feature]`: `scripts/forge-pr.mjs` refuses that title while a task is unchecked. Tick this task in the branch's LAST commit and quote the branch, the PR number and that commit's sha. CI evidence goes in the PR's closing comment, never here.
  - **Result**: branch `114-test-coverage-gates`, PR **#1208**. Ticked in the branch's last commit (the commit that adds this line); the PR is retitled `[Full Feature]` after it is pushed.
- [X] T082 (after merge) Rebuild the devcontainer toolchain image, so cargo-llvm-cov replaces cargo-tarpaulin locally (T069).
  - **Result**: re-pinned to `sha256:0d520671…` (built from merge commit 361cf234) and the container recreated; `verify-toolchain-present.sh` PASS inside it: rustc 1.100.1, cargo-llvm-cov 0.9.2, uv 0.13.12, no cargo-tarpaulin in the image.
- [X] T083 (after merge) Confirm the proposal received the `app-ci/coverage` outcomes comment with gated and informational rows (FR-033, FR-041): `node scripts/backlog.mjs show 1207`.
  - **Result**: Done: the `app-ci/coverage` comment for 361cf234 is on #1207, with gated figures and floors for all seven projects (all pass) and the two informational rows (mcm-app e2e-web-gate, movie-assistant integration-live), each with its combined figure.

---

## Platform Parity Table

| Scenario | Web (Playwright) | Mobile (Maestro) | Status |
|---|---|---|---|
| US1–US5 (all scenarios) | N/A: CI/toolchain feature; verified by node:test fixtures and the PR's own CI runs | N/A: toolchain/process feature, not a UI flow; mobile flows are explicitly not measured (spec scope table, FR-040) | N/A |

The only UI-adjacent change is a Playwright fixture that collects coverage when an env var is set. It adds no scenario and must not change the test count (T074).

---

## Dependencies & Execution Order

- **Setup (T001–T004)**: first. T003 before any `pnpm` command.
- **Foundational (T005–T037)**: blocks all stories.
  - The spikes come first: T005 before T015–T024; T006 after T010 (its DA-set comparison) and T026–T029, but before T033.
  - T008→T009, T011→T012 and T013→T014 before the per-project tasks T015–T024.
  - T030–T036 after the per-project tasks.
  - T037 last: the first CI run and the bootstrap measurement.
- **US1 (T038–T042)**: after Phase 2.
- **US2 (T043–T050)**: after Phase 2. T049 needs T037's measurement and T045/T046. T050 needs T010.
- **US3 (T051–T057)**: after Phase 2. Independent of US1 and US2 except for the shared file `coverage-gate.mjs`, so it runs sequentially with them.
- **US4 (T058–T070)**: after US2, because the documents describe the gates as built. T060 waits on operator approval.
- **US5 (T071–T075)**: after Phase 2; T075 needs T028 and T033.
- **Polish (T076–T083)**: last.

### Parallel Opportunities

- T004 runs beside T005. T008, T011 and T013 run together.
- T015–T022 touch different projects, so they can run together. Run them **sequentially** anyway on this VM, because each runs a test suite.
- The US4 doc tasks T061–T070 run together.
- The test-writing tasks within a story ([P]) run together. Their implementation tasks share `coverage-gate.mjs` and are sequential.

## Parallel Example: User Story 4

```bash
Task: "T061 README coverage bullet"
Task: "T062 dev-environment-setup coverage section"
Task: "T065 feature-validation-checklist + index line"
Task: "T066 testing-tiers guard tier + coverage by tier"
```

## Implementation Strategy

1. **MVP**: Phase 1, then Phase 2 (measurement and report-only check on the PR), then US1 (changed-lines gate). After US1 a PR cannot add untested code.
2. US2 adds the floors from the PR's own measurement (R11). US3 hardens integrity and reporting. Then US4 (documents and constitution) and US5 (informational).
3. One PR, `[Partial Feature]` until every task is checked, then `[Full Feature]`. Per [PR batching](../../openwiki/process/pull-request-batching.md), split only if a CI failure would be ambiguous. If the BFF container work (T006, T033) turns red for reasons unrelated to the gate, move it into its own PR.

## Completion Checklist

- [X] **SC-001**: `app-ci / coverage` is a required context (`app-ci*` glob) on every PR — the operator added `app-ci / coverage*` to `main` branch protection (2026-12-09)
- [ ] **SC-002**: < 80% of changed non-shell lines → blocked with the lines listed (T039 fixtures + one real PR run)
- [ ] **SC-003**: below floor → blocked with project, floor, value (T043)
- [ ] **SC-004**: seven projects report gated figures from every gated tier (T037 run, T049)
- [ ] **SC-005**: no pass on a missing result (T051)
- [ ] **SC-006**: no document states a flat 70% gate or an unrun measurement (T058, T077)
- [ ] **SC-007**: (after merge, 3 months) gated figures on main are not below their initial floors. Read from the `mcm-coverage` bundles at the next quarterly audit.
- [ ] **SC-008**: failure messages actionable alone (T039/T043 assert the contract text)
- [ ] **SC-009**: ≤ 5 min added (T078)
- [ ] **SC-010**: touched projects with integration or golden tiers always get a verdict (T047 guard)
- [ ] **SC-011**: informational runs report figures or not-measured with a reason (T071)
- [ ] **SC-012**: verdict unaffected by informational figures (T071)
- [ ] **SC-013**: pass/fail/flaky counts unchanged by collection (T037 run vs the last comparable run, read only)
- [ ] **SC-014**: same commit → same gated figure (T050)
- [ ] Platform parity table complete: no ❌ gaps remain
- [ ] All test tasks used the TDD checkpoint format (Verify RED confirmed before implementation)
- [ ] `app-ci / coverage` passes (changed-lines and floor gates); every `raise due` it reports is applied to `scripts/coverage-policy.json`
- [ ] `node --test scripts/__tests__/*.test.mjs`: scripts tier passes, skip count unchanged
- [ ] `pnpm nx run-many -t lint,test` for the six JS/Python projects, and `mc-service:lint`, pass
- [ ] `pnpm nx e2e mcm-app`: web E2E passes (in CI `app-e2e`; the BFF image now carries the coverage flush handler)
- [ ] `rtk gain`: >80% token compression confirmed (run last)

## Notes

- Integration and E2E tiers need the live stacks. On this VM, run them in CI (`app-e2e`) rather than bringing up the stacks locally, except for spike T006, which runs one container.
- Never re-run CI to "check a flake" without the operator's approval (memory).
- Commit after each task or logical group. Push WIP before each heavy step.

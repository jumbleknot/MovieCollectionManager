---

description: "Task list for feature 121 — matured base-image digests"
---

# Tasks: Matured base-image digests

**Input**: Design documents from `specs/121-matured-base-digests/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development"). Test tasks name the acceptance scenarios they cover and a
**Verify RED** command; the paired implementation task carries **Verify GREEN**. Config and doc tasks use "Done when".
Node's own flags go **before** the test path (`node --test --test-name-pattern x <file>`): after it they are ignored
and everything runs (AGENTS.md instrument traps).

**Organization**: by user story. Delivery is three PRs (plan "Delivery slices"): PR-A = Phases 1–2 + the recorder half
of US1 (T005–T012); PR-B = the serving half of US1 + US2 (T013–T025); PR-C = US3 (T026–T030). Polish tasks name the PR
they ride in.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1, US2, US3 (spec.md)

---

## Phase 1: Setup

- [x] T001 **Doc-impact sweep** (constitution "Documentation"). Terms (identifiers whose meaning this feature changes):
  `timestamp-optional`, `RENOVATE_ALLOWED_COMMANDS`, `digest pins`, `minimumReleaseAgeBehaviour`, `item #412`,
  `pinDigest`. Command, per term:
  `git grep -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'` (run 2026-12-21). Results:
  - `docs/runbooks/renovate.md:20-46` (routine groups table, `digest pins` row) → T034
  - `docs/runbooks/renovate.md:546` (residual: a rebuilt tag's digest refresh resets the clock — the defect this
    feature fixes) → T034
  - `docs/runbooks/renovate.md:819-940` (`timestamp-optional`, item #412 sections) → T034 (served pins no longer use
    the exemption, FR-009)
  - `docs/runbooks/renovate.md:1246` (`RENOVATE_ALLOWED_COMMANDS` allows exactly one command) → T034 (now two)
  - `openwiki/runbooks/renovate.md` (summaries of the above) → T036 (wiki refresh, derived page)
  - `docs/MCM-Learnings.md:424,429,441,632` → no change: dated narrative of what was built
  - `docs/runbooks/infra-image-scanning.md:462` → no change: still true (digest = reproducibility, tag = upgrade path)
  - `openwiki/runbooks/devcontainer.md:293`, `openwiki/runbooks/index.md:22` → no change: unaffected statements
  - New operator step (no existing hit): branch protection for `renovate-digest-record` → T035
- [x] T002 [P] Create `.forgejo/matured-digest-exclusions.json` as `{ "exclusions": [] }` (data-model.md
  `Exclusion list`; `reason` non-empty is enforced by the gate, T017).
  - **Done when**: the file parses with `node -e "JSON.parse(require('fs').readFileSync('.forgejo/matured-digest-exclusions.json','utf8'))"`.

---

## Phase 2: Foundational — the pin inventory (blocks US1–US3)

One module reads pins and stamps for the recorder, the restamp command, the gate and the weekly digest.

- [x] T003 [P] Write `scripts/__tests__/digest-pins.test.mjs` for `scripts/lib/digest-pins.mjs`:
  `findPins(text, path)` returns every `image:tag@sha256:<64 hex>` reference in a Dockerfile (`FROM`, `COPY --from=`)
  or compose file (`image:`), each with `{ path, line, registry, repository, tag, digest, stamp|null }` where `stamp` is
  the 14-digit value of a `# renovate-matured:` line **directly above** (data-model.md `Served pin`; research R2);
  `normaliseImage()` makes Docker Hub explicit (`node` → `docker.io/library/node`) and maps `image:tag` to the record
  path `records/<registry>/<repository>/<tag>.json` and to the record's `image` value (data-model.md
  `Digest record file.image`); a stamp line not directly
  above, or not 14 digits, yields `stamp: null`; `listPinFiles(root)` returns the inventory paths (all `Dockerfile`s and
  `infrastructure-as-code/docker/**/compose*.yaml`), excluding `scripts/__tests__/` fixtures.
  - **Scenarios covered**: foundation for FR-001, FR-008
  - **Verify RED**: `node --test scripts/__tests__/digest-pins.test.mjs` → expected: fails — `Cannot find module '../lib/digest-pins.mjs'`
- [x] T004 Implement `scripts/lib/digest-pins.mjs` (Node built-ins only) (prerequisite: T003 RED).
  - **Verify GREEN**: `node --test scripts/__tests__/digest-pins.test.mjs` → expected: 0 failures; and run against the
    real tree it finds ≥ 40 pins (`node -e` one-liner printed in the test's last case).
  - **As built**: the inventory matches `compose` anywhere in a file name, not `compose*.yaml`, which misses the pin in
    `infrastructure-as-code/docker/dev-ollama.compose.yaml`; and every Dockerfile spelling (`toolchain.Dockerfile`).
    `docs/`, `specs/` and `openwiki/` are not read.

**Checkpoint**: the inventory is the single source every later task reads.

---

## Phase 3: User Story 1 — a base-image fix is not lost to a rebuild (Priority: P1) 🎯 MVP

**Goal**: the bot proposes the newest recorded digest that is newer than the pin and ≥ 3 days old.

**Independent Test**: quickstart V3 (local Renovate dry run, four scenarios) and V4 (forge dry run).

### Tests for User Story 1 — the recorder (PR-A)

- [x] T005 [P] [US1] Write `scripts/__tests__/digest-recorder.test.mjs` — the record model, with injected registry and
  forge clients: the file's `image` is the normalised pin image (data-model.md `Digest record file.image`); a new digest
  is appended to `history` with `version`/`releaseTimestamp` = `max(pushedAt, firstSeenAt)` (R5; data-model.md
  `Digest record file.releases[].version`, `.releaseTimestamp`, `.pushedAt`, `.firstSeenAt`); an existing `history`
  entry is never changed, removed or duplicated, including a rollback re-push (`releases[].digest` unique, FR-001); a
  served pin whose digest is not recorded gets one `config-created` entry carrying its stamp
  (`Digest record file.releases[].source`); `releases` is rebuilt as the `history` entries whose digest the registry
  still serves, so a digest answering 404 is absent from `releases` but kept in `history` (FR-004); the written file
  validates against `contracts/digest-record.schema.json` (hand-rolled validator — no new dependency); a registry
  error for one image records the others and reports the failed one.
  - **Scenarios covered**: FR-001, FR-002, FR-004 (withdrawn digest), Story 1 scenario 5; edge cases "same digest
    re-pushed", "tag removed upstream"
  - **Verify RED**: `node --test scripts/__tests__/digest-recorder.test.mjs` → expected: fails — `Cannot find module '../digest-recorder.mjs'`
- [x] T006 [P] [US1] In the same file, a `describe('trust')` block: the recorder refuses to write when any commit on
  `renovate-digest-record` since its last run is not authored by `accounts.dependencyBot` from
  `.forgejo/dependency-automerge-policy.json` (R6, FR-006), and reports it; it writes all changed files in ONE commit
  through the multi-file contents call with the branch head as the expected base (R4.4); a 409/422 from the forge is a
  reported failure, never a retry onto a moved head.
  - **Scenarios covered**: FR-006; spec edge case "someone other than the bot writes to the record"
  - **Verify RED**: `node --test --test-name-pattern trust scripts/__tests__/digest-recorder.test.mjs` → expected: fails — module not found
- [x] T007 [P] [US1] In the same file, a `describe('registries')` block: Docker Hub tag API → `digest` + `tag_last_pushed`;
  a v2 registry (ghcr.io, quay.io) → anonymous bearer token then `manifests/<tag>` with the index `Accept` →
  `docker-content-digest`, `pushedAt: null`; the CLI rejects an unknown argument with exit 2 (`--dryrun`), and
  `record` exits 0 when nothing is new (contracts/digest-recorder-cli.md).
  - **Scenarios covered**: FR-001, FR-002, research R4
  - **Verify RED**: `node --test --test-name-pattern registries scripts/__tests__/digest-recorder.test.mjs` → expected: fails — module not found

### Implementation for User Story 1 — the recorder (PR-A)

- [x] T008 [US1] Implement `record` and `record --dry-run` in `scripts/digest-recorder.mjs` (Node built-ins; reads pins
  via T004; contracts/digest-recorder-cli.md) (prerequisite: T005–T007 RED).
  - **Verify GREEN**: `node --test scripts/__tests__/digest-recorder.test.mjs` → expected: 0 failures, 0 skipped
  - **As built**: (1) the forge's multi-file endpoint takes no expected branch head (Forgejo 15.0.14 `ChangeFilesOptions`),
    so the base is pinned per file by blob sha (research R4.4). (2) The API can only branch FROM a branch, so the first
    run pushes an orphan root commit with git. (3) An unstamped pin (every pin until PR-B) adds no `config-created`
    entry; its tag's current digest is still recorded. (4) A bare invocation is refused; `record` is always named.
  - **Verified** 2026-12-21 against a throwaway Forgejo 15.0.14 with a private repository and
    `mcm-renovate` as a Write collaborator: branch created and 27 records written as `mcm-renovate`; a second run changed nothing; with the T038
    protection the owner's write got 403; without it, the owner's commit made the recorder refuse and exit 1.
- [x] T009 [US1] Register `digest-recorder.mjs` in `scripts/__tests__/argv-mutating-default.guard.test.mjs` `VERDICTS`
  as `rejects-already` with the reason (it pushes to the data branch).
  - **Verify GREEN**: `node --test scripts/__tests__/argv-mutating-default.guard.test.mjs` → expected: 0 failures
- [x] T010 [US1] Add the recorder step to `.forgejo/workflows/renovate.yml` **before** the Renovate step:
  `bash scripts/ci-log-step.sh renovate-record-digests node scripts/digest-recorder.mjs record`, `continue-on-error:
  true`, env `RENOVATE_TOKEN: ${{ secrets.RENOVATE_TOKEN }}` (FR-007: never stops the run).
  - **Done when**: `node scripts/check-ci-digest-coverage.mjs` and `node scripts/check-no-argv-secrets.mjs` exit 0, and
    T011's guard passes.
  - **As built**: the step passes `--dry-run` on a dry-run dispatch, whose promise is that it creates nothing.
- [x] T011 [US1] Write `scripts/__tests__/matured-digest-config.guard.test.mjs` part 1: the recorder step exists, runs
  before the Renovate step, is `continue-on-error`, and uses `secrets.RENOVATE_TOKEN` (never `CD_PUSH_TOKEN` or the owner's).
  - **Scenarios covered**: FR-007
  - **Verify RED**: before T010, `node --test scripts/__tests__/matured-digest-config.guard.test.mjs` → expected: 1+ failing — `no recorder step`
  - **Verify GREEN**: after T010 → expected: 0 failures
- [x] T012 [US1] Quickstart V2 (registry probe): `node scripts/digest-recorder.mjs record --dry-run` and compare
  `node:26-bookworm`'s digest with `docker-content-digest` from `registry-1.docker.io/v2/library/node/manifests/26-bookworm`.
  - **Done when**: the two are equal and recorded here; if not, T008 takes the digest from `manifests/<tag>` (research R4)
    and its test is amended first.
  - **Result** 2026-12-21: both `sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be`; 27 images
    resolved, 0 failed, 2.4 s.

### Tests for User Story 1 — serving and the gate (PR-B)

- [X] T013 [P] [US1] Extend `scripts/__tests__/digest-recorder.test.mjs` with `describe('restamp')`: a pin's stamp is
  the record's `version` for its digest when recorded, else from the image config `created` time (index → linux/amd64
  manifest → config blob), capped at the pin line's last-commit date (R5; data-model.md `Digest record file.releases[].source`
  = `config-created`); `restamp` without `--write` exits 1 and prints the diff when a stamp would change; `--write`
  inserts or rewrites only the `# renovate-matured:` line, preserving indentation, and never touches the pin line.
  - **Scenarios covered**: research R2 (stamp must equal the record byte for byte), R9, R10
  - **Verify RED**: `node --test --test-name-pattern restamp scripts/__tests__/digest-recorder.test.mjs` → expected: fails — `restamp is not a command`
  - **As built**: there is no `--all` (bare means every pin), and the cap is "now", not the pin commit (research R12).
- [X] T014 [P] [US1] Write `scripts/__tests__/check-matured-digest-coverage.test.mjs` for the gate: an unstamped pin
  fails naming file:line; a pin listed in `.forgejo/matured-digest-exclusions.json` with a non-empty `reason` passes, an
  empty reason fails (data-model.md `Exclusion list.reason`); a malformed stamp fails; the `renovate.json` contract
  rules (contracts/renovate-config.md) missing fails; `--selftest` exits 0.
  - **Scenarios covered**: FR-008, SC-003
  - **Verify RED**: `node --test scripts/__tests__/check-matured-digest-coverage.test.mjs` → expected: fails — `Cannot find module '../check-matured-digest-coverage.mjs'`
- [X] T015 [P] [US1] Extend `scripts/__tests__/matured-digest-config.guard.test.mjs` part 2, the Renovate contract
  (contracts/renovate-config.md): one regex `customManagers` entry over the inventory files with the two-line
  `matchStrings`, `datasourceTemplate: custom.digest-record`, the stamp versioning and an `autoReplaceStringTemplate`
  writing `newValue` and `newDigest`; `customDatasources.digest-record` points at the `renovate-digest-record` raw path;
  a `packageRules` entry routes `custom.digest-record` into `groupName: "digest pins"` with `minimumReleaseAge: "3
  days"` and `internalChecksFilter: "strict"`; docker `digest` updates are disabled for every served image; a forge
  `hostRules` entry carries `allowInternal: true`; `RENOVATE_ALLOWED_COMMANDS` in renovate.yml allows exactly
  `refresh-pinned-sha256.mjs --write` and `digest-recorder.mjs restamp --write`; the docker-manager rule for served
  images runs that restamp as `postUpgradeTasks`. Also: the matchStrings, applied to the autoReplace output of a
  fixture pin, re-extract `currentValue = newValue` and `currentDigest = newDigest` (research R1 residual).
  - **Scenarios covered**: FR-003, FR-004, FR-005, Story 1 scenario 6
  - **Verify RED**: `node --test scripts/__tests__/matured-digest-config.guard.test.mjs` → expected: part-2 cases failing — `no customManagers entry for custom.digest-record`
  - **As built**: no `autoReplaceStringTemplate`, `allowInternal` or major/minor versioning; the reasons are in research R12. The host rule sits in `renovate.yml`.

### Implementation for User Story 1 — serving and the gate (PR-B)

- [X] T016 [US1] Implement `restamp [--write] [--all | <file>…]` in `scripts/digest-recorder.mjs` (prerequisite: T013 RED).
  - **Verify GREEN**: `node --test scripts/__tests__/digest-recorder.test.mjs` → expected: 0 failures
  - **GREEN**: `digest-recorder.test.mjs` 31 pass, 0 fail.
- [X] T017 [US1] Implement `scripts/check-matured-digest-coverage.mjs` (with `--selftest`, argv-contract rejection) (prerequisite: T014 RED).
  - **Verify GREEN**: `node --test scripts/__tests__/check-matured-digest-coverage.test.mjs` → expected: 0 failures
  - **GREEN**: `check-matured-digest-coverage.test.mjs` 5 pass, 0 fail.
- [X] T018 [US1] Edit `renovate.json` per contracts/renovate-config.md (customManagers, customDatasources, packageRules,
  hostRules) and `.forgejo/workflows/renovate.yml` `RENOVATE_ALLOWED_COMMANDS` (prerequisite: T015 RED). Every new
  rule carries a `description` naming item #1313 and research R-number, as the file's other rules do.
  - **Verify GREEN**: `node --test scripts/__tests__/matured-digest-config.guard.test.mjs scripts/__tests__/renovate-workflow.guard.test.mjs`
    → expected: 0 failures; and `npx --yes --package renovate@$(cat .forgejo/renovate-version) -- renovate-config-validator --strict --no-global renovate.json` → `Config validated successfully`
  - **GREEN**: both guards pass (11 and 186); `Config validated successfully against 1 file(s)`.
- [X] T019 [US1] Bootstrap: `node scripts/digest-recorder.mjs restamp --write --all` stamps every inventory pin (R10.2);
  any pin it cannot stamp (registry unreadable) goes into `.forgejo/matured-digest-exclusions.json` with its reason.
  - **Done when**: `node scripts/check-matured-digest-coverage.mjs` exits 0, and `git diff --stat` shows only
    `# renovate-matured:` lines added to Dockerfiles/compose files plus the exclusions file.
  - **Result**: 63 stamps written, 0 failed; the gate exits 0 with 63 pins covered; no exclusion was needed.
- [X] T020 [US1] Wire the gate into `.forgejo/workflows/guardrails.yml` job `naming` beside the other `check-*` gates
  (`--selftest` step, then the gate), wrapped in `scripts/ci-log-step.sh` (prerequisite: T017).
  - **Done when**: `node scripts/check-ci-digest-coverage.mjs` exits 0 and the guardrails naming job runs the gate on the PR.
- [X] T021 [US1] Quickstart V3: local Renovate dry run of the delivered `renovate.json` rules against a fixture record
  served over local HTTP, the four scenarios of quickstart V3's table.
  - **Done when**: each scenario's `packageFiles with updates` output matches the table, and every update's
    `branchName` is `renovate/digest-pins` (one proposal that later runs update, Story 1 AC2 — the stamp versioning
    alone would give each stamp its own branch, as the spike showed); outputs quoted here.
  - **Result** (Renovate 45.39.0 live against a throwaway Forgejo 15.0.14, so replacement, branches and PRs were real): of 1.5 d and 3.5 d
    digests the 3.5 d one was proposed; of 3.5 d and 5.5 d, the 3.5 d one; with only 1 d and 2 d ones, `pendingChecks: true` and no edit; with
    only older ones, nothing. A pin whose digest had been withdrawn still moved. All on `renovate/digest-pins`, one PR titled
    `chore(deps): update digest pins`; a second run moved the same PR to a newer matured digest. The diff held stamp and digest lines only. A
    tag bump (curl 8.20.0 to 8.24.0) arrived with its stamp rewritten and no artifact error.

**Checkpoint**: US1 is complete when V3 passes locally and V4 (T037, after the operator step T038) passes on the forge.

---

## Phase 4: User Story 2 — every digest gets a cooling-off (Priority: P2) (PR-B)

**Goal**: served pins on registries without push times are aged from first-seen (FR-009).

**Independent Test**: a ghcr/quay pin is not proposed before 3 days after first-seen.

- [X] T022 [P] [US2] Extend `scripts/__tests__/digest-recorder.test.mjs`: a v2-registry digest gets `pushedAt: null`,
  `version` = first-seen; when both exist the later wins (US2-AC2; data-model.md `Digest record file.releases[].version`).
  - **Scenarios covered**: US2-AC1, US2-AC2, FR-002
  - **Verify RED**: mutation RED — change T008's `max(pushedAt, firstSeenAt)` to `pushedAt ?? firstSeenAt`, run
    `node --test scripts/__tests__/digest-recorder.test.mjs` → expected: 1 failing — `a digest is never treated as older than either proves`; revert.
  - **Mutation RED**: with the push time alone, 2 tests fail, one of them `a digest is never treated as older than either proves`; reverted, 31 pass.
- [X] T023 [P] [US2] Extend `scripts/__tests__/matured-digest-config.guard.test.mjs`: no rule that matches a served
  image (by datasource `custom.digest-record`, or docker `digest` for a served image) sets
  `minimumReleaseAgeBehaviour: "timestamp-optional"`; the existing item #412 rule still exists for unserved/excluded
  images (guard narrowed, never deleted).
  - **Scenarios covered**: FR-009
  - **Verify RED**: `node --test --test-name-pattern timestamp scripts/__tests__/matured-digest-config.guard.test.mjs` → expected: 1 failing — `served pins must not be timestamp-optional`
- [X] T024 [US2] Narrow the item #412 `timestamp-optional` rules in `renovate.json` so they do not match served images
  (prerequisite: T023 RED); update `scripts/__tests__/renovate-workflow.guard.test.mjs`'s item #412 assertions to the
  narrowed premise (AGENTS.md: update a guard at the cause, never delete it).
  - **Verify GREEN**: `node --test scripts/__tests__/matured-digest-config.guard.test.mjs scripts/__tests__/renovate-workflow.guard.test.mjs` → expected: 0 failures
  - **GREEN**: as T018.
- [X] T025 [US2] Re-run T021's V3 dry run with a fixture ghcr pin whose record has only first-seen times (1 day, then 3.5 days).
  - **Done when**: no update at 1 day (`pendingChecks: true`), an update at 3.5 days; quoted here.
  - **Result**: the ghcr pin was `pendingChecks: true` at 1 d; a quay pin with a first-seen time of 3.5 d was proposed.

**Checkpoint**: US1 + US2 behave as specified; PR-B can open.

---

## Phase 5: User Story 3 — the Engineer can see the record is working (Priority: P2) (PR-C)

**Goal**: recorder failures and per-pin maturity appear in the weekly digest (FR-007, FR-010).

**Independent Test**: a failed recorder run appears in the next digest; the bot run is unaffected.

- [X] T026 [P] [US3] Extend `scripts/__tests__/digest-recorder.test.mjs`: every `record` run appends to
  `records/_runs.json` (newest first, ≤ 30; data-model.md `Run log`), including failed and partial runs, in the same
  commit as the record files.
  - **Scenarios covered**: US3-AC1, FR-007
  - **Verify RED**: `node --test --test-name-pattern _runs scripts/__tests__/digest-recorder.test.mjs` → expected: 1+ failing — `no run log written`
- [X] T027 [US3] Implement the run log in `scripts/digest-recorder.mjs` (prerequisite: T026 RED).
  - **Verify GREEN**: `node --test scripts/__tests__/digest-recorder.test.mjs` → expected: 0 failures
  - **GREEN**: 34 pass, 0 fail.
- [X] T028 [P] [US3] Extend `scripts/__tests__/renovate-health.test.mjs`: a "Matured digests" section lists recorder
  failures and gaps (no run in > 26 h, given the 12-hourly cron) in the last 7 days, and per served pin the pin's age,
  the newest recorded digest and the newest digest ≥ 3 days old; an unreadable data branch is reported, never hidden.
  - **Scenarios covered**: US3-AC2, US3-AC3, FR-010, SC-004
  - **Verify RED**: `node --test --test-name-pattern "Matured digests" scripts/__tests__/renovate-health.test.mjs` → expected: failing — `no Matured digests section`
  - **As built**: a hole over **18 h** is reported, not 26 h. One missed run of a 12-hourly schedule leaves 24 h, which 26 h would have
    hidden (SC-004: "in every case"). It is also how a run that could not write its own log shows.
- [X] T029 [US3] Implement the section in `scripts/renovate-health.mjs` (reads the data branch through the API with its
  existing token) (prerequisite: T028 RED).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-health.test.mjs` → expected: 0 failures
  - **GREEN**: 66 pass, 0 fail. **As built**: the branch is read with git from the checkout's origin (the job has full history), the reader `restamp` uses.
- [X] T030 [US3] Run `node scripts/renovate-health.mjs --dry-run` locally against the live data branch.
  - **Done when**: the printed digest contains the section with real pins; quoted here.
  - **Result** 2026-12-21, exit 0, nothing posted: `⚠️ Recorder: the run log is empty: no run recorded.` (the log starts with this PR), then 27
    rows, for example `` | `node:26-bookworm` | `a267362` 20 d | `46b1474` 0 d | none | `` and
    `` | `clickhouse/clickhouse-server:26.10` | `739e099` 56 d | `4b7a0dc` 0 d | none | ``.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [x] T031 [P] (PR-A) Add a "Matured digests: the recorder" subsection to `docs/runbooks/renovate.md`: what it records,
  where (`renovate-digest-record`), why a step failure does not stop Renovate, and how to read a failure.
- [X] T032 Run the CI targets this diff touches before each push: `node --test scripts/__tests__/*.test.mjs` (count the
  SKIPs), `node scripts/check-ci-digest-coverage.mjs`, `node scripts/check-no-argv-secrets.mjs`,
  `node scripts/check-toolchain-consistency.mjs`, `node scripts/secret-scan.mjs`, okf and governance.
  - **Done when**: all exit 0 (environment-only failures named with evidence they fail on `main` too).
  - **PR-A** 2026-12-21: 3265 pass, 0 fail, 0 skipped; every gate exits 0.
  - **PR-B** 2026-12-21: 3288 pass, 0 fail, 0 skipped; every gate exits 0 except `check-dependency-downgrade`, which needs a SAST report and runs in CI.
  - **PR-C** 2026-12-21: 3299 pass, 0 fail, 0 skipped; the same gates exit 0.
- [X] T033 [P] (PR-B) Update `docs/runbooks/renovate.md` "Routine groups" table: `digest pins` members now include
  record-served refreshes (`custom.digest-record`).
- [X] T034 (PR-B) Update `docs/runbooks/renovate.md` per T001: the line-546 residual (now fixed by this feature); the
  item #412 / `timestamp-optional` sections (exemption narrowed to unserved images, FR-009); the
  `RENOVATE_ALLOWED_COMMANDS` paragraph (two commands); and a "Matured digests: serving" subsection (stamps, restamp,
  the gate, exclusions, how a human edits a pin).
- [X] T035 [P] (PR-B) Add the operator step to `docs/runbooks/Server-Setup-Runbook.md` §6.5 beside the `main`
  protection: protect `renovate-digest-record` with push allowlist `mcm-renovate`, no force push, no deletion (R6).
- [X] T036 (each PR) Refresh the openwiki pages whose `resource` changed (`node scripts/wiki-refresh.mjs --stale`, then
  `--diff`, edit, `--record`); expected `openwiki/runbooks/renovate.md` and `openwiki/runbooks/server-setup.md`.
  - **Done when**: `--stale` exits 0.
- [X] T037 (PR-B, before merge) Quickstart V4: forge dry run of `renovate.yml` on the PR-B branch (dispatch, `dryRun: full`).
  - **Done when**: the log shows the raw-URL fetch with HTTP 200, no `internalHostAccess` warning, and for a matured
    fixture tag a `DRY-RUN: Would commit` naming the stamp and digest lines; the recorder step took < 60 s (plan
    Performance Goals); quoted here.
  - **Result** 2026-12-21, in two halves (research R12: a dispatch reads `main`'s `renovate.json`). Forge: run 10058 on the
    branch, `dryRun: true`, succeeded, verdict step included. Local, Renovate 45.39.0 on the branch's rules against the
    real forge through a GET-only proxy: 27 of 27 record fetches HTTP 200, no internal-host warning, 63 pins read; 19 pins of 6 images had a
    newer digest, all `pendingChecks: true` on `renovate/digest-pins` (recorded that day), no docker `digest` update on any branch.
    Nothing in the real record had aged 3 days yet, so the matured commit is T021's evidence, not this run's. Recorder: 27 images in 2.4 s.
  - The proxy answered `/user`, `/orgs` and `/issues` itself, because the token used could not read them.
- [X] T038 (after merge of PR-A) Operator: create the `renovate-digest-record` branch protection (T035's step), then
  confirm the next recorder run wrote its first commit as `mcm-renovate`.
  - **Done** 2026-12-21. The scheduled run at 03:03 UTC created the branch: `d3bbad31` (seed) and `372eadb5` (27 records), author and committer `mcm-renovate`. The rule, made at 03:43 UTC, allows pushes by `mcm-renovate` only.
- [X] T039 **Close-out re-search**: re-run T001's searches; every remaining hit in a doc that states current procedure
  is fixed or justified here.
  - **Result** 2026-12-21: the T034 and T036 passages now say what is served and which two commands are allowed. The rest are dated
    accounts of items #308, #349, #350 and #412, and rows about `digest pins` that still hold. T001's two "no change" verdicts stand.
- [X] T040 **Open the PR** (each of PR-A, PR-B, PR-C) from a real branch (`git push origin HEAD:<branch>`, then
  `node scripts/forge-pr.mjs open`). Tick this task in the last PR's last commit and quote the branch, PR numbers and
  that commit's sha. CI evidence goes in the PR's closing comment and item #1313's, never in this file.
  - PR-A #1317 (`121-matured-base-digests`), PR-B #1318 (`121-matured-digest-serving`, merged as `b31c2e3e`), PR-C #1319
    (`121-matured-digest-report`, feature commit `9ba2428f`; a commit cannot quote its own sha).
- [ ] T041 (after merge) Quickstart V5: in the first window ≥ 3 days after the seed run, confirm SC-001 (a `digest pins`
  PR moves a served pin to the newest matured digest, diff = stamp + digest lines only); after one failed recorder run,
  SC-004 in the weekly digest; two weeks after the seed run, SC-005 (no served pin older than 10 days while the record
  holds a matured newer digest, held stateful images aside) from the weekly digest's Matured digests section. Record
  on item #1313, then close it if every acceptance criterion holds.

---

## Dependencies & Execution Order

- **Phase 1–2** block everything (T004's inventory is read by the recorder, restamp, the gate and the digest).
- **US1 recorder (T005–T012)** → PR-A; can merge alone: it records while nothing reads the record, building real
  history for PR-B. T038 (operator protection) follows PR-A's merge.
- **US1 serving (T013–T021)** depends on PR-A merged and at least one recorder run; **US2 (T022–T025)** depends on
  T018 (it narrows rules T018 adds beside). Both ride PR-B, which also needs T037 before merge.
- **US3 (T026–T030)** depends on PR-A only; PR-C can go in parallel with PR-B.
- Within each story: tests RED → implementation GREEN.

### Parallel opportunities

- T002 ∥ T003. T005, T006, T007 are blocks of one file: write together, RED together.
- T013 ∥ T014 ∥ T015 (three files). T022 ∥ T023. T026 ∥ T028. T031, T033, T035 (docs) ∥ code tasks.

## Parallel Example: User Story 1 (PR-B)

```bash
Task: "restamp tests in scripts/__tests__/digest-recorder.test.mjs"          # T013
Task: "gate tests in scripts/__tests__/check-matured-digest-coverage.test.mjs" # T014
Task: "Renovate contract guard in scripts/__tests__/matured-digest-config.guard.test.mjs" # T015
```

## Implementation Strategy

1. **MVP = PR-A + PR-B** (US1, with US2's rule narrowing): the defect is fixed once the bot is served the record.
2. PR-A first: zero behaviour change, starts the history clock — every day it runs earlier is a day of history PR-B
   can use (spec edge case "Bootstrap").
3. PR-C adds visibility; it can land before or after PR-B.

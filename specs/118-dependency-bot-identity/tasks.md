---

description: "Task list for feature 118: dependency bot identity"
---

# Tasks: Dependency bot identity

**Input**: Design documents from `specs/118-dependency-bot-identity/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: REQUIRED (constitution "Test-Driven Development", NON-NEGOTIABLE). Each test task names its acceptance
scenarios and a **Verify RED**; its paired implementation task carries a **Verify GREEN**. Doc and config tasks use
"Done when". `node --test` flags go **before** the file path: a `--test-name-pattern` after the path is ignored and
everything runs (AGENTS.md instrument trap). Every RED and GREEN run must also show **0 skipped**.

**Organization**: by user story. All code lives in `scripts/` and `.forgejo/`: repository automation, Node built-ins
only (plan.md Technical Context).

**Owner stop points (FR-027)**: T013 and T014 are the owner's. Engineering stops and asks there, and never creates
the account, issues the token, sets the secret or closes a PR itself.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1–US4)

---

## Phase 1: Setup

- [x] T001 **Doc-impact sweep** (constitution "Documentation"). Terms this feature renames, removes or changes the
  meaning of: policy field `author` (→ `accounts.*`), `DASHBOARD_ITEM` / `DASHBOARD` (→ `dashboardItem`), the
  meaning of `RENOVATE_TOKEN` (owner PAT → `mcm-renovate` token), "`renovate` PAT",
  `dependency-automerge-policy`, `readRecords`, `failureDigest`, `item #29`, `CI_DIGEST_TOKEN` (its author now
  matters), new label `automerge/non-bot-work`. Swept 2026-12-13 with
  `git grep --untracked -n -F "<term>" -- '*.md' ':!specs/' ':!docs/proposals/' ':!docs/decisions/'`:
  - [x] `author` (policy), `DASHBOARD_ITEM`, `readRecords`, `failureDigest`: no doc hits
  - [x] `docs/runbooks/Server-Setup-Runbook.md:1595` and `:1927` ("least-privilege `renovate` PAT … `RENOVATE_TOKEN`") → T040
  - [x] `docs/runbooks/Server-Setup-Runbook.md:1862` (§15.3 secret list): no change, because the secret's name is unchanged
  - [x] `docs/runbooks/Server-Setup-Runbook.md` §6.5 token inventory: lists none of `RENOVATE_TOKEN`, `DEP_AUTOMERGE_TOKEN`, `CI_DIGEST_TOKEN` → T040 (FR-007)
  - [x] `docs/runbooks/renovate.md:1380` (preflight row) → T039
  - [x] `docs/runbooks/renovate.md:1498` (§11 policy row) and §11's identity row → T039
  - [x] `docs/runbooks/renovate.md:231` ("Which credential does what") → T039
  - [x] `docs/runbooks/renovate.md:1543` (§11 controls table) → T039 (adds the non-bot-work label row)
  - [x] `docs/runbooks/renovate.md:195`, `:1455`, `:1609` (`item #29`): no change, because Renovate keeps #29 (research R8)
  - [x] `docs/MCM-Learnings.md:432`: no change, because it names the policy path and controller, which are unchanged
  - [x] `openwiki/projects/ci-cd-pipeline.md:104`: no change. It is a canonical page with no `resource`, and "a bot that is not on the push whitelist" stays true
  - [x] `openwiki/runbooks/renovate.md:705`, `:718`, `:275`, `:334`: refreshed from its resource → T042
  - [x] `openwiki/runbooks/backlog.md:226`, `openwiki/projects/design-system.md:217`, `.claude/skills/forgejo-issues/SKILL.md:44` (`item #29`): no change (R8)
  - [x] `docs/runbooks/ci-diagnostics.md:785` ("Write side: `CI_DIGEST_TOKEN`") → T041 (a digest now counts only from `accounts.ciDigest`)
  - [x] other `CI_DIGEST_TOKEN` hits (`ci-diagnostics.md` 800–909, `ci-evidence-pipeline.md`, `openwiki/runbooks/ci-*.md`, `infra-image-scanning.md`): no change, because the token and its scopes are unchanged
- [x] T002 **Record the test baseline** (feature 108, FR-027). Before the first code task, run
  `node scripts/backlog.mjs record-tests --spec specs/118-dependency-bot-identity --point baseline` and record the count
  and the commit it prints in this task. It comments the baseline on proposal #1259. When that issue is not an open
  proposal, nothing is posted and that is not a failure. On a non-zero exit (3 credential, 4 authorisation,
  5 transport), record the counts and the exit code here, say so, and continue.
  - **Recorded 2026-12-13**: 6879 test declarations at `6332451` (nodeTest 2890, jest 2157, playwright 214,
    pytest 1212, rust 348, maestro 47, rego 9, shell 2); posted on proposal #1259; exit 0.

---

## Phase 2: Foundational: policy version 2 (blocks every story)

**Purpose**: the one place each account is named (data-model.md "Account settings"), and the test harness speaking
it. Until this lands, no story's test can express "the right account".

- [x] T003 Write the version-2 policy guard cases in `scripts/__tests__/dependency-automerge-policy.guard.test.mjs`.
  The live policy has `version: 2`, an `accounts` object with `dependencyBot`, `automerge`, `ciDigest` (data-model.md
  `Account settings.accounts.*`: login pattern) and `dashboardItem` (data-model.md `Account settings.dashboardItem`:
  positive integer). A copy with `author` instead of `accounts` is invalid. A copy missing any `accounts.*` key is
  invalid. The small validator and ajv agree on each broken copy, as the existing cases do. **Change** the existing
  `author` assertions (line 35 broken copy, line 71–73 test) to the `accounts.*` premise and delete none (FR-024).
  - **Scenarios covered**: FR-021 (named in one place), FR-024
  - **Verify RED**: `node --test scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: ≥3 failing — `missing accounts` / `must be 2` / `unexpected property author`
- [x] T004 Implement policy version 2. Copy `specs/118-dependency-bot-identity/contracts/dependency-automerge-policy.schema.json`
  to `scripts/schemas/dependency-automerge-policy.schema.json`. Rewrite `.forgejo/dependency-automerge-policy.json`
  with `"version": 2` (data-model.md `Account settings.version`),
  `"accounts": { "dependencyBot": "mcm-renovate", "automerge": "mcm-automerge", "ciDigest": "jumbleknot" }`
  (data-model.md `Account settings.accounts.dependencyBot`, `Account settings.accounts.automerge`,
  `Account settings.accounts.ciDigest`) and `"dashboardItem": 29` (data-model.md `Account settings.dashboardItem`),
  and remove `author` (prerequisite: T003 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: 0 failures, 0 skipped
- [x] T005 Refactor the controller test harness in `scripts/__tests__/dependency-automerge.test.mjs` (Test refactor,
  FR-024). The `policy` fixture uses `accounts` (`BOT`, `AUTOMERGER`, `DIGESTER` constants) instead of `author`. The
  `forge()` fake's comments become `{ body, user: { login }, html_url, created_at }`, defaulting to `AUTOMERGER`.
  The `records()` helper reads with that author. Add `prCommits` (default: every commit by `BOT`), `addPrLabel` and
  `removePrLabel` to the fake io, recording calls. Every existing case is kept, and an `author: 'a-person'` case
  still means "not the bot".
  - **Scenarios covered**: harness only (no new behaviour)
  - **Verify RED**: `node --test scripts/__tests__/dependency-automerge.test.mjs` → expected: failures where `preCheck` still reads `policy.author` — `reason 'author'` on bot-authored fixtures
- [x] T006 Read `accounts` and `dashboardItem` everywhere the old values were used: `scripts/lib/automerge-policy.mjs`
  `preCheck` compares `pr.user.login` with `policy.accounts.dependencyBot` (data-model.md `Account settings.accounts.dependencyBot`).
  `scripts/dependency-batch.mjs` `DASHBOARD_ITEM` and `scripts/renovate-health.mjs` `DASHBOARD` come from
  `readPolicyFile().dashboardItem` (data-model.md `Account settings.dashboardItem`). Update the header comment of
  `scripts/dependency-automerge.mjs` ("a PR not opened by policy.author" → `accounts.dependencyBot`)
  (prerequisite: T005 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge.test.mjs scripts/__tests__/dependency-batch.test.mjs scripts/__tests__/renovate-health.test.mjs` → expected: 0 failures, 0 skipped
- [x] T007 Add to the policy guard (`scripts/__tests__/dependency-automerge-policy.guard.test.mjs`) a source assertion
  that no literal dashboard number remains: `scripts/dependency-batch.mjs` and `scripts/renovate-health.mjs` contain
  no `= 29`. Prove it with a mutation RED: reintroduce `export const DASHBOARD_ITEM = 29;`, observe the failure, then
  revert.
  - **Scenarios covered**: FR-026 (owner assumptions removed: the dashboard as a setting)
  - **Verify RED** (mutation): `node --test --test-name-pattern "dashboard" scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: 1 failing — `literal dashboard item`
  - **Verify GREEN**: same command after reverting the mutation → expected: 0 failures

**Checkpoint**: policy v2 is in place, every existing test passes, and stories can start.

---

## Phase 3: User Story 1: the dependency bot proposes under its own account (P1) 🎯 MVP

**Goal**: only `accounts.dependencyBot`'s PRs can merge automatically, and Renovate runs as that account or not at all.

**Independent Test**: quickstart V4. A live scheduled run under `mcm-renovate` moves a branch. An owner PR copying a
bot PR's footer, branch and table is not merged.

### Tests for User Story 1 ⚠️

- [x] T008 [P] [US1] Eligibility-by-author cases in `scripts/__tests__/dependency-automerge.test.mjs`:
  (a) a green PR by `BOT` with the Renovate marker on `renovate/ci-tooling` is merged.
  (b) a green PR by the repository owner (`jumbleknot`) with the marker, branch `renovate/ci-tooling` and a valid
  table is **not** merged, with reason `author`.
  (c) a green PR by `BOT` without the marker is not merged, with reason `author`.
  - **Scenarios covered**: US1-AC1 (by-author identity), US1-AC2, US1-AC3; FR-002, FR-003, FR-004
  - **Verify RED** (mutation, because T006 already reads `accounts`): change `preCheck` to accept `pr.user?.login` whenever the Renovate marker is present, then run `node --test --test-name-pattern "author" scripts/__tests__/dependency-automerge.test.mjs` → expected: (b) failing — the owner look-alike is merged. Revert
- [x] T009 [P] [US1] Preflight identity cases in `scripts/__tests__/renovate-verdict.test.mjs`
  (contracts/weekly-report-and-preflight.md "Renovate preflight"). With a fake `get`, `GET /user` → `{ login: 'mcm-renovate' }`
  passes. `{ login: 'jumbleknot' }` yields `RENOVATE_TOKEN belongs to jumbleknot, not the dependency bot account mcm-renovate`.
  A new pure `dependencyBotFrom(policy)` returns `accounts.dependencyBot`, and throws an error naming
  `.forgejo/dependency-automerge-policy.json` for a policy with no `accounts`. The existing 401/403 cases are kept.
  - **Scenarios covered**: US1-AC5; FR-008, FR-010 (the owner's token is refused at runtime)
  - **Verify RED**: `node --test --test-name-pattern "identity|dependencyBotFrom" scripts/__tests__/renovate-verdict.test.mjs` → expected: 3 failing — `preflight` returns no identity problem; `dependencyBotFrom is not a function`

### Implementation for User Story 1

- [x] T010 [US1] Extend `preflight(get, repo, { dependencyBot })` in `scripts/renovate-verdict.mjs`, and add
  `dependencyBotFrom(policy)`. `runPreflight` passes `dependencyBotFrom(readPolicyFile())`, and the probe compares the
  `/user` body's `login` with it. `runPreflight` prints
  `✓ RENOVATE_TOKEN is <login>, the dependency bot account` on success. The token value is never printed
  (prerequisite: T009 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-verdict.test.mjs` → expected: 0 failures, 0 skipped
- [x] T011 [US1] Confirm T008 is GREEN with the mutation reverted (`preCheck` in `scripts/lib/automerge-policy.mjs` as T006 left it). No new code is expected.
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge.test.mjs` → expected: 0 failures, 0 skipped
- [x] T012 [P] [US1] Rewrite the header of `.forgejo/workflows/renovate.yml`. The OPERATOR PREREQUISITE now names
  the restricted `mcm-renovate` account (Write on this repository only, not on `main`'s push whitelist, its own
  primary email), its token's **four** scopes (`read:user`, `read:organization`, `write:repository`, `write:issue`),
  stored as `RENOVATE_TOKEN`, and that the preflight refuses a token of any other account. Rename the preflight step
  label to say so. The wiring is unchanged.
  - **Done when**: `node --test scripts/__tests__/renovate-workflow.guard.test.mjs` passes, and `git grep -n "Create a Forgejo PAT \`renovate\`" .forgejo/` finds nothing
- [x] T013 [US1] **OWNER — stop and ask** (quickstart V2; FR-005, FR-006, FR-027). Ask the owner to create
  `mcm-renovate`: restricted, its own primary email, Write collaborator on `jumbleknot/mcm`, **not** on `main`'s push
  whitelist, one token with exactly the four scopes. Engineering then inspects with the read token and records here:
  the collaborators list, the push whitelist (still `["jumbleknot"]`) and the account's restricted flag.
  - **Done when**: the three inspection results are recorded in this task (SC-009)
  - **Recorded 2026-12-13** (the owner created the account and token; inspected with the read token):
    collaborators of `jumbleknot/mcm` = `mcm-automerge`, `mcm-renovate`, and `mcm-renovate`'s permission is
    `write`. `main`'s push whitelist is still `["jumbleknot"]` (merge whitelist `[]`). `mcm-renovate`:
    `restricted: true`, `is_admin: false`, `active: true`, with its own primary email (a plus-address distinct
    from the owner's). The token's four scopes are confirmed by its first preflight at T047.
- [x] T014 [US1] **OWNER — stop and ask** (quickstart V3; FR-010, SC-011). Re-measure the open `renovate/*` PRs and
  the remote `renovate/*` branches, and record the counts. Ask the owner to merge or close any PR and remove any
  leftover branch until both are zero. Before the merge, run `node scripts/backlog.mjs setup-labels` (issue token) so
  `automerge/non-bot-work` exists before the first live pass needs it. Ask the owner to replace the Actions secret
  `RENOVATE_TOKEN` with the T013 token in the same window as merging the first PR (either order is safe: research R7).
  - **Done when**: both counts are recorded as 0 immediately before the switch, `setup-labels` reports the label created or present, and the owner confirms the secret swap
  - **Recorded 2026-12-13**: open `renovate/*` PRs 0, remote `renovate/*` branches 0 (also 0 at the earlier
    measurement, so nothing to merge or close). `setup-labels`: `created label automerge/non-bot-work`, exit 0;
    the label is present. The owner confirmed the `RENOVATE_TOKEN` swap to the `mcm-renovate` token on 2026-12-13;
    re-measured immediately before it: open `renovate/*` PRs 0, remote `renovate/*` branches 0.

**Checkpoint**: US1's rules are tested, and the switch is ready once the owner's steps are done.

---

## Phase 4: User Story 2: only the right account's records count (P1)

**Goal**: a ledger record counts only from `accounts.automerge`, a digest only from `accounts.ciDigest`, and the
weekly report lists what was ignored (contracts/controller-identity.md steps 2 and 5,
contracts/weekly-report-and-preflight.md).

**Independent Test**: a valid-looking `deploy … outcome=success` record posted on #1253 by another login changes
nothing in a pass or in the weekly report, and the report lists it as ignored.

### Tests for User Story 2 ⚠️

- [x] T015 [P] [US2] Ledger unit cases in `scripts/__tests__/dependency-automerge.test.mjs`
  (data-model.md `Ledger record`, `Ignored record`). `readRecords(comments)` without `author` throws. With
  `{ author: AUTOMERGER }`, a valid trailer from `someone` lands in `ignored` with `{ source: 'ledger', kind, author, url, at }`.
  A comment with no trailer is in neither list.
  - **Scenarios covered**: FR-011
  - **Verify RED**: `node --test --test-name-pattern "readRecords" scripts/__tests__/dependency-automerge.test.mjs` → expected: ≥2 failing — `readRecords` returns an array, not `{ records, ignored }`
- [x] T016 [P] [US2] Pass-level forged-record cases in `scripts/__tests__/dependency-automerge.test.mjs`, each
  against a `someone`-authored comment:
  (a) a `merged` record for a green eligible PR → the pass still merges it.
  (b) a `retried` record → a qualifying not-caused-by-change failure is still retried once.
  (c) a failed deploy after an automatic merge plus a forged `deploy outcome=success` → the pass sets `automerge/stopped` and exits 1.
  (d) a person's quote of a genuine `merged` record → the genuine one counts once, and the PR is not merged twice.
  - **Scenarios covered**: US2-AC1, US2-AC2, US2-AC3, US2-AC4; SC-003
  - **Verify RED**: `node --test --test-name-pattern "forged|quoted" scripts/__tests__/dependency-automerge.test.mjs` → expected: (a)–(c) failing — the forged record is honoured
- [x] T017 [P] [US2] Digest-author cases in `scripts/__tests__/failure-cause.test.mjs` for a new pure
  `usableDigests(comments, { author, head })` → `{ digests, ignored }` (data-model.md `CI failure digest`). A matching
  digest by `jumbleknot` (the configured `ciDigest`) is usable. The same body by `mcm-automerge` or by
  `forgejo-actions` (a stand-in for the forge's per-run identity: any login other than `ciDigest` is ignored, so its
  real name does not matter) is ignored, with `source: 'ci-digest'`. A digest for another head is in neither list. Plus a pass
  case in `dependency-automerge.test.mjs`: a red eligible PR whose only matching digest is foreign gets **no** retry tick.
  - **Scenarios covered**: US2-AC6; FR-013, SC-004
  - **Verify RED**: `node --test --test-name-pattern "usableDigests|foreign digest" scripts/__tests__/failure-cause.test.mjs scripts/__tests__/dependency-automerge.test.mjs` → expected: failing — `usableDigests is not a function`; the foreign digest earns a retry
- [x] T018 [P] [US2] Weekly-report cases in `scripts/__tests__/renovate-health.test.mjs`. `automergeSection` counts
  only `AUTOMERGER` records (a forged `merged` is not counted). A new pure
  `ignoredForWeek({ ledgerComments, prComments, accounts, now })` selects: foreign ledger trailers created in the last
  7 days (an older one is excluded), and foreign `ci-digest` comments on `renovate/*` PRs created in the week (a
  digest by `ciDigest`, an older one or one on a non-`renovate/*` PR is excluded). Each is returned as data-model.md
  `Ignored record`. A new `ignoredSection(ignored)` renders
  `Ignored for who posted them this week: 2 (1 ledger record, 1 CI failure digest)` plus one linked line each, and
  exactly `Ignored for who posted them this week: none` when empty. `buildDigest` always includes the section.
  - **Scenarios covered**: US2-AC5, US2-AC7, US2-AC8; FR-012, FR-014, SC-005
  - **Verify RED**: `node --test --test-name-pattern "ignored|automergeSection" scripts/__tests__/renovate-health.test.mjs` → expected: failing — `ignoredForWeek is not a function` / `ignoredSection is not a function`; the forged merge is counted

### Implementation for User Story 2

- [x] T019 [US2] `scripts/lib/automerge-ledger.mjs`: `readRecords(comments, { author })` → `{ records, ignored }`
  per contracts/controller-identity.md step 2. `scripts/dependency-automerge.mjs`: pass `policy.accounts.automerge`,
  log ignored records, and have `ctx.record()` append its own comment as `accounts.automerge`'s
  (prerequisite: T015, T016 verified RED).
  - **Verify GREEN**: `node --test --test-name-pattern "readRecords|forged|quoted" scripts/__tests__/dependency-automerge.test.mjs` → expected: 0 failures; then the whole file passes
- [x] T020 [US2] `scripts/lib/failure-cause.mjs`: add `usableDigests`. `scripts/dependency-automerge.mjs`
  `makeControllerIo.failureDigest` returns `usableDigests(comments, { author: accounts.ciDigest, head })`.
  `scripts/lib/automerge-recovery.mjs` reads `.digests` and logs `.ignored` (prerequisite: T017 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/failure-cause.test.mjs scripts/__tests__/dependency-automerge.test.mjs` → expected: 0 failures, 0 skipped
- [x] T021 [US2] `scripts/renovate-health.mjs`: `automergeSection` reads with `{ author: accounts.automerge }`.
  Implement `ignoredForWeek`, and feed it the ledger comments and the comments of `renovate/*` PRs updated in the
  week. Render `ignoredSection` in `buildDigest` (prerequisite: T018 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-health.test.mjs` → expected: 0 failures, 0 skipped

**Checkpoint**: forged and quoted records change nothing, and the report shows them.

---

## Phase 5: User Story 3: a person's fix survives and still merges (P2)

**Goal**: a bot PR carrying any non-bot commit is labelled `automerge/non-bot-work`, gets no rebuild tick, and still
merges when green (research R5, R6, R10; contracts/controller-identity.md).

**Independent Test**: quickstart V6.

### Tests for User Story 3 ⚠️

- [x] T022 [P] [US3] Pure detection cases in `scripts/__tests__/dependency-automerge.test.mjs` for
  `carriesNonBotWork(commits, dependencyBot)` (data-model.md `Bot PR … non-bot work`). All commits by `BOT` → false.
  One commit with author `jumbleknot` → true. A commit with author `BOT` but committer `jumbleknot` → true. A commit
  with `author: null` → true.
  - **Scenarios covered**: FR-015 detection; spec edge case "a coding-agent session signing as the owner counts"
  - **Verify RED**: `node --test --test-name-pattern "carriesNonBotWork" scripts/__tests__/dependency-automerge.test.mjs` → expected: 4 failing — `carriesNonBotWork is not a function`
- [x] T023 [P] [US3] Label reconciliation pass cases in `scripts/__tests__/dependency-automerge.test.mjs`. A bot PR
  with a non-bot commit and no label → `addPrLabel(n, 'automerge/non-bot-work')`. The label present and no non-bot
  commit left → `removePrLabel`. The label removed by hand while non-bot commits remain → added again. A PR not by
  `BOT` is never labelled. `--dry-run` logs `would add` and calls nothing.
  - **Scenarios covered**: US3-AC1, US3-AC6; FR-015, FR-016, SC-007
  - **Verify RED**: `node --test --test-name-pattern "non-bot-work label" scripts/__tests__/dependency-automerge.test.mjs` → expected: ≥4 failing — no label call recorded
- [x] T024 [P] [US3] Recovery and merge cases in `scripts/__tests__/dependency-automerge.test.mjs`. A conflicting
  bot PR with non-bot work → no `rebase-branch=` tick, and the log says `carries non-bot work`. A red one whose
  failure matches a measured signature → no retry tick. A shared-failure fix on main → it is not re-requested (others
  are). A green one → merged. A red one → not merged. A conflicting bot PR **without** non-bot work → rebase tick as
  today.
  - **Scenarios covered**: US3-AC2, US3-AC3, US3-AC4, US3-AC5; FR-017, FR-018, FR-019, SC-006; research R6 extension
  - **Verify RED**: `node --test --test-name-pattern "non-bot work" scripts/__tests__/dependency-automerge.test.mjs` → expected: the three "no tick" cases failing — a tick is recorded
- [x] T025 [P] [US3] Weekly-report case in `scripts/__tests__/renovate-health.test.mjs` for `nonBotWorkSection(prs, accounts)`.
  It selects open PRs authored by `accounts.dependencyBot` that carry `automerge/non-bot-work` (a labelled PR by
  another author, a closed one and an unlabelled bot PR are excluded). It lists them as `#N branch`, or renders exactly
  `Bot pull requests carrying non-bot work: none`. `buildDigest` always includes it.
  - **Scenarios covered**: US3-AC7; FR-020
  - **Verify RED**: `node --test --test-name-pattern "nonBotWork" scripts/__tests__/renovate-health.test.mjs` → expected: failing — `nonBotWorkSection is not a function`
- [x] T026 [P] [US3] Label-list case in `scripts/__tests__/backlog.test.mjs`. The `feature117` label list near
  line 742 and the `setup-labels` assertion near line 906 also include `automerge/non-bot-work`.
  - **Scenarios covered**: research R10 (the label exists before the controller needs it)
  - **Verify RED**: `node --test --test-name-pattern "label" scripts/__tests__/backlog.test.mjs` → expected: failing — `automerge/non-bot-work` missing

### Implementation for User Story 3

- [x] T027 [US3] `scripts/lib/automerge-ledger.mjs` exports `NON_BOT_WORK = 'automerge/non-bot-work'`.
  `scripts/lib/automerge-policy.mjs` exports `carriesNonBotWork`. `scripts/dependency-automerge.mjs`: real-io
  `prCommits` (paginated `GET /pulls/{n}/commits` → `{ sha, author, committer }` logins), `addPrLabel` and
  `removePrLabel` on the PR's issue labels. `judge()` computes `nonBotWork` for each bot PR and reconciles the label
  (live passes only) (prerequisite: T022, T023 verified RED).
  - **Verify GREEN**: `node --test --test-name-pattern "carriesNonBotWork|non-bot-work label" scripts/__tests__/dependency-automerge.test.mjs` → expected: 0 failures
- [x] T028 [US3] `scripts/lib/automerge-recovery.mjs`: skip every `rebase-branch=` tick (rebase, retry, re-request)
  for a PR with `nonBotWork`, logging `#N: carries non-bot work — no rebase, retry or re-request; left to a person`.
  Shared-failure counting is unchanged (prerequisite: T024 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge.test.mjs` → expected: 0 failures, 0 skipped
- [x] T029 [US3] `scripts/renovate-health.mjs`: add `nonBotWorkSection`, fed by open PRs authored by
  `accounts.dependencyBot` that carry `automerge/non-bot-work` (prerequisite: T025 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/renovate-health.test.mjs` → expected: 0 failures, 0 skipped
- [x] T030 [US3] `scripts/backlog.mjs`: add `automerge/non-bot-work` to the label set beside `automerge/paused` and
  `automerge/stopped` (line ~80), with a colour and the description "A bot PR carrying a commit not made by the
  dependency bot: never rebased automatically, merges when green" (prerequisite: T026 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/backlog.test.mjs` → expected: 0 failures, 0 skipped

**Checkpoint**: a person's fix is labelled and protected, and still merges.

---

## Phase 6: User Story 4: one job per account, each a named setting (P3)

**Goal**: accounts are settings, a bot that doubles as another role is rejected, and the docs describe the three
accounts.

**Independent Test**: renaming `accounts.dependencyBot` in a fixture policy changes whose PRs are eligible, with no
code change. A fixture with `dependencyBot === automerge` is refused before any act.

### Tests for User Story 4 ⚠️

- [x] T031 [P] [US4] Controller cases in `scripts/__tests__/dependency-automerge.test.mjs`. A policy with
  `dependencyBot === automerge` → exit 1, `name the same account`, and no io write. The same for
  `dependencyBot === ciDigest`. `automerge === ciDigest` is valid. Renaming `accounts.dependencyBot` to `other-bot`
  makes `other-bot`'s PR eligible and `BOT`'s not.
  - **Scenarios covered**: US4-AC2, US4-AC3; FR-021, FR-022
  - **Verify RED**: `node --test --test-name-pattern "same account|renamed bot" scripts/__tests__/dependency-automerge.test.mjs` → expected: the two "same account" cases failing — the pass proceeds
- [x] T032 [P] [US4] Live-policy guard in `scripts/__tests__/dependency-automerge-policy.guard.test.mjs`. In the live
  file, `accounts.dependencyBot` differs from `accounts.automerge` and from `accounts.ciDigest`, and is **not** the
  repository owner parsed from `origin` (`parseOrigin(readOrigin()).owner`, falling back to `jumbleknot` when there
  is no origin). Mutation RED: set `dependencyBot` to `jumbleknot`, observe the failure, revert.
  - **Scenarios covered**: US4-AC1, US4-AC3; FR-010, FR-022, FR-024, SC-013
  - **Verify RED** (mutation): `node --test --test-name-pattern "owner|distinct" scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: 1 failing — `dependencyBot must not be the repository owner`
  - **Verify GREEN**: same command after reverting → 0 failures

### Implementation for User Story 4

- [x] T033 [US4] Add the two distinctness problems to `policyProblems()` in `scripts/dependency-automerge.mjs`
  (contracts/controller-identity.md step 1). `accounts.dependencyBot` must differ from `accounts.automerge` and from
  `accounts.ciDigest`, per the validation rules of data-model.md `Account settings.accounts.dependencyBot`,
  `Account settings.accounts.automerge` and `Account settings.accounts.ciDigest` (prerequisite: T031 verified RED).
  - **Verify GREEN**: `node --test scripts/__tests__/dependency-automerge.test.mjs scripts/__tests__/dependency-automerge-policy.guard.test.mjs` → expected: 0 failures, 0 skipped
- [x] T034 [P] [US4] `.forgejo/workflows/dependency-automerge.yml` header: one paragraph naming the three accounts
  and their jobs, and pointing to `accounts` in the policy as the one place they are named.
  - **Done when**: `node --test scripts/__tests__/dependency-automerge-workflow.guard.test.mjs` passes and the header names `accounts.dependencyBot`, `accounts.automerge`, `accounts.ciDigest`

**Checkpoint**: all four stories are implemented and tested offline.

---

## Phase 7: Polish and cross-cutting

- [x] T035 Run the touched suites together:
  `node --test scripts/__tests__/dependency-automerge.test.mjs scripts/__tests__/dependency-automerge-policy.guard.test.mjs scripts/__tests__/dependency-automerge-workflow.guard.test.mjs scripts/__tests__/failure-cause.test.mjs scripts/__tests__/renovate-health.test.mjs scripts/__tests__/renovate-verdict.test.mjs scripts/__tests__/renovate-dashboard.test.mjs scripts/__tests__/renovate-workflow.guard.test.mjs scripts/__tests__/dependency-batch.test.mjs scripts/__tests__/backlog.test.mjs`
  - **Done when**: 0 failures and 0 skipped, with the totals recorded here
  - **Recorded 2026-12-13**: tests 469, pass 469, fail 0, cancelled 0, skipped 0, todo 0.
- [x] T036 Controller dry run against the live forge, from the dev container:
  `node scripts/dependency-automerge.mjs pass --dry-run` (read token only).
  - **Done when**: exit 0, the policy is valid, and the ledger read reports `ignored 0` (#1253 has no comments). Record the output's summary lines here
  - **Recorded 2026-12-13**: exit 0 (the policy validated: an invalid one stops at step 1 with exit 1).
    `ledger #1253: 0 record(s); ignored 0 not posted by mcm-automerge` · `nothing to merge this pass`.
- [x] T037 Weekly report dry run: `node scripts/renovate-health.mjs --dry-run`.
  - **Done when**: the digest text contains both `Ignored for who posted them this week:` and `Bot pull requests carrying non-bot work:` lines. Record them here
  - **Recorded 2026-12-13**: exit 0 (run with the local issue token). `Ignored for who posted them this week: none` ·
    `Bot pull requests carrying non-bot work: none`. (Unrelated, existing: the mobile-results read answered 401
    with the issue token, so that section said `unknown`.)
- [x] T038 [P] File the backlog follow-up from research R4 with `node scripts/backlog.mjs` (see the forgejo-issues
  skill). The CI digest account is the owner's (`CI_DIGEST_TOKEN`), so a digest quoted by the owner still counts. The
  item proposes a dedicated digest account, and is out of scope here.
  - **Done when**: the item number is recorded here and in `research.md` R4
  - **Recorded 2026-12-13**: item #1260 (type/tech-debt, priority/p3).
- [x] T039 [P] `docs/runbooks/renovate.md`. §2 "Which credential does what" (line ~231) gets the three accounts and
  which token is whose. §9's preflight row (line ~1380) gets the identity probe. §11's identity and policy rows (line
  ~1498) get `accounts` and `dashboardItem`. A new §11 subsection, "Accounts, the non-bot-work label and rotating
  the bot's credential", covers the three jobs, what the label means and how to clear it (the commits leave, or a
  person asks for a rebuild by ticking the box themselves, which discards their commits), and rotation (new token as
  `mcm-renovate` with the four scopes → replace `RENOVATE_TOKEN` → the next run's preflight prints the identity line
  → revoke the old token). §11's controls table (line ~1543) gets the label. §12 triage gets "read the ignored
  records line".
  - **Done when**: every hit for this file in T001 is resolved, and FR-025's four topics (the three accounts, their jobs, the label, rotation) each have a heading or table row
- [x] T040 [P] `docs/runbooks/Server-Setup-Runbook.md`. §6.5 token inventory gets rows for `mcm-renovate`'s token
  (`RENOVATE_TOKEN`, four scopes, held by `mcm-renovate`, CI secret only, never in the dev container),
  `DEP_AUTOMERGE_TOKEN` (`mcm-automerge`) and `CI_DIGEST_TOKEN`. Lines ~1595 and ~1927 say the token belongs to the
  restricted `mcm-renovate` account rather than a `renovate` PAT.
  - **Done when**: FR-007's "listed in the record of long-lived credentials" holds, and T001's hits for this file are resolved
- [x] T041 [P] `docs/runbooks/ci-diagnostics.md` §"Write side: `CI_DIGEST_TOKEN`" (line ~785): one paragraph saying
  that the automerge controller counts a digest toward a retry only when it is posted by `accounts.ciDigest`. The
  degraded per-run-token digest is ignored, and the effect is no retry. Name the weekly report's ignored-records line.
  - **Done when**: the paragraph exists and links `docs/runbooks/renovate.md` §11
- [x] T042 Refresh the wiki pages whose resources changed, in this PR (V17). Run `node scripts/wiki-refresh.mjs --stale`,
  then per page `--diff`, edit only what it invalidates, then `--record`, for `openwiki/runbooks/renovate.md`,
  `openwiki/runbooks/server-setup.md` and `openwiki/runbooks/ci-diagnostics.md` (wiki-refresh skill). Run it from a
  worktree with a real `CI=true pnpm install --frozen-lockfile`, because the script needs `yaml`.
  - **Done when**: `node scripts/wiki-refresh.mjs --stale` lists none of the three, and `pnpm nx okf-lint infrastructure-as-code --output-style=static` passes
  - **Recorded 2026-12-13**: `renovate.md` and `ci-diagnostics.md` edited where the diff invalidated them (the
    preflight identity, the three accounts, eligibility by author, trust by author, the non-bot-work label, the two
    weekly lines; whose digest counts); `server-setup.md` fingerprint-only (it names no Renovate token and carries
    no inventory rows). `--stale` lists nothing (exit 0); okf-lint: 78 concepts conformant, exit 0.
- [x] T043 **Close-out re-search**: re-run T001's command for the OLD identifiers (`"author"` in the policy context,
  `DASHBOARD_ITEM`, "`renovate` PAT", "Create a Forgejo PAT `renovate`") across `*.md`, `.forgejo/` and `scripts/`.
  Every remaining hit in a doc that states current procedure is fixed, or justified here.
  - **Done when**: the hit list and dispositions are recorded here
  - **Recorded 2026-12-13**: "`renovate` PAT", "Create a Forgejo PAT `renovate`", `policy.author`,
    "policy's `author`", `"author"`: no hits. `DASHBOARD_ITEM`: 5 hits in `scripts/dependency-batch.mjs`, kept on
    purpose: the exported name is unchanged for its callers and its value is now `readPolicyFile().dashboardItem`
    (the guard from T007 forbids a literal). `item #29` hits stay (research R8).
- [x] T044 Run CI's cheap set before pushing: `pnpm nx run infrastructure-as-code:preflight --output-style=static`.
  - **Done when**: exit 0, with the test totals recorded here
  - **Recorded 2026-12-13**: exit 1. tests 3136, pass 3135, fail 1, cancelled 0, skipped 0. The one failure is
    `check-pnpm-version.test.mjs` "GREEN on the real tree: the installed pnpm is the root pin" (`pnpm on PATH is
    12.25.1, but packageManager pins 12.28.0`). It fails identically on the untouched main checkout in this dev
    container, so it is the container's toolchain, not this change; pnpm was not reinstalled because other
    sessions share the container. CI's `guardrails` runs the same set on its own pinned pnpm.
- [x] T045 **Record the test count** (feature 108, FR-027), after the last code commit and immediately before opening
  the PR. Run `node scripts/backlog.mjs record-tests --spec specs/118-dependency-bot-identity --point close-out` and
  record the count, the delta since the merge base and the exit code in this task. When the issue is not an open
  proposal, nothing is posted and that is not a failure. On a non-zero exit, record the counts and the exit code here,
  say so, and continue.
  - **Recorded 2026-12-13**: 6911 test declarations at `9a64846` (nodeTest 2922, jest 2157, playwright 214, pytest
    1212, rust 348, maestro 47, rego 9, shell 2); +32 since the merge base `3b939ba` (6879); posted on proposal
    #1259; exit 0.
- [x] T046 **Open the PR** from a real branch (`git push origin HEAD:118-dependency-bot-identity`, then
  `node scripts/forge-pr.mjs open`), titled `feat(118): the dependency bot proposes under its own account [Partial Feature]`.
  Merge it **only** after T013 and T014 are done (plan.md "Delivery shape"). Tick this task in the branch's LAST commit
  and quote the branch, the PR number and that commit's sha. CI evidence goes in the PR's closing comment, never here.
  - **Recorded 2026-12-13**: branch `118-dependency-bot-identity`, PR #1261, opened after T045; ticked in the
    branch's last commit, after T013 and T014 were recorded (its sha is quoted in the PR's closing comment).
- [x] T047 (after merge) **Live run under the new account** (quickstart V4; FR-028, SC-001, SC-012). Record the
  `renovate/*` heads before, wait for the next scheduled run (or dispatch with `dryRun=false`), and record the heads
  after: at least one moved. Also record the preflight's identity line, each new PR's `user.login` and its commits'
  logins (all `mcm-renovate`), and that `guardrails` and `app-ci` started without approval. If they wait for
  approval, stop and ask (research R9).
  - **Identity before the live run (2026-12-13)**: `renovate.yml` dispatched with `dryRun=true` on `8aaa59ab`
    (run 9320): the `renovate` job succeeded past the identity preflight, and `renovate/mode` read
    "DRY RUN (creates nothing)".
  - **Heads before**: 0 `renovate/*` branches at 2026-12-13 19:44 UTC (measured before the T014 swap).
  - **The live run**: Friday's window run of `renovate.yml`, run 9701 (scheduled, on `08dfb136`), with
    `advisory-check` starting at 07:00:55 and `renovate` at 07:03:11 UTC on 2026-12-18. Both succeeded. The
    preflight step is unconditional, so the job's success means `GET /user` returned `mcm-renovate`. This forge
    serves no job logs through the API, so the identity line itself was not read. The scheduled runs on 14–18 Dec
    and the dispatches on 14 Dec created no branches, which is expected outside the window.
  - **Heads after (measured 10:20 UTC)**: six branches, all created by run 9701 between 07:05 and 07:09 UTC:
    `renovate/lock-file-maintenance` `c183de14` (#1288), `renovate/ci-tooling` `65bd6663` (#1289),
    `renovate/digest-pins` `161653c5` (#1290), `renovate/docker-images` `a1ae0780` (#1291),
    `renovate/patch-and-minor` `fcc09f1a` (#1292), `renovate/keycloak` `c45bb600` (#1293). No other `renovate/*`
    PR was opened after 2026-12-13.
  - **Who proposed them**: `user.login` is `mcm-renovate` on all six PRs. Each PR has one commit, and its
    `author.login` and `committer.login` are both `mcm-renovate`. No null logins.
  - **CI started without approval (R9 does not apply)**: on every head, `guardrails` (6 jobs) and `app-ci` started
    under `pull_request` within 3–30 minutes of the push, with no approval step: #1288 07:05/07:09,
    #1289 07:15/07:20, #1290 07:28/07:32, #1291 07:37/07:39, #1292 07:43/07:47, #1293 07:51/07:52 (app-ci first,
    then guardrails). `infra-image-scan` also ran.
  - **Controller view at 10:21 UTC** (`node scripts/dependency-automerge.mjs pass --dry-run`, exit 0):
    - The ledger has 0 records, and none was ignored as not posted by `mcm-automerge`.
    - #1288, #1291 and #1292 are eligible. #1289 (touches the controller workflow), #1290 (a never-package) and
      #1293 (branch not in the policy) are ineligible.
    - #1288 is red (not a measured not-caused-by-change failure).
    - #1291 and #1292 have required checks pending.
    - No merge this pass.
- [ ] T048 (after merge) **Dashboard request** (quickstart V5; FR-009, SC-012). Record the first `rebased` or
  `retried` ledger record posted by `mcm-automerge` after the switch, the ticked box on #29, and the following
  Renovate run acting on it.
- [ ] T049 (after merge) **A person's fix survives** (quickstart V6; US3, SC-006, SC-007). Push one owner commit to an
  eligible bot PR. Record the label appearing at the next pass, the "no rebase, retry or re-request" log line while
  it conflicts, the commit still present after the next Renovate run, and the automatic merge once green.
- [ ] T050 (after merge) **Open the evidence PR** titled `docs(118): record delivery evidence [Full Feature]`. Set
  spec.md `**Status**` to Delivered and record T047–T049's results in this file. Every task above is checked, so
  `forge-pr.mjs open` accepts the `[Full Feature]` title. Its merge closes proposal #1259.

---

## Dependencies & Execution Order

### Phase dependencies

- **Phase 1** (T001 done, T002) → **Phase 2** (T003–T007) blocks every story.
- **US1** (T008–T014), **US2** (T015–T021), **US3** (T022–T030) and **US4** (T031–T034) all start after Phase 2.
- **Polish** T035–T045 need every story. T046 needs T013 and T014 before **merge**, not before opening.
- **After merge**: T047 → T048 and T049 (any order) → T050.

### Story dependencies

- US2, US3 and US4 do not depend on US1's code. They share `dependency-automerge.test.mjs` and
  `dependency-automerge.mjs`, so test tasks marked [P] across stories still edit one file. Write them one story at a
  time if working alone.
- US3's T028 edits `automerge-recovery.mjs` after US2's T020 (the same file): do T020 first.
- US3's T029 and US2's T021 both edit `renovate-health.mjs`: do T021 first.

### Within each story

Tests are verified RED → implementation is verified GREEN → the touched suite still passes.

## Parallel examples

```bash
# After Phase 2, the test files that do not overlap:
Task: "T009 preflight identity cases in scripts/__tests__/renovate-verdict.test.mjs"
Task: "T017 usableDigests cases in scripts/__tests__/failure-cause.test.mjs"
Task: "T018 ignoredSection cases in scripts/__tests__/renovate-health.test.mjs"
Task: "T026 label-list case in scripts/__tests__/backlog.test.mjs"

# Docs, once the code is green:
Task: "T039 docs/runbooks/renovate.md"
Task: "T040 docs/runbooks/Server-Setup-Runbook.md"
Task: "T041 docs/runbooks/ci-diagnostics.md"
```

## Implementation strategy

### MVP (US1 + US2, both P1)

US1 alone would leave forged ledger records honoured, which is the worst outcome in the spec, so the MVP is both P1
stories. Do Phase 2 → US1 → US2 → stop and validate with T035 and T036.

### Incremental

US3 (protecting a person's fix) matters only once the bot has its own identity. US4's distinctness check and docs
complete the first PR. Everything lands in one PR because all four stories share the controller and its test file,
so splitting them would not make a failure any easier to trace (PR batching). The live evidence is a second PR.

## Completion checklist (cheapest feedback first)

1. `node --test` on each touched file (T035), with 0 failed and 0 skipped
2. `node scripts/dependency-automerge.mjs pass --dry-run` (T036) and `node scripts/renovate-health.mjs --dry-run` (T037)
3. `pnpm nx okf-lint infrastructure-as-code --output-style=static` and `node scripts/wiki-refresh.mjs --stale` (T042)
4. `pnpm nx run infrastructure-as-code:preflight --output-style=static` (T044)
5. CI on the PR: `node scripts/ci-status.mjs` verdict (in the closing comment, not here)
6. Live: T047–T049
7. `rtk gain`

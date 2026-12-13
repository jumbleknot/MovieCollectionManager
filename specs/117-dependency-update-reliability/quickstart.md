# Quickstart: validating feature 117

These are runnable checks that each story works. Commands run from the repository root of a worktree.
`node --test` flags go **before** the path (AGENTS.md instrument trap). Live-forge steps need
`MCM_FORGE_TOKEN`. Write steps need `MCM_FORGE_ISSUE_TOKEN`, or the CI secret `DEP_AUTOMERGE_TOKEN`.

## 0. Unit and guard tiers (every PR of this feature)

```bash
node --test scripts/__tests__/refresh-pinned-sha256.test.mjs \
  scripts/__tests__/check-override-consistency.test.mjs \
  scripts/__tests__/renovate-workflow.guard.test.mjs \
  scripts/__tests__/renovate-health.test.mjs \
  scripts/__tests__/renovate-verdict.test.mjs \
  scripts/__tests__/dependency-advisory-check.test.mjs \
  scripts/__tests__/dependency-batch.test.mjs \
  scripts/__tests__/dependency-automerge.test.mjs \
  scripts/__tests__/dependency-automerge-policy.guard.test.mjs \
  scripts/__tests__/failure-cause.test.mjs \
  scripts/__tests__/renovate-dashboard.test.mjs \
  scripts/__tests__/mobile-flows-tiers.test.mjs \
  scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs
```

Expected: every file passes, and the summary shows `skipped 0`.

## 1. Tool updates arrive complete (Story 1)

```bash
node scripts/refresh-pinned-sha256.mjs --check          # every pin agrees with its publisher, and every *_SHA256_FOR file is in PINS
```

Expected: exit 0, with cargo-llvm-cov listed among the pins. Then make it fail: add a scratch
`scripts/ci-install-zz.sh` with a `ZZ_SHA256_FOR=1` line, run `--check`, and expect exit 1 with
`ci-install-zz.sh` named. Delete the scratch file afterwards.

Live: on the first Renovate window after merge, open the `renovate/ci-tooling` PR. Its diff carries
each bumped `*_VERSION`, the matching `*_SHA256*` lines and `*_SHA256_FOR`, the guardrails
`renovate-config` job is green, and the PR has no human commit (SC-001).

## 2. Breakage shows on main first (Story 2)

```bash
node scripts/check-override-consistency.mjs             # exit 0; no "uncapped" line unless it is exempted, with a reason
node scripts/dependency-advisory-check.mjs --dry-run    # prints verdict=… findings=… filed=0 existing=…
```

Then make it fail: in a scratch branch, change one capped override to `>=X` with no cap. Expect
`check-override-consistency.mjs` to exit 1 and name it (SC-004).

Live: dispatch `renovate.yml` with `dryRun=true`. Expect the run to show the `advisory-check` job
finished before `renovate` started, and the main head to carry a `dependency-advisories` status.
`node scripts/ci-status.mjs status --branch main` lists that status as advisory, not required.

## 3. Grouping (Story 3)

```bash
node --test scripts/__tests__/renovate-workflow.guard.test.mjs   # group order, lockstep sets, automerge:false
```

Live: after the first Friday window, the #311 digest prints `routine PRs: <n>/5` (SC-005).

## 4. Mobile flows do not block (Story 4)

```bash
node scripts/mobile-flows.mjs ci-agent          # every flow<TAB>gate|model-decision, in run order
node --test scripts/__tests__/mobile-flows-tiers.test.mjs scripts/__tests__/app-ci-mobile-tiers.guard.test.mjs
```

Live: in a dispatched app-ci run (`mobile_suite=agents`), a model-decision flow failure shows in the
published mobile counts while `app-e2e` and `trigger-cd` stay green (SC-006).

## 5. Automatic merging (Story 5)

```bash
node scripts/dependency-automerge.mjs pass --dry-run    # prints each open renovate PR with eligible|ineligible(reason), and what it would merge
```

Expected: majors, policy-touching PRs and non-bot PRs show as `ineligible(...)`.

Then pause and resume: add `automerge/paused` to the ledger item. A dry-run pass prints
`paused` and acts on nothing. Remove the label afterwards.

## 6. Self-recovery (Story 6)

`failure-cause.test.mjs` covers the classification table, including the rule that an unmatched
failure counts as caused by the change. Live: the ledger shows `retried`, `rebased` and `re-requested`
records with no person's action in the same week (SC-011).

## 7. Batch helpers (Story 7)

```bash
node scripts/dependency-batch.mjs merge-when-green 999999 --dry-run ; echo "exit=$?"    # expect exit 1, outcome=failed reason=nothing merged: …
node scripts/dependency-batch.mjs wait-for-deploy --sha <a main sha with a failed deploy> --timeout 5 ; echo "exit=$?"   # expect exit 1
node scripts/dependency-batch.mjs merge-when-green --bogus ; echo "exit=$?"              # expect exit 2, nothing done
```

## 8. Weekly visibility (Story 8)

```bash
node scripts/renovate-health.mjs --dry-run
```

Expected sections: shared failure (or none), waiting `<n>` (`±<delta>`), pre-window advisory check,
automerge (merges, deploys, paused or stopped), routine PRs `<n>/5`, and mobile model-decision freshness.

## Done when (SC-009)

The next weekly round after delivery is completed within the limits: the batch is merged and deployed
the same day, with zero Engineer actions, zero hand-started Renovate runs and zero hand ticks. The
ledger and the #311 digest are the evidence. Nobody's recollection counts.

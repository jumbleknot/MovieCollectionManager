# Quickstart: validating governed feature flags

These are runnable checks showing that the feature works. The design is in [plan.md](plan.md),
[data-model.md](data-model.md) and [contracts/](contracts/). Run them from a worktree (AGENTS.md), never from
`/workspaces/mcm`.

## Prerequisites

- A real `CI=true pnpm install --frozen-lockfile` in the worktree for any `pnpm nx` target. A symlinked
  `node_modules` serves only `node --test` and the gate scripts.
- The local observability stack is up, for `unleash-service` on `:4242`: `pnpm nx up-observability infrastructure-as-code`
  (confirm the target name in `infrastructure-as-code/project.json`).
- `.env.local` comes from the documented generator (`scripts/gen-ci-env.mjs` / local-dev runbook) and carries
  `UNLEASH_URL` and the local client token for the BFF, mc-service and the gateway.

## 1. Gate and generator (Story 2, overdue check)

```bash
node --test scripts/__tests__/check-feature-flags.test.mjs scripts/__tests__/generate-feature-flags.test.mjs
node scripts/check-feature-flags.mjs            # expect: 3 records (3 kill-switch) · 0 failures · 0 warnings
node scripts/generate-feature-flags.mjs --check # expect: no drift
```

The fixture suites must cover every rule in [the gate contract](contracts/feature-flags-gate-cli.md#checks-in-order-each-failure-line-names-its-rule-and-the-file).
Among others:

- an incomplete record, which fails and names the field;
- removal at `created` + 31, which fails;
- one extension with a reason, which passes; a second extension, which fails; `created` + 61, which fails;
- a flag tested only `=on`, which fails; a test name with two markers, which fails;
- a release flag 3 days overdue, which **warns** with exit 0; 8 days overdue, which **fails** with exit 1; and the
  same tree with the record deleted or validly extended, which passes;
- the same 8-days-overdue tree with `FLAG_GATE_PR_AUTHOR=mcm-renovate` and `FLAG_GATE_PR_HEAD=renovate/digest-pins`,
  which **warns** with exit 0; with only the branch name and another author, which **fails**; with
  `FLAG_GATE_EVENT=push`, which **warns** with exit 0;
- a kill switch 400 days old, which reports nothing;
- a new `specs/123-x/spec.md` without the decision section, which fails.

Watch the **pass and skip counts** in the `node --test` summary. A skipped test exits 0.

## 2. Each part follows its flag (Story 1, Story 6), against the real local Unleash

```bash
pnpm nx run mcm-app:test:integration --output-style=static -- feature-flags      # BFF: on/off/named user/%/variant/unreachable/unavailable 503
pnpm nx run mc-service:test:integration --output-style=static -- feature_flags
pnpm nx run movie-assistant:test:integration --output-style=static -- -k flags   # includes the migrated three
```

Project and target names are confirmed against `project.json` in tasks. Each suite creates `mcm.test.*` flags through
the local admin API and removes them on teardown. Expected:

- **Named user**: flipping a flag in Unleash changes the answer within one 15 s refresh (assert ≤ 60 s).
- **Percentage**: a 50% rollout over 1,000 synthetic user ids lands between 45% and 55%, and each id gets the same
  answer on a repeat.
- **Unreachable**: with `UNLEASH_URL` pointed at a closed port, the process starts and the first request returns
  immediately with the declared default (assert < 200 ms).
- **Unavailable**: a guarded route answers 503 `…/errors/feature-unavailable`. In the app's unit tier, the message
  helper renders "This feature is temporarily unavailable."

Set `MCM_REQUIRE_LIVE_STACK=1` so a missing Unleash fails rather than skips.

## 3. Housekeeping and the report (Stories 3 and 4)

```bash
node --test scripts/__tests__/feature-flag-housekeeping.test.mjs
```

The `decide()` fixtures cover every row of [the housekeeping contract](contracts/flag-housekeeping-cli.md#decisions-pure-function-unit-tested-with-fixtures):

- a fully on and overdue flag gets one cleanup item, and a second run files no duplicate;
- a partial and overdue flag gets a decision issue, with no extend choice once it has been extended;
- the `flag-decision/remove` label produces a removal item;
- `unknown` state means no action and exit 1;
- with no records, the report says "No feature flags exist.";
- the mismatch section lists both directions.

Live, after slice 5 merges: dispatch `feature-flag-housekeeping` with `dry-run: true` and read the planned actions in
the log, then with `report: true, dry-run: false`. The pinned **Feature flag report** issue lists the three
`mcm.agent.*` kill switches, their production states, and the event-log tail.

## 4. Operator path in production (after slice 3)

1. Open `http://<prod-host>:19050` over the tailnet and sign in with the personal Unleash account.
2. Toggle `mcm.agent.kill-switch` on: within 1 minute the assistant answers with its "unavailable" reply. Toggle it
   off: the assistant answers normally.
3. Unleash → Event log shows both changes under the personal account, with timestamps (FR-009).

## 5. Spec and plan question (FR-014, FR-015)

Run `/speckit-specify` on any test description in a scratch branch. The generated `spec.md` contains
`## Feature Flag Decision`, and the command asks the question. `/speckit-plan` does the same, with the
"Added for risk" line. `node scripts/check-speckit-overrides.mjs` passes with the two new overrides registered.

## Deferred to the first real flagged feature (SC-001, SC-014; the final 122 PR is `[Partial Feature]`)

That feature adds a record and code behind the generated constant. Its `[flag:…=on]` and `=off` tests must include
the screen-level Playwright and Maestro flows (parity table). It is deployed off, switched on for the PO, then for
everyone, and later removed through a cleanup PR written from its cleanup item.

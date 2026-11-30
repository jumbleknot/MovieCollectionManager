# Quickstart: validating feature 110

Run everything from the worktree root. node's flags go before the file paths.

## 1. The nine files are in step (US1, SC-001, SC-002)

```bash
node --test scripts/__tests__/pdlc-library-files.guard.test.mjs
```

Expected: pass. Then mutate one file, re-run, and restore it:

```bash
printf '\n' >> scripts/lib/spec-for-branch.mjs
node --test scripts/__tests__/pdlc-library-files.guard.test.mjs
git checkout -- scripts/lib/spec-for-branch.mjs
```

Expected: the run fails with `differs scripts/lib/spec-for-branch.mjs`.

## 2. Stage and record-tests (US2, SC-003, SC-004)

```bash
node --test scripts/__tests__/stage-completion.test.mjs scripts/__tests__/backlog-stage.test.mjs scripts/__tests__/backlog.test.mjs
```

Expected:
- all pass;
- both interrupted-move tests end with exactly one stage comment;
- the missing-label row writes nothing.

## 3. Lookup and markers (US3)

```bash
node --test scripts/__tests__/feature-locator.test.mjs scripts/__tests__/feature-merged.test.mjs scripts/__tests__/feature-outcomes.test.mjs scripts/__tests__/feature-dir.test.mjs scripts/__tests__/forge-pr.test.mjs
node scripts/feature-dir.mjs
```

Expected: all pass, and the hook prints `feature directory: specs/110-pdlc-library-adoption (from branch 110-pdlc-library-adoption)`.

## 4. Pick-up wording (US4, SC-006)

```bash
node --test scripts/__tests__/check-speckit-overrides.test.mjs
node scripts/check-speckit-overrides.mjs
```

Expected: pass, and `5 registered local edit(s)`.

## 5. Regression and gates

```bash
node --test scripts/__tests__/
node scripts/wiki-refresh.mjs --stale
```

Then every `node scripts/check-*.mjs` that the guardrails job runs.

Expected:
- the only failures are the two known ones on `main`: `check-pnpm-version` in this container, and `cc-usage-findings` under load;
- `--stale` prints nothing.

## 6. After merge (operator, not gating)

Run pdlc's `check_setup` against MCM from Claude Desktop with pdlc 0.2.10. Expected: `contract_files` reports all nine `in_step`. This is MCM's T081 hand-off check.

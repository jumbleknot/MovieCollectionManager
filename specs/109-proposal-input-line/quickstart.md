# Quickstart: validating feature 109

Run these from the worktree root.

## 1. The gate holds the rule (gating)

```bash
node --test --test-name-pattern "proposal pick-up|real tree" scripts/__tests__/check-speckit-overrides.test.mjs
node scripts/check-speckit-overrides.mjs
node scripts/check-speckit-overrides.mjs --selftest
```

Expected: 0 failures. The gate prints `✓ speckit-overrides gate passed`, with the registered local-edit count up by 2 (3 → 5).

Negative check: delete the paragraph from either file, or its `LOCAL_EDITS` entry, and re-run the gate. It fails with `local-edit-reverted` or `unregistered-edit` and names the file. Restore it with `git checkout`.

## 2. The readers are unchanged (regression)

```bash
node --test scripts/__tests__/proposal-marker.test.mjs scripts/__tests__/backlog*.test.mjs scripts/__tests__/feature-merged*.test.mjs
```

Expected: 0 failures, with no test edited.

## 3. The model behaviour (manual, model-decision, non-gating)

In a scratch branch, run in Claude Code:

```text
/speckit-specify Proposal #<closed-or-unused n>: Quickstart probe title

## Why
The zebra-lantern sentence must never reach the spec.
```

Expected:

- The spec's Input line is exactly `**Input**: User description: "Proposal #<n>: Quickstart probe title"`.
- `grep -c zebra-lantern specs/<new>/spec.md` prints `0`.
- The spec-stage hook reads `#<n>` and prints `⚠ stage not recorded` or "not an open proposal". There is no forge write.

Record the result in `tasks.md`, then delete the scratch branch and folder. Copilot can't be driven from the container, so its check is recorded as not run here, and the gate covers its paragraph.

## 4. Docs and wiki

```bash
node scripts/wiki-refresh.mjs --stale   # prints nothing
node scripts/check-openwiki-okf.mjs
```

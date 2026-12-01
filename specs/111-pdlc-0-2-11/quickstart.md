# Quickstart: validating feature 111

Run everything from the worktree root.

```bash
node --test scripts/__tests__/pdlc-library-files.guard.test.mjs                 # 9 of 9 in step; config key present
node --test scripts/__tests__/proposal-stage.test.mjs scripts/__tests__/backlog-stage.test.mjs scripts/__tests__/backlog.test.mjs
test ! -e scripts/lib/stage-completion.mjs && echo "wrapper gone"
node --test scripts/__tests__/*.test.mjs                                         # regression: known pnpm-pin failure only
node scripts/check-speckit-overrides.mjs && node scripts/wiki-refresh.mjs --stale
```

**After merge (the operator, with pdlc 0.2.11 installed from release `pdlc-v0.2.11`)**: run `check_setup` from Claude Desktop. Expected:
- `contract_files` lists all nine `in_step`;
- the warnings do not include `numbered_branches_unscoped`.

This is MCM's T081. The report goes to BELAY.

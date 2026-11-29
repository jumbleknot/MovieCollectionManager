---
name: "speckit-mcm-feature-dir"
description: "Before /speckit-plan, make sure Spec Kit plans this branch's spec: resolve the feature folder from the branch's feature number and write the untracked .specify/feature.json when it is missing or names another feature. Runs as the mandatory before_plan hook."
compatibility: "Requires spec-kit project structure with .specify/ directory"
metadata:
  author: "project"
  source: "project-owned (feature 108, research R4; ported from BELAY's speckit-belay-feature-dir at cdaf325, with the branch ahead of feature.json); registered in scripts/check-speckit-overrides.mjs PROJECT_OWNED and as the before_plan hook speckit.mcm.feature-dir in EXTENSION_HOOKS; see docs/runbooks/spec-kit.md"
user-invocable: true
disable-model-invocation: false
---

# Find the spec to plan

Spec Kit's plan step finds the feature folder only from `SPECIFY_FEATURE_DIRECTORY` or `.specify/feature.json`, a
local, untracked file the specify step writes. A fresh worktree of a feature branch (a spec published from Claude
Desktop, or someone else's spec) has no such file, or carries one naming another feature, so planning would stop with
"Feature directory not found" or plan the wrong spec. This skill fixes that before planning starts, and does nothing
else.

## Steps

1. Run, from the repository root:

   ```bash
   node scripts/feature-dir.mjs
   ```

2. Relay its output and its exit code exactly:
   - **0**: the feature folder is known: from `SPECIFY_FEATURE_DIRECTORY`, from the branch's feature number (`108-x`
     and `chore/108-x` both name `specs/108-*/`), in which case it (re)wrote `.specify/feature.json` when needed, or
     from an existing `.specify/feature.json` when the branch has no number. Continue with the plan.
   - **2**: it cannot tell which spec to plan (no folder for the branch's number and no usable `feature.json`, or two
     folders with one number). Stop and say so: check out the feature branch named in `node scripts/backlog.mjs ready`,
     or set `SPECIFY_FEATURE_DIRECTORY=specs/<NNN-slug>`.

Never edit `.specify/feature.json` by hand as part of this flow, and never commit it (it is untracked since feature 108).

---
type: Runbook
title: "Spec Kit: this repository's customisations, and upgrading it"
description: The one inventory of every way the repository changes or adds to GitHub Spec Kit — the tasks-template override carrying the doc-impact sweep, the required tests and the Verify RED / Verify GREEN checkpoint format it shows, the three registered local edits (the /speckit-tasks skill's and the Copilot tasks agent's "tests are required" rule, and /speckit-converge appending its tasks in that format), the project-owned /speckit-taskstoissues skill that sends tasks to the Forgejo backlog, the constitution, the git and agent-context extension hooks and MCM's three mcm hooks with their two project-owned skills (feature 108), the feature-numbering fix in the git extension's branch scripts, the spec- and plan-template overrides that add the Feature Flag Decision section and the matching flag question in /speckit-specify and /speckit-plan (feature 122), and the three CLI version pins — plus who owns which file, the order of preference for a new customisation, the guard that fails when any of them is lost or a Spec Kit-owned file is edited without being registered, its nineteen failure codes, the upgrade procedure, and the known gaps (/speckit-constitution, the frozen Copilot files).
resource: docs/runbooks/spec-kit.md
resource-sha256: 688b1a1d9ac76629b82bd9aef6cb994e87613dbace281002b5aee0200a7be380
tags: [spec-kit, sdd, templates, guardrails, upgrade, runbook]
timestamp: 2026-12-23T03:46:56.718Z
---

# Spec Kit: this repository's customisations, and upgrading it

Spec-Driven Development runs on GitHub Spec Kit. The runbook (`../../docs/runbooks/spec-kit.md`) is
the **single list of every Spec Kit customisation** and the procedure for upgrading Spec Kit without
losing one. The lifecycle itself is in [the SDD process page](../process/spec-driven-development.md);
the doc-impact sweep's purpose and the quarterly audit are in [Doc drift](doc-drift.md).

## Who owns which file

Spec Kit owns every file in `.specify/integrations/*.manifest.json`: the `/speckit-*` skills, the
Copilot agents, the PowerShell scripts and the core templates. `specify integration upgrade --force`
rewrites them all without saying that a local edit is being lost. The project owns the rest of
`.specify/`: `overrides/`, the constitution, `extensions.yml`. So a change takes one of these forms, in
order of preference: a project-owned file Spec Kit reads (an override, the constitution, a hook); a
**registered** local edit to a Spec Kit-owned file, when nothing else can carry it; never an edit to
a core template.

## The customisations

1. **Tasks-template override** (`.specify/templates/overrides/tasks-template.md`, feature 101): a fork
   of the core template that adds the **Doc-impact sweep** and **Close-out re-search** tasks, and a
   final **Open the PR** task ticked in the branch's last commit. CI evidence never goes in
   `tasks.md`: a commit recording it would be a new head that reruns every required job, so the run
   ids and merge sha go in the PR and backlog-item closing comments. It resolves first because
   `Resolve-Template` and `Resolve-TemplateContent` check `overrides/` first. Since feature 108 it also carries two
   **conditional** count tasks (`backlog.mjs record-tests`), in `proposal-only` blocks kept only when the spec's
   Input line names `Proposal #<n>`, and the PR-title rule (`[Partial Feature]`, `[Full Feature]`) with an
   `(after merge)` sample; being conditional, they are not gate markers.
2. **Required tests in the TDD checkpoint format**: the same override replaces the core template's
   "tests are optional" with the constitution's rule. Its User Story 1 sample shows test tasks with a
   **Verify RED** (and expected failure) and a paired implementation task with a **Verify GREEN**. The
   full format and rules are in `docs/templates/feature-test-tasks-template.md`. Because the
   `/speckit-tasks` skill itself said "Tests are OPTIONAL", which the agent reads alongside the
   template, that line is also replaced with "Tests are REQUIRED" as a registered local edit.
   The **Copilot tasks agent** (`.github/agents/speckit.tasks.agent.md`, item #1031) gets the same
   text and is pointed at the override, which it otherwise bypasses by reading the core template.
   **`/speckit-converge`** (`.claude/skills/speckit-converge/SKILL.md`, item #1054) appends its
   Convergence tasks as RED/GREEN pairs, with a Doc-impact sweep task for a gap that renames or
   removes an identifier, instead of upstream's one-line tasks.
3. **`/speckit-taskstoissues` → Forgejo** (`.claude/skills/speckit-taskstoissues/SKILL.md`, feature
   049): files tasks through `scripts/backlog.mjs` instead of GitHub issues. The 0.11.2 → 0.16.5
   upgrade overwrote it once. **Project-owned since 1.4.2** (item #1066): upstream moved
   `taskstoissues` out of core into the optional `github` extension, and the upgrade deleted the
   skill as a stale managed file. It was restored and kept, rather than adopting a GitHub-targeted
   extension and forking its command.
4. **The constitution**, **the extension hooks** (the `git` extension's branch creation and
   auto-commits, which run even when marked optional; the `agent-context` extension's rewrite of
   AGENTS.md's `SPECKIT` region; converge has `before_`/`after_converge` hooks like the rest, off in
   `git-config.yml` like every event, and re-added by hand because reinstalling the `git` extension
   drops them) and **three CLI version pins** that must move together. `SPECKIT_VERSION` is
   deliberately excluded from Renovate (`.forgejo/version-pin-exclusions.json`, item #1128), so the
   upgrade procedure is the only way it moves.
5. **Proposal stage hooks** (feature 108): mandatory `extension: mcm` hooks — `speckit.mcm.spec-stage` after
   specify and after plan (`.claude/skills/speckit-mcm-spec-stage/`, moves the source proposal's stage through
   `backlog.mjs stage`) and `speckit.mcm.feature-dir` before plan (`.claude/skills/speckit-mcm-feature-dir/`,
   `scripts/feature-dir.mjs`: the folder from the branch — BELAY's shared `spec-for-branch.mjs` rule, the exact folder
   name else the branch's feature number — before `.specify/feature.json`, which is
   **untracked** since feature 108 because a tracked copy named the previous feature on every branch). Both skills
   are project-owned.
6. **Feature numbering ignores item branches** (feature 108): one line in each of the git extension's branch scripts
   (bash and PowerShell), marked `MCM local edit (feature 108)`, skips a branch name containing `/` when no scope
   prefix is configured, so `chore/1129-x` no longer makes the next feature 1130. No manifest lists extension files,
   so the edit is registered in the gate's separate `EXTENSION_EDITS` list. `pdlc_numbering_patched: true` in the
   extension's `git-config.yml` declares the patch to pdlc 0.2.11+'s `check_setup` (feature 111), and a test fails if
   a reinstall drops it. Its behaviour test runs both script forms and fails, never skips,
   without pwsh, so guardrails' `naming` job installs a version- and sha256-pinned PowerShell
   (`scripts/ci-install-pwsh.sh`, the dev container's version, moved by Renovate with it).
7. **A proposal pick-up names the proposal only** (feature 109): a paragraph in the `/speckit-specify` skill and the
   Copilot specify agent, both registered local edits, says that when the description starts `Proposal #<n>: <title>`
   the spec's **Input** line gets that line alone. The body is used to write the spec but stays on the proposal,
   matching Claude Desktop's pdlc 0.2.8. The paragraph names the template's Input line rather than writing its
   placeholder, because Claude Code substitutes that placeholder when it loads the skill (feature 110).
8. **The flag question** (feature 122): forks of the spec and plan templates
   (`.specify/templates/overrides/spec-template.md`, `plan-template.md`), each with its own fork point, add a
   `## Feature Flag Decision` section, and `/speckit-specify` and `/speckit-plan` carry a registered local edit that
   asks "Does this feature need a flag, and why?" with the four allowed reasons (new user-visible feature, risky
   change, experiment, operational kill switch) and will not finish while it is unanswered. The plan may add a risk
   flag that names what it guards against. `speckit-specify` now carries two registered edits, each checked by its own
   marker. Claude Desktop's proposal-intake reads the same skill. The feature-flag gate's `flag-decision` rule fails a
   spec or plan added after feature 122 without an answer.

## The guard

`scripts/check-speckit-overrides.mjs` runs in guardrails. Its failure codes:

- **Fork:** `core-changed` (the failure prints the upstream diff since the fork base),
  `override-missing`, `header-invalid`, `sweep-missing`, `tdd-format-missing`, `flag-decision-missing` (the spec or
  plan fork lost its section; the other fork codes apply to those forks too), and
  `resolution-broken`, which means Spec Kit changed how templates resolve. Update the guard at the
  cause; never delete it.
- **Managed files:** every managed file is compared against its manifest hash, LF or CRLF. An
  unregistered difference fails `unregistered-edit`. A registered edit that matches upstream again,
  or that lost its marker string, fails `local-edit-reverted`. A registered file no manifest lists
  fails `registry-stale`.
- **Project-owned files** (former Spec Kit files, the `PROJECT_OWNED` list): one that is missing or
  lost its marker fails `project-file-lost`; one a manifest lists again, so the next `--force` would
  overwrite it, fails `project-file-managed`.
- **Extensions and hooks** (feature 108): `EXTENSIONS` and `EXTENSION_HOOKS` register each installed extension's
  version and manifest hash and every hook in `extensions.yml` (`local: true` for the five hand-added ones). A lost,
  disabled or re-flagged hook fails `hook-lost`; an unlisted one `hook-unregistered`; a missing registry, file or
  extension `extension-lost`; a changed version or manifest `extension-changed`; an unknown extension
  `extension-unregistered`; and an `EXTENSION_EDITS` file missing its marker `extension-edit-lost`.
- **Inventory:** `inventory-stale` fails if the runbook does not name the three overrides, the TDD
  template, every registered edit and every project-owned file, `extensions.yml`, each hand-added hook's command
  and each extension edit, so the list cannot fall behind the guard.

The fork point on each override's line 1 is written only by `--record`, which rewrites all three and refuses
an override that lost the sweep, the TDD sample or the Feature Flag Decision section.

**Upgrade procedure**, in one PR from a worktree: install the new CLI, run
`specify integration upgrade claude --force` (which also deletes files that dropped out of the
manifest), bump the three pins, reinstall the bundled `git` and `agent-context` extensions with
`specify extension add <name> --force` (re-add the converge and three `mcm` hooks, re-apply the numbering edit,
and restore the Copilot files it deletes), run the gate, re-apply each `local-edit-reverted` file from git (merging what upstream
added), restore any `project-file-lost` file, merge any `core-changed` diff into the override,
`--record`, then re-run the gate and its tests. The managed-file comparison replaces
the old manual hunt for local edits before `--force`.

## Gotchas

- **`/speckit-constitution` checks the core tasks template**, not the override. After an amendment,
  check the override by hand.
- **The Copilot files are frozen.** Copilot is not an installed integration (its manifest is a 0.5.0
  leftover), so `specify integration upgrade copilot` fails "not installed" and nothing refreshes
  `.github/agents/`. Installing it properly would refresh them and overwrite the Copilot edit.
- **The core template says to delete every sample task.** The override's `EXCEPTION` note keeps the
  sweep, the close-out task and the RED/GREEN fields. Keep that note when re-merging an upgrade.
- **Adding an edit to a Spec Kit-owned file is a two-part change**: a `LOCAL_EDITS` entry in the gate
  (with a marker upstream lacks) and a row in the runbook's table, in the same PR. A file Spec Kit
  stops managing moves to `PROJECT_OWNED` instead.

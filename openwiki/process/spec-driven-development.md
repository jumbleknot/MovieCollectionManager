---
type: Process
title: Proposal → spec → plan → tasks → implementation lifecycle
description: How an idea becomes shipped work in this repository — from an unstructured proposal document through GitHub Spec Kit's spec/plan/tasks artifacts to implementation — and why proposals themselves are excluded from this wiki.
tags: [process, spec-kit, sdd, governance]
timestamp: 2026-08-11T00:00:00+00:00
---

# Proposal → spec → plan → tasks → implementation lifecycle

This repository practices Spec-Driven Development (SDD) using the Specify CLI (GitHub Spec Kit).
Every way the repository customises Spec Kit (template overrides, local edits to its files, hooks,
pins), the guard that keeps them, and the upgrade procedure are listed on
[the Spec Kit page](../runbooks/spec-kit.md).
Every feature moves through the same four-stage pipeline before code is considered legitimate:

```mermaid
flowchart LR
  P["Proposal (docs/proposals/**)\npre-specification ideation"] --> S["spec.md\nWHAT + WHY, tech-agnostic"]
  S --> Pl["plan.md\nHOW: tech stack, libraries"]
  Pl --> T["tasks.md\nexecutable task breakdown"]
  T --> I["Implementation\n(numbered specs/NNN-feature/ folder)"]
  I -. "deviation found" .-> Pl
  Pl -. "deviation found" .-> S
  I -. "constitution conflict" .-> C["Human approval required"]
```

1. **Proposal** (`docs/proposals/**`) — an unstructured PRD or research document capturing an idea
   before it has a feature number or formal spec. Proposals are explicitly **pre-specification**:
   the moment a numbered `specs/NNN-feature-name/` folder exists, the proposal is superseded.
   Since feature 108 Stage 1 can instead live **in the backlog**, as a `type/proposal` issue filed through the
   proposal form or from Claude Desktop (BELAY's `pdlc` tool, which nothing here requires). It is picked up by
   starting `/speckit-specify` with `Proposal #<n>: <title>` and its body; only that first line becomes the spec's
   **Input** line, and the body stays on the proposal.
2. **`spec.md`** — WHAT and WHY only: user stories, functional requirements, domain terms. Must stay
   technology-agnostic; this is a hard separation of concerns from `plan.md`, not a style preference.
3. **`plan.md`** — HOW: the concrete tech stack, libraries, and implementation approach for that
   spec.
4. **`tasks.md`** — the executable task breakdown implementers work through.
5. **Implementation** — the actual code change. If implementation deviates from `plan.md`/`tasks.md`,
   those artifacts must be updated to stay aligned; a deviation from the **constitution**
   specifically requires human approval and a documented rationale, not just an updated plan.

**A backlog proposal's stage follows the feature** (feature 108; [the backlog runbook](../runbooks/backlog.md)).
Mandatory Spec Kit hooks move it: after `/speckit-specify` to *spec in progress*, after `/speckit-plan` to *in
engineering*, each with a comment carrying a machine-readable stage trailer; before `/speckit-plan` a hook resolves the
spec folder from the branch's feature number, so a spec approved in Claude Desktop plans from a fresh checkout. The
hooks never stop a command except when a spec names two different proposals. The proposal **closes on merge**, in CI,
only when a pull request titled `… [Full Feature]` merges, with the tests the feature created; a `[Partial Feature]`
merge only comments. A spec with no `Proposal #<n>` on its Input line is untouched by all of this.

## Gotchas

- **A proposal is not a source of truth once a spec exists — treat any surviving detail in the
  proposal as history, not a live requirement.** This is why `docs/proposals/**` is deliberately
  excluded from this wiki bundle: documenting proposal content would fill retrieval with dead ideas
  that contradict whatever the current spec actually says. If you need the *history* of how an idea
  evolved before it had a spec, read the proposal folder directly; this wiki only tracks
  post-specification concepts.
- **`docs/runbooks/` was relocated out of the proposal tree precisely so this exclusion stays clean.**
  Runbooks are live operator documents, not superseded ideation, and every runbook is in scope for
  this wiki (see the runbook concept pages).
- **Constitution deviations are the one case that isn't self-service.** A plan or implementation may
  diverge from `spec.md`/`plan.md` and simply update those files — but diverging from
  `.specify/memory/constitution.md` requires explicit human approval and a documented rationale. See
  [Constitution](./constitution.md).
- **Feature numbers are sequential and load-bearing for cross-references** — many CLAUDE.md gotchas
  and runbooks cite a specific feature number (e.g., "feature 029", "feature 041") as the origin of a
  rule. When tracing why a convention exists, the numbered `specs/NNN-.../` folder is usually the
  fastest path to the original rationale.
- **This wiki itself was built through this exact pipeline** — see
  `docs/proposals/openwiki-okf-adoption-plan.md` (the pre-spec research/proposal) →
  `specs/043-openwiki-okf/` (the spec, plan, and tasks that actually govern this bundle). See
  [Wiki maintenance](./wiki-maintenance.md) for what that feature produced.

- **When the behavior under test already exists, a compile error is not an acceptable RED.** A
  test-only feature (like feature 046, which added authenticated HTTP authorization tests against
  already-correct production code) presents a unique trap: a newly written assertion goes green on
  its first run because the production behavior is already right. The prescribed mechanism is
  **mutation RED** — apply a named source edit, observe the test fail, revert the edit — not
  compile failure, and never "trust it works" without observing a real failure. A test that has
  never run red has not been verified. See [Test authoring conventions](./test-authoring-conventions.md)
  for the general RED/GREEN checkpoint format; this gotcha is specific to test-only features.
- **A test double that returns a fresh object per render can invalidate memoised callbacks, repairing
  the bug it was meant to catch.** Measured on feature 053 (T001): the first attempt to observe a RED
  was not actually red — a test double returning a fresh `copilotkit` per render invalidated the
  memoised callbacks and re-ran the flush effect for free, repairing the bug it was meant to catch.
  Checked the installed CopilotKit source (`useCopilotKit` returns the context value straight from
  `useContext` and `copilotkit` is one class instance), made the double stable to match, and only then
  observed a genuine RED. If a test goes green on the first run against unfixed code, suspect the double
  before declaring victory: is the double stable, or does it re-create shared objects on each render?
- **A local subset pass is not evidence about a change to a shared hook.** Measured on feature 053:
  a fix to `useAssistantRun` passed 6/6 unit tests (RED→GREEN, double corrected) and 5/5 E2E with
  `--retries=0` in 23.6 s — every statement true — and then produced **28 and 26 failures on two runs
  of the identical sha** in CI, against 1 before. The fix was reverted. The local run exercised three
  spec files in isolation; the regression only appeared under the full suite's concurrency. For a change
  to code every spec loads (a shared hook, a shared utility, a shared auth flow), the full suite in CI
  is the only valid instrument.
- **Spec Kit's setup scripts are PowerShell only — the dev container bakes `pwsh` for exactly that.**
  Every Specify CLI script under `.specify/scripts/powershell/` is a `.ps1` file; there is no bash
  equivalent. On feature 047 the dev container had no PowerShell, so a `/speckit-plan` or
  `/speckit-tasks` step had to resolve the feature directory from `.specify/feature.json` by hand;
  item #221 added `pwsh` to `.devcontainer/toolchain.Dockerfile`, so the scripts now run there. An
  environment without `pwsh` is back to the hand-resolution fallback.
- **RTK filters bash output.** Ad-hoc `python -c "print(...)"` output was silently rewritten to
  `ok` mid-session. For anything whose exact output matters, **write to the scratchpad and `Read`
  the file**. (Measured on feature 048.)
- **An empty search result is not proof of absence.** A `find … -name store.py` returned nothing,
  then found the file on a second attempt with a different invocation. Confirm with a second method.
  (Measured on feature 048.)
- **Never `rg -rn` / `rg -ril`** — `-r` is `--replace` and silently eats the pattern.
- **`cd` persists between Bash calls.** A `cd` into a subdirectory broke several later relative
  paths and made real files look missing. Prefer absolute paths.
- **Spec Kit git hooks auto-commit, even when the hook prompt looks optional.** `.specify/extensions.yml`
  sets `auto_execute_hooks: true`, so `after_*` hooks commit automatically. Expect commits you did
  not explicitly make whenever a speckit command completes. Do not rely on "I haven't committed
  anything yet" as evidence that a step was skipped.
- **Task IDs are not always three digits — a `T[0-9]{3}` scan silently misses suffixed tasks.**
  Remediation and split tasks use letter suffixes (e.g., T044a–T044e, T052a, T058a, T075a on
  feature 047). When searching a `tasks.md` for a task by ID, use a pattern that allows for a
  trailing letter, or read the header comment that states the total task count.

For the current state of any feature, start with its `specs/NNN-feature-name/` folder; `HANDOFF*.md`
files (where present) capture in-flight state. A HANDOFF may be superseded by a later version in the
same folder — the earlier one covers a prior milestone (e.g., "plan approved, run /speckit-implement
next") and the later one covers the implemented state; the later version is authoritative. A feature
folder may also hold multiple named HANDOFFs. Two patterns have been observed:

- **Parallel threads** (`specs/044-openwiki-automation-migration/`): `HANDOFF.md` (implementation)
  and `HANDOFF-generator-reliability.md` (a research thread that is now resolved — see
  `HANDOFF-generator-reliability-ANSWER.md` in the same folder for the root cause and fix). Both
  carry live measured knowledge; a resolved handoff is still worth reading for the reasoning that led
  to the answer.
- **PR-scoped handoffs** (`specs/047-movie-assistant-enhancements/`): `HANDOFF.md` covers the
  feature before any code was written ("spec → plan → tasks complete, no implementation yet");
  `HANDOFF-PR-B.md` was written after PR A merged and covers the remaining PR B work, including
  what PR A changed under the implementer, newly-answered research questions, and test-scope traps
  that cost the PR A session real time. When a feature ships in multiple PRs, expect a PR-scoped
  HANDOFF to carry the most current state.

Humans wanting the pre-spec history for a given idea should read the corresponding file under
`docs/proposals/`.

# Contract: `backlog.mjs` additions, the stage hooks and the feature-dir hook

Everything here is in MCM's own tooling. None of it calls, requires or checks for the `pdlc` server (FR-029).

## Labels (`TAXONOMY`, `setup-labels`)

`TAXONOMY` gains, byte-for-byte from the master list (`scripts/__tests__/fixtures/pdlc-contract/proposal-labels.json`,
copied from BELAY `mcp-servers/pdlc/contract/proposal-labels.json` at `cdaf325`):

| Name | Colour | Description |
| --- | --- | --- |
| `type/proposal` | `#c2e0c6` | A feature idea before it has a spec |
| `status/proposal-draft` | `#fef2c0` | Proposal still being shaped; not ready to specify |
| `status/spec-in-progress` | `#fbca04` | Spec being written and clarified by its author; not ready to plan |
| `status/ready-to-plan` | `#0e8a16` | Spec approved and published on its feature branch; pick up with /speckit-plan |
| `status/in-engineering` | `#5319e7` | Planning has started; the spec is locked from Claude Desktop |
| `status/merged` | `#6f42c1` | Feature branch merged into the default branch; the issue is closed |

The master's other entries already exist in MCM and match exactly (`status/needs-spec`, `priority/p1` to `p3`),
except **`status/bot-managed`**, which deliberately keeps `#bfd4f2` "Another automation owns this — never edit" (spec
A3). A test holds every other entry equal to the master, and holds `status/bot-managed` to MCM's values, so the
exception is pinned rather than drifting.

`setup-labels` stays create-only (FR-006). The unknown-label refusal (`resolveNames`) needs no change: the new names
are in `TAXONOMY`.

## `ready`

As [stages.md](stages.md) "Ready listing". Implemented by extending `selectReadyItems` to return `excluded` (number,
reason) beside `ready` and `warnings`, and reading trailers only for `status/ready-to-plan` survivors.

## `stage`

```text
node scripts/backlog.mjs stage <n> <spec-in-progress|in-engineering> --spec <specs/NNN-slug> --branch <branch> [--json]
```

1. Refuses (exit 2) a target other than the two stages, a `--spec` not shaped `specs/NNN-slug`, a missing `--branch`,
   or a branch or folder the trailer grammar rejects.
2. Refuses (exit 2) unless `<spec>/spec.md` exists in the working tree.
3. Refuses (exit 2) unless the issue is open, is not a pull request, carries `type/proposal` and not
   `status/bot-managed`.
4. Refuses (exit 2, `stage_ambiguous`) unless the issue carries exactly one stage label; refuses (exit 2,
   `stage_transition_refused`) unless the move is in the stage table for caller `backlog.mjs`.
5. Idempotent: at that stage with a latest trailer for the same branch, prints `already <stage>` and exits 0.
6. Posts the stage comment (text, blank line, trailer), then removes the old stage label and adds the new one.

Exit codes 3, 4 and 5 keep their meaning (credential, authorisation, transport). Every refusal says
"nothing was written". A failure after the comment and before the label swap is completed by a re-run, which finds
the trailer and only swaps the label.

## `record-tests`

```text
node scripts/backlog.mjs record-tests --spec <specs/NNN-slug> --point <baseline|close-out> [--json]
```

Counts test declarations by kind ([counting-rule.md](counting-rule.md)) at the committed `HEAD`, and at close-out also
at the merge base with `origin/main`, and prints them **before any forge call**. Then, when the spec's Input line names
exactly one open proposal, posts the count on it. Not from a proposal, two proposals, or an issue that is not an open
proposal: says why, posts nothing, exits 0. A forge failure keeps exit 3, 4 or 5; the tasks template records it and
continues. Never changes a label or a stage.

## `validate-form`

Reports every form the forge has in effect on the default branch (both `backlog-item.yaml` and `proposal.yaml` once
merged), and names any local form under `.forgejo/issue_template/` that is not yet in effect, as BELAY's version does.

## The stage hook: `.claude/skills/speckit-mcm-spec-stage/SKILL.md`

Registered in `.specify/extensions.yml` as a mandatory hook under `after_specify` and `after_plan`:

```yaml
  - extension: mcm
    command: speckit.mcm.spec-stage
    enabled: true
    optional: false
    priority: 20
    prompt: Record the spec's stage on the proposal it came from?
    description: Move the source proposal to spec in progress (after specify) or in engineering (after plan) (feature 108)
    condition: null
```

The skill:

1. Finds the feature folder with `node scripts/feature-dir.mjs --print` (see below), never from `.specify/feature.json`
   alone.
2. Finds `Proposal #<n>` on the spec's **Input** line. None: says "not from a proposal: no stage to record" and stops
   (the normal case). Two different numbers: **stops the Spec Kit command** and asks which proposal (FR-013a).
3. Picks the stage: `in-engineering` when `plan.md` exists in the folder, otherwise `spec-in-progress`.
4. Runs `stage` with the current branch. Exit 0: relays it. **Any other exit: lets the command finish** and prints
   `⚠ stage not recorded: <reason>. Re-run: node scripts/backlog.mjs stage <n> <stage> --spec <spec> --branch <branch>`
   (FR-013a).

## The feature-dir hook: `scripts/feature-dir.mjs` and `.claude/skills/speckit-mcm-feature-dir/SKILL.md`

Registered as a mandatory `before_plan` hook (`extension: mcm`, `command: speckit.mcm.feature-dir`).

```text
node scripts/feature-dir.mjs [--print]
```

Resolution order (MCM differs from BELAY here, research R4):

1. `SPECIFY_FEATURE_DIRECTORY` set: use it.
2. The current branch's leading feature number `NNN` names exactly one folder `specs/NNN-*/` with a `spec.md`: that
   folder. When `.specify/feature.json` is missing or names a different folder, it is (re)written in Spec Kit's
   format.
3. Otherwise, `.specify/feature.json` naming a folder whose `spec.md` exists: use it.
4. Otherwise exit 2 with the reason, writing nothing (no folder, or two folders with that number).

`--print` prints the resolved folder and writes nothing. It never edits a tracked file (feature.json becomes untracked
in this feature, research R4) and never runs Spec Kit's scripts.

## Registration with the Spec Kit gate (`scripts/check-speckit-overrides.mjs`)

- `PROJECT_OWNED` gains both new skills (markers `backlog.mjs stage` and `scripts/feature-dir.mjs`).
- A new `EXTENSION_HOOKS` registry (ported from BELAY) lists every hook `.specify/extensions.yml` must carry,
  including the three new `mcm` hooks marked `local: true`; a lost, disabled, re-flagged or unregistered hook fails.
- A new `EXTENSION_EDITS` list registers the feature-numbering fix in both branch scripts
  ([feature-numbering.md](feature-numbering.md)); a script that loses its marker fails (an extension reinstall
  overwrites it, and no manifest lists extension files, research R5).
- `docs/runbooks/spec-kit.md`'s inventory names all of them.

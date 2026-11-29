# Data model: proposal intake

Nothing here is stored outside the forge and git. Every entity is an issue, a comment, a label, a file at a commit, or
a CI report file that lives only for one job.

## Proposal (a forge issue)

| Field | Source | Rule |
| --- | --- | --- |
| number | issue number | the only id used in `Proposal #<n>` |
| title | issue title | `Proposal: <feature name>`; enforced by the form and the server, not by MCM's tooling |
| type label | `type/proposal` | exactly one `type/*` label |
| priority | one of `priority/p1`…`p3` | exactly one, asked at intake; enforced by the form and the server, not by MCM's tooling |
| stage | exactly one stage label ([stages.md](contracts/stages.md)) | none or two → `stage_ambiguous`, refused |
| state | open, or closed at `merged` | closed only by `feature-merged.mjs` on a `[Full Feature]` merge |
| sections | the form's `###` headings, in order | contract with the server; the form is byte-identical to the master |

Not a proposal: any issue without `type/proposal`. Its handling is unchanged everywhere (FR-009).

## Stage comment

| Field | Rule |
| --- | --- |
| body | human text, blank line, trailer as the **last** line |
| trailer | `<!-- pdlc-stage: stage=… branch=… spec=… -->`, exact grammar ([stages.md](contracts/stages.md)) |
| latest | the most recent valid trailer on the issue; malformed ones are warnings |

## Partly merged comment

| Field | Rule |
| --- | --- |
| body | one paragraph naming the PR, branch, sha and the current stage, then a blank line and the marker |
| marker | `<!-- mcm-partial-merge: sha=<40-hex> -->`; one per merge commit |

## Outcomes comment

| Field | Rule |
| --- | --- |
| job | the CI job that posted it (one comment per job per merge commit) |
| rows | one per reported target (and per tier for Playwright): passed, failed, skipped, todo, or `not run (<reason>)`, or `unknown (<reason>)` |
| marker | `<!-- mcm-outcomes: sha=<40-hex> job=<job id> -->`; one per job per merge commit |

## Spec link

The `Proposal #<n>` occurrences on the spec's `**Input**:` line only (`findProposalNumbers`). Distinct numbers: 0 →
not from a proposal; 1 → that proposal; 2+ → ambiguous (hooks stop and ask; CI writes nothing).

## Feature folder

`specs/NNN-slug/` with a `spec.md`. Located from a branch by the branch's leading `NNN` (after any `<type>/` prefix);
exactly one folder must match. Written to the untracked `.specify/feature.json` by `feature-dir.mjs` when Spec Kit
needs it.

## Test count

`{ total, byKind: { nodeTest, jest, playwright, pytest, rust, maestro, rego, shell } }` at one commit
([counting-rule.md](contracts/counting-rule.md)). The created count is `count(merge) − count(first parent)`, per kind
and in total.

## Outcomes report (per job, transient)

One normalised JSON-lines file per reported target, written under the job's report directory by a converter from the
runner's own report:

```json
{ "target": "<config target id>", "file": "<repo path>", "name": "<suite > test>", "outcome": "pass|fail|skip|todo", "tier": "gate|model-decision|null" }
```

## Outcomes config (`scripts/feature-outcomes.config.json`)

```json
{
  "jobs": {
    "<workflow>/<job id>": {
      "targets": [
        { "target": "<id>", "runner": "node-test|jest|pytest|cargo|playwright|maestro|shell", "report": "<file under the job's report dir, or a ci-log-step log name>", "step": "<the CI step name that produces it>", "onMain": "reported|not-run" }
      ]
    }
  }
}
```

`onMain` defaults to `reported`. `not-run` marks a target whose step runs nothing on a push to `main` by design (today
only app-ci's `nx-affected`): its row is always `not run on main: tested in PR #<n>'s checks`, whatever reports
exist, and the script needs no special case. A guard test holds every `step` equal to a step in that job, and every test step in the in-scope jobs present in the
config, so the list cannot fall behind CI (FR-022).

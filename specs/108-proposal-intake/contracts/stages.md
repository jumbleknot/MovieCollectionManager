# Contract: stages, transitions and the stage trailer

**Normative, and shared with BELAY.** It is copied from BELAY `specs/016-pdlc-spec-intake/contracts/stages.md` at
`cdaf325`. The source of truth is the fixture set copied with it, `scripts/__tests__/fixtures/stage-trailer/`
(`transitions.json`, `render.json`, `read.json`, byte-identical to BELAY's). The `pdlc` server enforces the same
table, so a change starts in BELAY and is copied here (BELAY runbook "Keeping in step").

MCM's readers and writers: `scripts/lib/stage-trailer.mjs` (grammar and table), `scripts/backlog.mjs` (`stage`,
`ready`) and `scripts/feature-merged.mjs` (close on merge).

## Stages

| Stage id | Label | Issue state |
| --- | --- | --- |
| `draft` | `status/proposal-draft` | open |
| `ready` | `status/needs-spec` | open |
| `spec-in-progress` | `status/spec-in-progress` | open |
| `ready-to-plan` | `status/ready-to-plan` | open |
| `in-engineering` | `status/in-engineering` | open |
| `merged` | `status/merged` | closed |

An open proposal carries exactly one stage label. A change removes the old stage label and adds the new one, and
touches no other label.

`status/needs-spec` is also used by items that are not proposals (MCM's existing meaning: "too large to implement
without spec→plan→tasks"). Only an issue that also carries `type/proposal` is treated as a proposal at `ready`.

## Transitions (the only ones allowed)

| From | To | Made by (MCM) | Made by (Claude Desktop) |
| --- | --- | --- | --- |
| `ready` | `spec-in-progress` | `backlog.mjs stage … spec-in-progress` (the `after_specify` hook) | `start_spec` |
| `spec-in-progress` | `ready-to-plan` | — | `approve_spec` |
| `ready-to-plan` | `spec-in-progress` | — | `reopen_spec` |
| `spec-in-progress`, `ready-to-plan` | `ready`, `draft` | — | `withdraw_spec` |
| `spec-in-progress`, `ready-to-plan` | `in-engineering` | `backlog.mjs stage … in-engineering` (the `after_plan` hook) | — |
| any open stage | `merged` | `feature-merged.mjs`, on a `[Full Feature]` merge only (feature-merged.md) | — |
| `draft` ↔ `ready` | | a person editing labels on the web; `update_proposal` | `update_proposal` |

Any other move is refused `stage_transition_refused`, and nothing is written. `stage` re-applied to an issue already
at that stage with the same branch is a no-op that says `already <stage>`.

## The stage trailer

Every stage change except `draft` ↔ `ready` posts one comment: human text, a blank line, then exactly one trailer as
its last line.

```text
<!-- pdlc-stage: stage=<stage id|withdrawn> branch=<branch> spec=<specs/NNN-slug/> -->
```

- `stage`: the new stage id, or `withdrawn`.
- `branch`: the feature branch; characters `[A-Za-z0-9._/-]` only.
- `spec`: one folder under `specs/`, with a trailing `/`.

Readers take the **most recent** valid trailer. A last line that starts `<!-- pdlc-stage:` but does not match the
grammar exactly is ignored and reported as a warning, never half-read.

Human text written by MCM:

| Transition | Text |
| --- | --- |
| → `spec-in-progress` | ``Spec started on branch `<branch>` in `<spec>` (Claude Code).`` |
| → `in-engineering` | ``Planning started on branch `<branch>`. The spec is locked from Claude Desktop.`` |
| → `merged` | see [feature-merged.md](feature-merged.md) |

A **partly merged** comment (feature-merged.md) is not a stage change and carries no stage trailer.

## Ready listing (`backlog.mjs ready`)

- Lists, in today's priority order, every open item that is not hidden. That includes ready proposals
  (`type/proposal` + `status/needs-spec`), and `status/ready-to-plan` proposals with `branch:` and `spec:` from their
  latest trailer (or `branch: (unknown: no stage record on the issue)` and a warning).
- For each ready proposal (stage `ready`), prints the pick-up line:
  ``/speckit-specify Proposal #<n>: <title>`` followed by "and the proposal's body".
- Hides `status/proposal-draft`, `status/spec-in-progress` and `status/in-engineering` (as well as
  `status/bot-managed` and blocked items, as today), and prints one count line per reason, for example
  `(2 draft proposal(s), 1 spec(s) in progress, 1 item(s) in engineering not listed)`. `--json` carries `excluded`
  and `excludedCount`.
- For a backlog with no proposals, the rows and their order are exactly today's.

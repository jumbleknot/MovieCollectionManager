# Source of these fixtures

Copied unchanged from the BELAY repository (`jumbleknot/belay` on this forge) at commit `cdaf325`:

| File here | BELAY path |
| --- | --- |
| `proposal.yaml` | `mcp-servers/pdlc/contract/proposal.yaml` |
| `proposal-labels.json` | `mcp-servers/pdlc/contract/proposal-labels.json` |

The sibling folder `../stage-trailer/` (`transitions.json`, `render.json`, `read.json`) is copied unchanged from
BELAY `scripts/__tests__/fixtures/stage-trailer/` at the same commit.

These are the master contract that BELAY's `pdlc` server enforces: the proposal form, the labels, the stage trailer
grammar and the transition table. MCM's `.forgejo/issue_template/proposal.yaml` must stay byte-identical to
`proposal.yaml` here (`proposal-form.guard.test.mjs`), and `scripts/backlog.mjs`'s `TAXONOMY` must match
`proposal-labels.json` except for `status/bot-managed`, which keeps MCM's own values (feature 108, spec A3).

## Keeping in step

From BELAY's runbook (`docs/runbooks/pdlc.md`, "Keeping in step"): when BELAY's master form or labels change, the
server's `check_setup` reports this repository's copy as `out_of_step`. Refresh it by hand in a pull request here:
copy the changed files into this folder unchanged, then copy the form to `.forgejo/issue_template/proposal.yaml` and
update `TAXONOMY`. A change to the trailer or the transition table changes BELAY's fixtures first; copy them across in
the same way. Never edit these files here first.

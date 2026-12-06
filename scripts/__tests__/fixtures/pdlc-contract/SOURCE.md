# Source of the shared pdlc files

MCM shares these files with BELAY (`jumbleknot/belay` on this forge). They are copied unchanged from BELAY at commit
`48a1c4b` (pdlc 0.2.12). Only `proposal.yaml` changed since `c39bcba` (pdlc 0.2.11, BELAY feature 023; MCM feature
111): its close rule now reads "Closed when its `[Full Feature]` pull request merges". Of the nine shared files, only
`proposal-stage.mjs` and `proposal-test-count.mjs` changed since `2c6082e2` (pdlc 0.2.10, MCM feature 110).

**In this folder:**

| File here | BELAY path |
| --- | --- |
| `proposal.yaml` | `mcp-servers/pdlc/contract/proposal.yaml` |
| `proposal-labels.json` | `mcp-servers/pdlc/contract/proposal-labels.json` |
| `library-files.json` | `mcp-servers/pdlc/contract/library-files.json` |

`proposal.yaml` and `proposal-labels.json` were first copied at `cdaf325` (MCM feature 108). `proposal-labels.json`
is unchanged at `48a1c4b`.

**The nine files on `library-files.json`.** They are at the same paths in both repositories:

- `scripts/lib/stage-trailer.mjs`, `scripts/lib/proposal-marker.mjs`, `scripts/lib/collect-test-results.mjs`;
- `scripts/lib/spec-for-branch.mjs`, `scripts/lib/proposal-stage.mjs`, `scripts/lib/proposal-test-count.mjs`;
- the three stage-trailer fixtures, `scripts/__tests__/fixtures/stage-trailer/{transitions,render,read}.json`.

These are the master contract that BELAY's `pdlc` server enforces: the proposal form, the labels, the stage trailer
grammar, the transition table, and the shared libraries. What depends on them in MCM:
- **The form:** `.forgejo/issue_template/proposal.yaml` must stay byte-identical to `proposal.yaml` here
  (`proposal-form.guard.test.mjs`).
- **The labels:** `scripts/backlog.mjs`'s `TAXONOMY` must match `proposal-labels.json`, except for
  `status/bot-managed`, which keeps MCM's own values (feature 108, spec A3).
- **The nine files:** they must match `library-files.json`'s hashes, compared after CRLF→LF as pdlc's `check_setup`
  does (`pdlc-library-files.guard.test.mjs`).

## Keeping in step

**Never edit a shared file here, not even to add a comment.** One changed byte puts it out of step with BELAY. Its
provenance lives only in this file. MCM's own behaviour lives in MCM's files, for example the forge port, the output
and the counting in `scripts/backlog.mjs` around `proposal-stage.mjs` and `proposal-test-count.mjs`.

When BELAY changes any of these files, `check_setup` reports this repository's copy as `out_of_step`, and
`pdlc-library-files.guard.test.mjs` names the file. To update, in one pull request here:
1. Copy BELAY's changed files and its `library-files.json` across unchanged.
2. Update the commit above.
3. For the form, also copy it to `.forgejo/issue_template/proposal.yaml`. For the labels, update `TAXONOMY`.

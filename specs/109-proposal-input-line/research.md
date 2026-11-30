# Research: a proposal's spec names the proposal, not a copy of it (feature 109)

Sources: BELAY's proposal to MCM after its feature 019 (BELAY PR #115, pdlc 0.2.8), relayed by the user on
2026-11-30, and this repository at `34b2c3b9`.

## R1 — Where the rule lives: the two specify entry points

**Finding**: `.claude/skills/speckit-specify/SKILL.md` is listed in `.specify/integrations/claude.manifest.json`, and
`.github/agents/speckit.specify.agent.md` in `copilot.manifest.json`. Both are Spec Kit-owned. Both have an
`## Outline` that opens with the same sentence ("The text the user typed after … **is** the feature description").
`.github/prompts/speckit.specify.prompt.md` is three lines that only select the agent (`agent: speckit.specify`).

**Decision**: add the paragraph directly after that opening sentence, before "Given that feature description, do this",
in both files. The prompt file is left alone.

**Alternatives**: a project-owned wrapper skill. Rejected: the pick-up line names `/speckit-specify`, so a wrapper would
need a different command and change the input (FR-009). A spec-template override. Rejected: the template only holds
`$ARGUMENTS`, and the rule is about what fills it.

## R2 — Wording: follow BELAY's paragraph

**Decision**: use BELAY's paragraph, adapted only where MCM differs: no BELAY paths, and the Copilot agent's command
spelled `/speckit.specify`. The exact text is in [contracts/input-line.md](contracts/input-line.md). The bold heading
**Proposal pick-up: the Input line names the proposal only** is the gate marker.

**Rationale**: SC-002 asks for the same Input line whichever route started the spec. The same words in both
repositories make that easiest to check.

## R3 — Protection: two `LOCAL_EDITS` entries and inventory row 2d

**Finding**: `localEditFailures` (`scripts/check-speckit-overrides.mjs`) compares each manifest-listed file with its
upstream hash:

- an edited file not in `LOCAL_EDITS` fails `unregistered-edit`;
- a registered file that matches upstream again, or has lost its marker, fails `local-edit-reverted`;
- a registered file no manifest lists fails `registry-stale`.

The inventory check fails `inventory-stale` when `docs/runbooks/spec-kit.md` does not name a registered file. Rows
2a–2c set the pattern; 2b is the Copilot tasks agent, which notes that Copilot is not an installed integration and that
its manifest is left over from 0.5.0.

**Decision**: one entry per file, both with the bold heading as marker, and one inventory row **2d** naming both files,
the failure codes, and that Copilot is not installed (as 2b says).

**Tests (TDD)**:

- New test: "LOCAL_EDITS registers the proposal pick-up rule in both specify entry points, by its heading". It is RED
  until the entries exist.
- The existing real-tree test is RED as `unregistered-edit` once a paragraph lands before its entry, and GREEN once
  both entries exist.
- Removing a paragraph or an entry is already covered by the generic `local-edit-reverted` and `unregistered-edit`
  fixture tests. The new test pins that these two files are in the registry (SC-003).

## R4 — The readers of the Input line need no change

**Finding**: `scripts/lib/proposal-marker.mjs` (lines 9–10) takes the `**Input**:` line and returns every distinct
`Proposal #(\d+)` on it. It is used by:

- the spec-stage hook (`backlog.mjs stage`, via `.claude/skills/speckit-mcm-spec-stage/SKILL.md` step 2);
- `record-tests`;
- `scripts/feature-merged.mjs`.

An Input line of exactly `Proposal #<n>: <title>` yields `[n]`, the same as today's first-line-plus-body.

**Decision**: no change. `proposal-marker.test.mjs` runs unchanged as the regression check (SC-005). One side effect
improves things: a number mentioned only in the body can no longer produce a two-proposal stop.

## R5 — Documents and wiki pages (doc-impact sweep inputs)

**Finding**: the pick-up step is described in four places:

- `docs/runbooks/backlog.md` lines 128–137 ("What `ready` shows", "Two pick-ups");
- `.claude/skills/forgejo-issues/SKILL.md` lines 76–81;
- `docs/runbooks/spec-kit.md`, through the inventory;
- the spec-stage skill, whose intro says the pick-up passes the line "followed by its body". That stays true, because
  the input is unchanged.

`openwiki/runbooks/backlog.md` and `openwiki/runbooks/spec-kit.md` cite the two runbooks as `resource`, so V17 fails
unless both are refreshed in the same PR.

**Decision**: the sweep terms are `proposal's body`, `Input line`, `Input**` and `pick-up`. Expected edits: the two
runbooks, the forgejo-issues skill, the two wiki pages. The spec-stage skill and the `backlog ready` line are
checked and left as they are (FR-009).

## R6 — Verifying the model behaviour

**Decision**: one manual pick-up per entry point that can be run here. A scratch description is used:
`Proposal #<n>: <title>`, a blank line, and a body containing a distinctive sentence. Then:

- check that the Input line matches the contract exactly, and that `grep` of the sentence in the spec finds nothing;
- record the result in `tasks.md`;
- discard the scratch spec and branch.

No forge write: the hook's `stage` call refuses or warns harmlessly for a number that is not an open proposal. Use a
closed or non-existent number, and confirm the hook prints its `⚠ stage not recorded` line or "not an open proposal".
Copilot cannot be driven from this container, so its check is recorded as "not run here" with the reason. The gate
still guarantees its paragraph is present.

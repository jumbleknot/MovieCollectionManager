# Feature Specification: A proposal's spec names the proposal, not a copy of it

**Feature Branch**: `109-proposal-input-line`

**Created**: 2026-11-30

**Status**: Draft

**Input**: User description: "When a backlog proposal is picked up in VS Code (Claude Code or Copilot), the spec's Input line holds only `Proposal #<n>: <title>`; the proposal's body is used to write the spec but is never copied into the spec file, as Claude Desktop (pdlc 0.2.8) already does. Source: BELAY's suggestion after its feature 019 (BELAY PR #115), with MCM's additions: the Copilot entry point, protection from Spec Kit upgrades, the pick-up wording, and the wiki refresh."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A spec picked up from a proposal names it without copying it (Priority: P1)

An operator runs the pick-up line that `backlog ready` prints for a ready proposal: `/speckit-specify Proposal #<n>: <title>`, a blank line, then the proposal's body. The assistant writes the spec from the whole description. The spec's **Input** line reads exactly `Proposal #<n>: <title>`, and no part of the body appears anywhere in the spec file. The body stays on the proposal, the one place it is kept up to date.

**Why this priority**: This is the whole point. Today the spec opens with a second copy of the proposal: its headings ("Why", "What to change", "Done when") read like spec sections, the copy goes stale as soon as the spec is revised, and the same proposal yields differently shaped specs depending on whether it was picked up in Claude Desktop or in VS Code.

**Independent Test**: Pick up one proposal in Claude Code with its body and inspect the spec file: the Input line is the first line only, and a distinctive sentence from the body does not appear in the file. This is a check of model behaviour and is recorded as a manual, non-gating check.

**Acceptance Scenarios**:

1. **Given** a description whose first line is `Proposal #<n>: <title>` followed by a blank line and a body, **When** the specify command runs in Claude Code, **Then** the spec's Input line is exactly `**Input**: User description: "Proposal #<n>: <title>"`, and none of the body's text appears in the spec file.
2. **Given** the same description, **When** the specify command runs through Copilot's specify agent, **Then** the same holds.
3. **Given** a description that does not start with `Proposal #<n>:`, **When** the specify command runs, **Then** the Input line holds the description as written, exactly as today.
4. **Given** a spec written as in scenario 1, **When** the spec-stage hook runs after specify, **Then** the proposal moves to *spec in progress*, as it does today.

---

### User Story 2 - A Spec Kit upgrade cannot silently drop the rule (Priority: P2)

A maintainer runs a Spec Kit upgrade that rewrites the specify skill or the Copilot specify agent from upstream. The existing Spec Kit overrides gate fails and names the file whose rule was lost. The rule is not dropped unnoticed.

**Why this priority**: Both files belong to Spec Kit, and its forced upgrade overwrites them. Without protection, story 1 would quietly revert at the next upgrade, which is exactly how MCM's other local Spec Kit edits were at risk before they were registered.

**Independent Test**: Remove the rule from either file, or remove its registration, and run the gate: it fails and names the file. Restore it, and the gate passes. This is an automated, gating test.

**Acceptance Scenarios**:

1. **Given** both files carry the rule and both are registered, **When** the gate runs, **Then** it passes.
2. **Given** the rule is removed from either file, **When** the gate runs, **Then** it fails and names that file.
3. **Given** a registration is missing from the gate's list or from the Spec Kit runbook's inventory, **When** the gate runs, **Then** it fails.

---

### User Story 3 - The pick-up instructions describe what now happens (Priority: P3)

An operator or assistant reading MCM's pick-up instructions (the backlog runbook and the backlog skill) learns that the body is still passed to the specify command, the Input line keeps only the first line, and the body stays on the proposal. The knowledge-wiki summaries of those runbooks say the same.

**Why this priority**: Instructions that still say the body lands in the spec would contradict the behaviour and invite someone to "fix" it back.

**Independent Test**: Read the pick-up step in the backlog runbook and the backlog skill; both describe the new Input line. The wiki freshness check passes.

**Acceptance Scenarios**:

1. **Given** the backlog runbook's pick-up step, **When** it is read, **Then** it says the body is passed to the specify command but only the first line becomes the spec's Input line.
2. **Given** the runbooks changed, **When** the wiki freshness check runs, **Then** it passes because the derived pages were refreshed in the same change.

---

### Edge Cases

- **Two proposal numbers on the first line** (for example, the title itself mentions another proposal): the first line is still kept whole; the spec-stage hook's existing rule (two different numbers stops the command and asks) is unchanged.
- **A proposal number mentioned only in the body**: the body is no longer on the Input line, so it can no longer be mistaken for the spec's source. This is an improvement, not a change in rule.
- **The first line names a proposal but no body follows**: the Input line is the first line, and there is no body to leave out.
- **The first line has leading whitespace, or `Proposal #` is not at the start of the line**: the rule applies only when the first line starts with `Proposal #<n>:`; anything else fills the Input line as written.
- **Existing specs** whose Input line already carries a body are left as they are.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: When the specify description's first line is `Proposal #<n>: <title>`, the spec's Input line MUST contain that first line alone.
- **FR-002**: In that case, the rest of the description MUST still be used as the feature description for writing the spec, but none of its text MUST be copied into the spec file.
- **FR-003**: Any description that does not start with `Proposal #<n>:` MUST fill the Input line as written, as today.
- **FR-004**: FR-001 to FR-003 MUST hold for both entry points: Claude Code's specify skill and Copilot's specify agent.
- **FR-005**: The rule in each entry point MUST carry one fixed, recognisable heading, so its presence can be checked.
- **FR-006**: Each edited entry point MUST be registered as a local edit of a Spec Kit file, in the overrides gate and in the Spec Kit runbook's inventory, so that the gate fails when the rule or its registration is removed.
- **FR-007**: The backlog runbook's pick-up step and the backlog skill's pick-up step MUST say that the body is passed to the specify command, the Input line keeps only the first line, and the body stays on the proposal.
- **FR-008**: Knowledge-wiki pages derived from the changed runbooks MUST be refreshed in the same change.
- **FR-009**: The input to the specify command MUST NOT change: number and title on the first line, a blank line, then the body. The `backlog ready` pick-up line MUST NOT change.
- **FR-010**: The spec-stage hook, the test-recording step and the close-on-merge step MUST continue to read only `Proposal #<n>` from the Input line, with no change in their behaviour.
- **FR-011**: The automated check for this feature MUST be the gate test of FR-006. The model behaviour of FR-001 to FR-003 MUST be verified by one recorded manual pick-up and MUST NOT be a test that gates a merge.

### Key Entities

- **Input line**: the spec's `**Input**: User description: "…"` line. It records where the spec came from. For a proposal, that is the proposal's number and title.
- **Proposal body**: the proposal's text below its title. It is kept on the proposal and used to write the spec, never copied into it.
- **Registered local edit**: a project change to a file Spec Kit owns, listed with a marker in the overrides gate and in the runbook inventory, so that an upgrade cannot silently undo it.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In the recorded manual pick-up, the spec's Input line equals `Proposal #<n>: <title>` character for character, and zero sentences of the proposal body appear in the spec file.
- **SC-002**: Specs picked up from the same proposal have the same Input line whichever route started them: Claude Desktop, Claude Code or Copilot.
- **SC-003**: Removing the rule from either entry point, or removing either registration, makes the overrides gate fail in 100% of cases, and the gate passes again when it is restored.
- **SC-004**: The spec-stage hook moves a proposal to *spec in progress* for a spec written this way, as it did before.
- **SC-005**: No change to the specify input, the `backlog ready` line or the three readers of the Input line: their existing tests pass unchanged.

## Assumptions

- Claude Desktop with pdlc 0.2.8 already writes the Input line this way (BELAY feature 019); that route is out of scope, apart from installing 0.2.8.
- The rule's wording follows BELAY's paragraph closely, so that the two repositories describe the same behaviour the same way.
- Copilot's specify prompt file only points to the specify agent, so only the agent needs the rule.
- Rewriting the Input line of existing specs is out of scope.
- Whether the assistant follows the rule is model behaviour. One manual pick-up verifies it, and that check does not gate merges (testing-tiers invariant).
- Copilot cannot be driven from the dev container. For Copilot's specify agent, SC-002 is verified by the rule's presence, guarded by the gate, not by an observed run. This gap is stated in the PR.
- SC-004 is verified at the reader level: the Input-line reader returns the one proposal number for a one-line Input line, and the hook that moves the stage is unchanged. No stage move is made on a real proposal.
- This feature is not from a backlog proposal, so the spec-stage hook records nothing for it.

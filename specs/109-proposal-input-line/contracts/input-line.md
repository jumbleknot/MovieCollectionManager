# Contract: the Input line of a spec picked up from a proposal

## The rule

| Description given to the specify command | Spec's Input line |
| --- | --- |
| `Proposal #12: Add dark mode` + blank line + body | `**Input**: User description: "Proposal #12: Add dark mode"` |
| `Proposal #12: Add dark mode` (no body) | `**Input**: User description: "Proposal #12: Add dark mode"` |
| `Add dark mode to settings` | `**Input**: User description: "Add dark mode to settings"` (unchanged) |
| `  Proposal #12: …` (leading space), or `See Proposal #12` | filled as written (the rule needs the line to start with `Proposal #<n>:`) |

In the first case, no sentence of the body appears anywhere in `spec.md`. The body is still the feature description used to write every other section.

## The paragraph (both entry points)

Insert it after the Outline's first paragraph ("The text the user typed after … Do not ask the user to repeat it …") and before "Given that feature description, do this:". It is the same in both files, apart from the command name (`/speckit-specify` in the Claude skill, `/speckit.specify` in the Copilot agent, which appears only in the opening sentence and is left alone).

```markdown
**Proposal pick-up: the Input line names the proposal only.** When the description's first line is `Proposal #<n>: <title>` (a backlog proposal picked up with its body after it), fill the spec template's `$ARGUMENTS` on the **Input** line with that first line alone, and use the rest of the description as the feature description everywhere else. The proposal's body stays on the proposal and never goes into the spec file. Any other description fills the Input line as written. (MCM local edit, feature 109; matches Claude Desktop's pdlc 0.2.8.)
```

Gate marker: `**Proposal pick-up: the Input line names the proposal only` (the bold heading without its closing `.**`, so either punctuation passes).

## The registration

- `scripts/check-speckit-overrides.mjs` `LOCAL_EDITS`: one entry per file above, `marker` as given, `why` as in [data-model.md](../data-model.md).
- `docs/runbooks/spec-kit.md`: inventory row **2d** naming both files and the failure codes `local-edit-reverted`, `unregistered-edit` and `registry-stale`. It notes, as row 2b does, that Copilot is not an installed integration.

## Unchanged

- The `backlog ready` pick-up line: `/speckit-specify Proposal #<n>: <title>  (and the proposal's body)`.
- `scripts/lib/proposal-marker.mjs` and its three users (stage hook, `record-tests`, `feature-merged.mjs`).

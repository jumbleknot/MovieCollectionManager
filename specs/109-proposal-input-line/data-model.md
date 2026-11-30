# Data model: feature 109

There's no stored data. This feature has three conceptual records, all text in the repository.

## Specify description (input; unchanged)

| Part | Form | Rule |
| --- | --- | --- |
| First line | `Proposal #<n>: <title>` when picked up from a proposal; otherwise free text | `<n>` is a positive integer; the line starts with `Proposal #` |
| Separator | one blank line | Present only when a body follows |
| Body | the proposal's text below its title | Used to write the spec, never copied into it |

## Spec Input line (output)

| Description starts with `Proposal #<n>:` | Input line |
| --- | --- |
| yes | `**Input**: User description: "Proposal #<n>: <title>"` — the first line, character for character |
| no | `**Input**: User description: "<the description as written>"` (today's behaviour) |

The readers (`proposal-marker.mjs`) take every distinct `Proposal #(\d+)` on this line. That is one number for a proposal pick-up, unchanged.

## Registered local edit (gate registry entry)

| Field | Value for this feature |
| --- | --- |
| `file` | `.claude/skills/speckit-specify/SKILL.md`; `.github/agents/speckit.specify.agent.md` |
| `marker` | `**Proposal pick-up: the Input line names the proposal only` (the heading without its closing `.**`, as in [contracts/input-line.md](contracts/input-line.md)) |
| `why` | one sentence: the Input line keeps only `Proposal #<n>: <title>`, so the body is not copied into the spec (as Claude Desktop pdlc 0.2.8 does) |

The gate checks each entry against the manifests. The failures are `local-edit-reverted`, `unregistered-edit`, `registry-stale` and `inventory-stale`.

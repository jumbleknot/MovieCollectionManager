# Contract: the "Feature Flag Decision" section in specs and plans

Both the spec override and the plan override carry this section. The gate's `flag-decision` rule requires it in every
`spec.md` and `plan.md` added under `specs/NNN-*/` with NNN > 122.

## In `spec.md` (Product Owner and Analyst: release and experiment reasons)

```markdown
## Feature Flag Decision

**Does this feature need a flag, and why?** No — <one-line reason, e.g. "bug fix" / "refactor" / "minor tweak">.
```

or

```markdown
## Feature Flag Decision

**Does this feature need a flag, and why?** Yes — <kind: release | experiment>: <why, in product terms>.
```

## In `plan.md` (Architect: may add a risk flag)

```markdown
## Feature Flag Decision

**Does this feature need a flag?** <Yes|No> — <reason>.
**Added for risk (not asked for in the spec):** <None | `mcm.<area>.<slug>` (release, risky-change) — guards against: <the specific failure>>.
```

## What the gate accepts

- The heading exists exactly once.
- The first bold question is followed by `Yes` or `No`, an em dash or hyphen, and at least 3 words.
- In a plan, the `Added for risk` line exists, with `None` or a flag name and `guards against:`.

## Wording for the commands

`/speckit-specify` and `/speckit-plan`, and therefore Claude Desktop's `proposal-intake`, ask "Does this feature need
a flag, and why?" and remind the author that a flag is allowed only for:

- a new user-visible feature;
- a risky change to existing behaviour;
- an experiment;
- an operational kill switch.

A bug fix, refactor, dependency update or minor tweak is always "No".

# Contract: feature numbering ignores item branches (FR-040)

## The defect (measured 2026-11-29)

Spec Kit's git extension numbers a new feature after the highest of `specs/NNN-*` and every branch name. Both forms
of the branch script (`.specify/extensions/git/scripts/bash/create-new-feature-branch.sh`, `_extract_highest_number`;
`.specify/extensions/git/scripts/powershell/create-new-feature-branch.ps1`, `Get-HighestNumberFromNames`) reduce
each branch name to its **last path segment** (`name="${name##*/}"`, `($name -split '/')[-1]`) before matching
`^\d{3,}-`. That supports templated names such as `jdoe/app/042-x`, but MCM names item branches
`<type>/<item>-<slug>`, so `chore/1129-security-cadence` was read as feature 1129 and this feature was proposed as
`1130-proposal-intake` instead of `108`. The `pdlc` server's `start_spec` runs this script (as a dry run) to name a
spec started from Claude Desktop, so the wrong number would also name the spec folder it creates.

## The rule after the fix

| `branch_template` / `branch_prefix` in `git-config.yml` | Branch names that count |
| --- | --- |
| unset (MCM today: `{number}-{slug}`) | only names with **no** `/` after the remote prefix is stripped: `108-x` counts, `chore/1129-x` and `feat/042-x` do not |
| set (scope prefix non-empty) | unchanged upstream behaviour: names under the scope prefix, by last segment |

`specs/NNN-*` folders count as today. Timestamp-shaped names stay excluded as today.

## The edit

One guarded line in each function, immediately before the last-segment reduction:

- bash: `[ -z "$scope_prefix" ] && [[ "$name" == */* ]] && continue  # MCM local edit (feature 108): …`
- PowerShell: `if (-not $ScopePrefix -and $name.Contains('/')) { continue }  # MCM local edit (feature 108): …`

The marker string is `MCM local edit (feature 108)`. Both files are registered in `check-speckit-overrides.mjs`
`EXTENSION_EDITS` and in the `docs/runbooks/spec-kit.md` inventory; an extension reinstall that drops the marker fails
the gate.

## Tests

`scripts/__tests__/feature-numbering.test.mjs` builds a scratch git repository with `specs/107-a/`, branches
`107-a`, `chore/1129-x` and `feat/042-y`, and runs each script in `--json`/`-Json` **dry-run** mode:

- RED before the edit: both propose `1130`.
- GREEN after: both propose `108`.
- With `branch_prefix: team` set, a `team/1129-x` branch still counts (upstream behaviour kept).

The PowerShell case runs where `pwsh` is on PATH and otherwise fails, never skips, so a missing shell cannot read as a
pass. The dev container bakes pwsh; CI's `ubuntu-latest` image (`node:22-bookworm`) has none (measured on PR #1167,
run 8772), so guardrails' `naming` job installs a version- and sha256-pinned PowerShell first
(`scripts/ci-install-pwsh.sh`, the dev container's version; user decision 2026-11-29).

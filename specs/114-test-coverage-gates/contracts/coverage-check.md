# Contract: the coverage check (`app-ci / coverage`, `scripts/coverage-gate.mjs`)

## CLI

```text
node scripts/coverage-gate.mjs --results <dir> --base <ref> [--head <ref>] [--policy scripts/coverage-policy.json]
                               [--out <dir>] [--publish] [--comment] [--report-only] [--floors=enforce|report]
                               [--diff-file <file>] [--base-policy-file <file>]   # last two: test seams only
node scripts/coverage-gate.mjs --from-merge --sha <merge sha> --out <dir>    # push to main: fetch the merged PR head's verdict
node scripts/coverage-diff.mjs <a/lcov.info> <b/lcov.info>                     # determinism probe (R12): exit 1 if DA sets differ
```

- `--results`: the downloaded artifacts, `coverage/<project>/<tier>/{lcov.info,manifest.json}`.
- `--base`: the merge-base is computed from it; the policy is also read at the merge-base (R8).
- `--report-only`: print figures, always exit 0 (Phase 2 bring-up). `--floors=report`: judge changed lines but only report
  floors (until the bootstrap floors are recorded, research R11). Both are removed from CI by the end of the feature.
- `--diff-file` / `--base-policy-file`: replace `git diff` / `git show <merge-base>:…` with a file, for fixtures only.
- Exit **0** = pass, **1** = any gate or integrity failure, **2** = usage error (unknown flag, missing argument) — an
  unrecognised argument is an error, never ignored (AGENTS.md instrument rule).
- `--publish` writes `coverage-verdict.json` to generic package `mcm-coverage/<head sha>`; `--comment` upserts the PR comment.
  Both are reporting: their own failure is one warning line and never changes the exit code (feature-042 rule).

## Failure messages (SC-008: actionable alone)

```text
FAIL mcm-app changed lines (non-shell): 3 of 5 covered (60%) — bar 80%. Uncovered:
  frontend/mcm-app/src/bff-server/rate-limiter.ts:41
  frontend/mcm-app/src/bff-server/rate-limiter.ts:42
  Add a unit or integration test that runs these lines.
FAIL movie-mcp floor: gated 46.8% < floor 48% (unit 41.2%, integration 30.5%). Restore coverage, or lower the floor with a decisions[] entry in scripts/coverage-policy.json.
FAIL mc-service: no coverage result from tier integration (no coverage/mc-service/integration/manifest.json in any downloaded artifact). The check never passes on a missing result.
FAIL spreadsheet-mcp: no recorded floor in scripts/coverage-policy.json.
FAIL mcm-app: tests failed in tier unit (manifest outcome=failed); no coverage verdict for a failing tier.
FAIL web-api-mcp: changed file src/tools.py is not in any coverage result — the measurement pipeline is broken, not "nothing executable".
FAIL policy: floor of movie-assistant lowered 90 → 88 with no decisions[] entry.
NOTE design-system: gated 92.4% ≥ floor 89% + 2 — raise due at close-out (to 92).
```

## PR comment (FR-032, FR-041)

One comment per PR ending `<!-- mcm-coverage -->`, edited in place. Sections in order: verdict line; a table per judged project
(gated figure, shell/non-shell for mcm-app, per-tier contribution, floor, changed-lines share, verdict, raise due); the 75%
aspiration as a reference column; then **Informational (no gate, no target)** rows with informational and combined figures or
`not measured: <reason>`; then uncovered lines (capped at 50 per project with a count of the rest; the job log has all).
Redacted with `ci-digest-redact.mjs` like every forge-published text.

## Proposal outcomes on merge (FR-033, FR-041)

`scripts/feature-outcomes.config.json` gains job `app-ci/coverage` with one target, runner `coverage`, report
`coverage-verdict.json`. On a push to main the job runs `--from-merge`, then the existing outcomes step posts: one row per project
(gated figure, floor, result) and, labelled **informational**, the informational and combined figures. Absent bundle ⇒ `not run`
with the reason, never 0 (feature 108 FR-039).

## Workflow wiring (app-ci.yml)

| Job | Adds | Artifact |
|---|---|---|
| `affected` | `nx affected -t test,test:golden -c coverage` (split from lint/typecheck/bundle-budget), `LLM_CASSETTE_MODE=replay` | `coverage-affected` |
| `mc-service-checks` | `nx run mc-service:test:unit:coverage` | `coverage-mc-service-checks` |
| `mc-service-checks-integration` | guard `--coverage` in the rust container | `coverage-mc-service-checks-integration` |
| `app-e2e` | `:coverage` on MCP, BFF, agent-live integration; image built `EXPORT_SOURCE_MAPS=true`; BFF `NODE_V8_COVERAGE`; `SIGUSR2` after BFF integration and after the gate tier; Playwright `E2E_COVERAGE_DIR` on the gate tier only; MCR conversion (`continue-on-error` for informational) | `coverage-app-e2e` |
| `coverage` (new) | `needs` all of the above, `if: always()`, download → gate → comment/publish; on main `--from-merge` + outcomes step; failure digest | — |

Uploads are `if: always()` so a failed test still ships its manifest (`outcome=failed`), and the check reports "tests failed"
rather than "missing".

# Contract: suite outcomes from the runs CI already makes (FR-020 to FR-025, FR-024a)

**No test is added, re-run or re-selected (FR-024a).** Each in-scope job gains, at most: a report flag on a command it
already runs, a converter that reads that report or the step log `ci-log-step.sh` already writes, and one posting step.
Nothing here changes which tests run, their order, retries, timeouts or exit codes.

## Jobs and their sources

| Job (`workflow/job`) | PR | Target id | Runner | Source of the outcomes | Change to the existing step |
| --- | --- | --- | --- | --- | --- |
| `guardrails/naming` | A | `scripts` | node:test | collector reporter (`scripts/lib/collect-test-results.mjs`, from BELAY) | add `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=<collector> --test-reporter-destination=<report>` **before** the glob |
| `guardrails/naming` | A | `dast-leak-scan` | shell | the harness's last line `passed=N failed=M` in `naming-dast-leak-scan-tests.log` | none |
| `guardrails/agent-gates` | A | `movie-assistant-unit` | pytest | `--junitxml=<report>` | append to the nx args |
| `guardrails/agent-gates` | A | `movie-assistant-golden` | pytest | `--junitxml=<report>` | append to the nx args |
| `app-ci/affected` | B | `nx-affected` | Jest, pytest | config `"onMain": "not-run"` (the affected set is empty on `main`): `not run on main: tested in PR #<n>'s checks` | none |
| `app-ci/mc-service-checks` | B | `mc-service-unit` | cargo | libtest `test result:` lines in `mc-service-unit.log` (a cache replay prints the same lines) | none |
| `app-ci/mc-service-checks-integration` | B | `mc-service-integration` | cargo | libtest lines in `mc-service-integration.log` | none (the guard's passthrough must stay empty) |
| `app-ci/dev-usage-integration` | B | `dev-usage` | node:test | the final `ℹ tests/pass/fail/skipped/todo` block of the **last** attempt in `dev-usage-integration.log` | none |
| `app-ci/app-e2e` | B | `agent-integration`, `mcp-movie`, `mcp-spreadsheet`, `mcp-web-api` | pytest | `--junitxml=<report>` | append to the nx args |
| `app-ci/app-e2e` | B | `mc-service-integration` | cargo | libtest lines in `mc-service-integration.log` | none |
| `app-ci/app-e2e` | B | `bff-integration` | Jest | `--json --outputFile=<report>` | append to the nx args |
| `app-ci/app-e2e` | B | `web-e2e` (tier `gate`), `web-e2e` (tier `model-decision`) | Playwright | the built-in `json` reporter beside `dot` | `reporter` in `playwright.config.ts` adds `['json', { outputFile }]` when `E2E_JSON_REPORT` names a file; the `docker run` passes `-e E2E_JSON_REPORT` |
| `app-ci/app-e2e` | B | `maestro-agent-flows` | Maestro | a TSV `flow, result, attempts` written by `ci-mobile-agent-flows.sh` (as `ci-mobile-full-flows.sh` already does) | the script appends one row per flow after its existing retry loop |

Out of scope, because they never run on a push to `main`: `cd-deploy/build-deploy`'s live golden gate and
`wiki-maintain`'s generator tests (both dispatch-only); the opt-in full mobile suite. `android-launch-smoke` is a launch
check with its own commit status, not a test suite.

## Normalised rows

Every converter writes JSON lines, one per executed test case
(`{ target, file, name, outcome: pass|fail|skip|todo, flaky: bool, tier }`), or, where the source is a summary line,
one totals row `{ target, totals: { passed, failed, skipped, todo } }`. Retries: only the final attempt counts; a test
that failed and then passed is `pass` with `flaky: true`, never counted twice. A source that exists but cannot be read
is `unknown (<reason>)`, never 0.

## The posting step (one per in-scope job, last but one, before the failure digest)

```yaml
      - name: Post the suite outcomes for a proposal's merge (push to main only)
        if: always() && github.event_name == 'push' && github.ref == 'refs/heads/main'
        continue-on-error: true
        env:
          GITHUB_TOKEN: ${{ github.token }}
          CI_DIGEST_TOKEN: ${{ secrets.CI_DIGEST_TOKEN }}
          OUTCOMES_JOB_STATUS: ${{ job.status }}
        run: bash scripts/ci-log-step.sh <job>-feature-outcomes node scripts/feature-outcomes.mjs --job <workflow>/<job> --reports "<report dir>" --sha "$GITHUB_SHA"
```

`feature-outcomes.mjs` locates the proposal exactly as [feature-merged.md](feature-merged.md) does. Not a proposal's
merge: one line, exit 0. Otherwise it posts one comment per job per sha (marker
`<!-- mcm-outcomes: sha=<sha> job=<workflow>/<job> -->`), and **always exits 0**.

```text
Suite outcomes from `<workflow> / <job>` at <sha7> (from this job's own run; no test was re-run):

| Target | Tier | Passed | Failed | Skipped | Todo | Flaky |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| web-e2e | gate | … |
| web-e2e | model-decision (non-blocking) | … |
| nx-affected | | not run on main: tested in PR #<n>'s checks |

<reasons, one line per unknown or not-run target; "Run cancelled by a later push; counts may be partial." when cancelled>

<!-- mcm-outcomes: sha=<sha> job=<workflow>/<job> -->
```

A `model-decision` row is labelled non-blocking and is never added to the gate tier's numbers. A target whose step
did not run (its `if:` was false, or the job was cancelled first) is `not run (<reason>)`. A job that does not run
at all for that commit (a change filter) posts nothing; the closing comment names the in-scope jobs so the absence
is visible.

## The config and its guard (FR-022)

`scripts/feature-outcomes.config.json` lists, per `workflow/job`, each target's id, runner, report or log source and
the CI step name that produces it. `scripts/__tests__/feature-outcomes-config.guard.test.mjs` fails when a listed step
does not exist in that job, when an in-scope job's test step is missing from the config, or when an in-scope job lacks
the posting step in last-but-one position.

## Guards this touches (updated at the premise, never deleted)

The posting step must satisfy `check-ci-digest-coverage.mjs` (wrapped in `ci-log-step.sh`, digest still last),
`allowlist-expiry-wiring.guard` (an `always()` + `continue-on-error: true` step), `ci-log-step.test` #338n (a
`scripts/ci-step-ceilings.tsv` row for every new app-e2e step name), `app-e2e-env.guard` (the new `-e E2E_JSON_REPORT`
on the Playwright `docker run`), `check-toolchain-consistency` nm5 (unchanged `EXPECTED_NODE_MAJOR`), and
`host-runner-shared-state.guard` (kvm jobs write reports under `${{ runner.temp }}`, never the shared `$HOME`).

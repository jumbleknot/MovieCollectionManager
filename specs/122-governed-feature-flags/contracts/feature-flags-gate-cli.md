# Contract: `scripts/check-feature-flags.mjs` (the gate)

It runs in `guardrails.yml` as a step of the **required** `guardrails / naming` job, on every PR and every push to `main`. It makes
no network call except one best-effort, read-only Forgejo issue search to link backlog items in overdue messages; if
that search fails, the message just omits the link.

## Invocation

```text
node scripts/check-feature-flags.mjs [--base <ref>] [--today <YYYY-MM-DD>] [--root <dir>]
```

| Flag | Default | Meaning |
|------|---------|---------|
| `--base` | `origin/<base_ref>` on a PR; `github.event.before` on a push | the ref whose records are the "before" copy, for the extension and `created` rules |
| `--today` | the current UTC date | for tests only. **Refused** when `CI=true`, so a run cannot be back-dated |
| `--root` | the repository root | for fixture tests |

An unknown argument exits 2 before any check runs. A silently ignored flag is an instrument trap (AGENTS.md).

## Checks, in order. Each failure line names its rule and the file.

| Rule id | Fails when | Spec |
|---------|-----------|------|
| `record-schema` | a record does not validate against `feature-flags/schema.json`; the line names the missing or invalid field | FR-016, FR-020 |
| `record-consistency` | file name ≠ `name`; kind/category mismatch; a `risky-change` reason with no `guards-against` | FR-012, FR-013, FR-019 |
| `removal-limit` | `removal` > `created` + 30 with no extension | FR-017 |
| `extension` | an extension with no reason; `removal` > `from` + 30 or > `created` + 60; `from` ≠ the base record's `removal`; the base record already had an extension and `removal` changed; an extension removed | FR-018 |
| `created-immutable` | `created` differs from the base record; a new record's `created` is more than 2 days from the committer date of the commit that adds it | R10 |
| `generated-drift` | a generated registry differs from what the generator produces | R8 |
| `literal-flag-name` | a flag-name literal in non-generated, non-record, non-fixture source; or any `mcm.test.*` reference outside test code | R8, R13 |
| `unknown-constant` | code references a generated constant for a part the record does not list, or a constant with no record at all (a removed flag) | FR-016, FR-026 |
| `both-states` | a flag used in a part's non-test code lacks a `[flag:<name>=on]` or `=off` test in that part | FR-022 |
| `combination` | a test name carries two flag markers | FR-023 |
| `one-flag-per-behaviour` | two records list the same `spec` and the same `reason.summary`; a heuristic that is reported for review, see the note | FR-021 |
| `flag-decision` | an added `specs/NNN-*/spec.md` or `plan.md` with NNN > 122 has no `## Feature Flag Decision` section, or it is unanswered | FR-014, FR-015 |
| `overdue` | **WARN** (exit 0) while `removal` < today ≤ `removal` + 7; **FAIL** after. Release and experiment only. **Always WARN, never FAIL**, for a dependency-bot PR or a push to `main` (see below) | FR-028, FR-034, FR-035 |

Note on FR-021: whether two flags guard "the same behaviour" cannot be proven statically. The enforceable part is
FR-023, the `combination` rule plus the one-override test seam. `one-flag-per-behaviour` is printed as a warning for
reviewers, never a failure.

## Warn-only contexts for `overdue`

| Env var (set by `guardrails.yml`) | Source | Effect |
|---|---|---|
| `FLAG_GATE_EVENT` | `github.event_name` | `push`: `overdue` warns only |
| `FLAG_GATE_PR_AUTHOR` | `github.event.pull_request.user.login` | together with the head branch below: when it equals `accounts.dependencyBot` in `.forgejo/dependency-automerge-policy.json` **and** the head branch matches `renovate/*`, `overdue` warns only |
| `FLAG_GATE_PR_HEAD` | `github.head_ref` | as above |

Every other rule still fails on these contexts. A Renovate PR that broke a record would still fail. The warn-only
reason is printed: `WARN overdue (dependency update: warn-only)`.

## Output

```text
feature-flags: 3 records (3 kill-switch, 0 release, 0 experiment) · 0 failures · 0 warnings
FAIL extension      feature-flags/mcm.app.new-shelf.yaml: removal 2027-03-01 is more than 60 days after created 2026-12-28
WARN overdue        mcm.app.new-shelf: removal date 2027-01-27 passed 3 days ago — blocking from 2027-02-04 · cleanup item #1402
                    clear it: merge the cleanup PR (removes the flag), or extend once with a reason (not yet extended);
                    for an urgent fix, extend first, then merge the fix
FAIL overdue        mcm.app.new-shelf: 9 days past removal date 2027-01-27 — merges are BLOCKED · decision issue #1403
```

The same lines go to `$GITHUB_STEP_SUMMARY` when it is set.

## Exit codes

`0` no failures (warnings allowed) · `1` one or more failures · `2` bad usage or a refused `--today`.

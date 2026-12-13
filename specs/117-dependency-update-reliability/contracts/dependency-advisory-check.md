# Contract: `scripts/dependency-advisory-check.mjs` and the `advisory-check` job

## Where it runs

It is a job in `.forgejo/workflows/renovate.yml`, run on every scheduled and dispatched Renovate run,
before the `renovate` job (`needs: advisory-check`, `if: ${{ !cancelled() }}` on `renovate`). It always
scans the current `main` head (FR-005, FR-006, FR-028).

## Invocation

```text
node scripts/dependency-advisory-check.mjs [--dry-run] [--out <dir>]
```

1. It runs `node scripts/sast-scan.mjs --scope full --only cargo-audit,pnpm-audit,pip-audit --out <dir>`.
2. It runs `node scripts/check-sast-findings.mjs` on that output. This is the existing gate with the
   existing `security/sast/allowlist.yaml` and its expiry rule (FR-008).
3. It derives the verdict:

| scan | gate | verdict | job exit |
|---|---|---|---|
| completed | passes | `success` | 0 |
| completed | ≥1 blocking finding | `failure` | 1 |
| an advisory source unreachable (the existing fail-closed "transient" class) or a scanner error | — | `error` ("unable to check") | 1 |

4. It posts the commit status `dependency-advisories` on the scanned sha, with that state and a
   description naming the count or the unreachable source. The context is **never** added to branch
   protection's required set (FR-007: it does not block unrelated work). A guard test asserts it is
   absent from the required globs.
5. For each blocking finding (on `failure` only), it searches open backlog items for the advisory ID.
   If none is open, it calls `backlog.mjs create` with the advisory item shape in
   [../data-model.md](../data-model.md). If one is open, it does nothing, so no duplicate is filed
   (AS 2.7). It never files on `error`.
6. stdout ends with `verdict=<success|failure|error> findings=<n> filed=<n> existing=<n>`.

`--dry-run` does everything except the status POST and the item creation, and prints what it would have
written.

## Credentials

The run's own `GITHUB_TOKEN` posts the status, the token the existing status writers use. *Amended 2026-12-13*:
this line first named `CI_DIGEST_TOKEN`, which the forge refuses for statuses (403); the first scheduled run
(9280) died on it before triage.
`DEP_AUTOMERGE_TOKEN` (with `write:issue`) files items. Both are passed by environment.

**No issue token.** When no issue-write token is set, the check still scans, derives its verdict and
posts its status. It files nothing, and its final line reads `filed=0 reason=no issue token`. The job's
exit code is still decided by the verdict alone, so a missing token never turns a clean scan red, and
never turns a failing one green. Items are labelled `type/bug` and `priority/p1`, labels that
`backlog.mjs` defines.

## Downstream

- `renovate-verdict.mjs` and `renovate-health.mjs` judge Renovate by the `renovate` job's outcome,
  not by the run's conclusion, so a red advisory check is not read as "Renovate did not run" (R3).
- The weekly digest shows the Friday run's verdict as the pre-window result. It says "not available"
  when the job did not finish, and never shows that as a pass.

# Quickstart: validating matured base-image digests (feature 121)

Each step names what it proves. Run from the repository root of a worktree.

## V1 — Unit and guard tests (FR-001, FR-002, FR-003/FR-004 selection, FR-006, FR-008)

```bash
node --test scripts/__tests__/digest-recorder.test.mjs scripts/__tests__/check-matured-digest-coverage.test.mjs \
  scripts/__tests__/matured-digest-config.guard.test.mjs scripts/__tests__/renovate-workflow.guard.test.mjs
```

Expected: 0 failures, 0 skipped. Covers append-only, `max(push, first-seen)`, foreign-commit refusal, restamp from
config `created`, gate refusals (unstamped pin, stamp ≠ record, exclusion without reason), and the `renovate.json`
contract ([contracts/renovate-config.md](contracts/renovate-config.md)).

## V2 — Registry probe: Docker Hub's tag digest is the index digest (research R4)

`node scripts/digest-recorder.mjs record --dry-run` for `node:26-bookworm`, then compare its digest with the
`docker-content-digest` of `registry-1.docker.io/v2/library/node/manifests/26-bookworm` (index `Accept`). Expected:
equal. If not, the recorder takes the digest from `manifests/<tag>` and only the push time from Docker Hub.

## V3 — Local Renovate dry run against a recorded history (FR-011, Story 1 scenarios 1–4)

Reproduces the 2026-12-21 spike with the delivered config: a throwaway git repo with one stamped Dockerfile pin
(digest `a`, 11 days), the delivered `customManagers`/`customDatasources`/`packageRules` pointed at a local HTTP
server, and record files built relative to now:

| Record | Expected `updates` |
|---|---|
| `b` 20 d (older than pin), `c` 3.5 d, `d` 1.5 d | one update to `c`, `pendingChecks` not set |
| `c` 5.5 d, `d` 3.5 d | one update to `d` |
| `c` 2 d, `d` 1 d | one update with `pendingChecks: true` → no branch |
| `b` only | none |

Run: `RENOVATE_PLATFORM=local RENOVATE_DRY_RUN=full LOG_FORMAT=json LOG_LEVEL=debug npx --package renovate@$(cat
.forgejo/renovate-version) -- renovate`, read the `packageFiles with updates` record.

## V4 — Forge dry run before delivery (FR-011, research R1 residual, R3 confirmations)

Renovate reads `renovate.json` from the default branch, so a dispatch on the PR branch exercises the workflow's environment but
not the new rules (research R12). Both halves are therefore run:

1. Dispatch `renovate.yml` on the branch with `dryRun: true`. Expected: the run succeeds, including its log verdict.
2. From a checkout, run Renovate against the real forge with a token that can read repositories, issues, the user and
   organizations, `RENOVATE_DRY_RUN=full` and
   `RENOVATE_FORCE='{"baseBranchPatterns":["<branch>"],"useBaseBranchConfig":"merge","schedule":null}'`. Expected in the log: every
   record fetched with HTTP 200, no `internalHostAccess` warning, no lookup failure for `custom.digest-record`.

## V5 — Live (after delivery)

- SC-001: in the first window ≥ 3 days after the seed run, a `digest pins` PR moves a record-served pin to the newest
  matured digest, and its diff touches only the stamp and digest lines.
- SC-004: break the recorder (e.g. revoke nothing — dispatch with an invalid `GITHUB_SERVER_URL` override on a branch);
  the Renovate step still runs, and the next weekly digest lists the failure.

# Quickstart: validating feature 118

Offline checks prove the rules (V1). The live checks (V2–V7) prove the accounts. Steps marked **OWNER** are
the owner's to do (FR-027): engineering stops and asks there.

## V1. Offline: every rule has a test (FR-023)

```bash
node --test scripts/__tests__/dependency-automerge.test.mjs \
  scripts/__tests__/dependency-automerge-policy.guard.test.mjs \
  scripts/__tests__/renovate-health.test.mjs \
  scripts/__tests__/renovate-verdict.test.mjs \
  scripts/__tests__/renovate-dashboard.test.mjs
pnpm nx run infrastructure-as-code:preflight --output-style=static   # the cheap CI set, before pushing
```

Expected: 0 failures **and 0 skipped**. Cases that must exist, by requirement:

| Requirement | Case |
|---|---|
| FR-002, FR-004 | an owner-authored PR with footer, listed branch and valid table, all green → not merged (reason `author`) |
| FR-003 | a bot-authored PR without the footer → not merged |
| FR-011 | `merged`, `retried` and `deploy success` records posted by another login change nothing; a quoted genuine record counts once |
| FR-012, FR-014 | the report's automerge counts ignore foreign records; the ignored section lists them, or says `none` |
| FR-013 | a matching digest from another login → no retry |
| FR-015, FR-016 | a non-bot commit → label added; none left → removed; removed by hand → re-added |
| FR-017 | a conflicting PR with non-bot work → no `rebase-branch=` tick (and no retry or re-request tick) |
| FR-018 | the same PR, green on its head → merged |
| FR-022 | `dependencyBot === automerge` → policy invalid, exit 1, nothing done |
| FR-024 | the guard asserts `accounts.dependencyBot` ≠ the repository owner |

## V2. OWNER: create the account (FR-005, FR-006, SC-009)

1. Forge admin: create user `mcm-renovate` with its **own** primary email (not the owner's), and tick
   **Restricted**.
2. `jumbleknot/mcm` → Settings → Collaborators: add `mcm-renovate` as **Write**. Do **not** add it to
   `main`'s push whitelist.
3. As `mcm-renovate`, create one token with exactly `read:user`, `read:organization`, `write:repository`
   and `write:issue`.

Inspect: the read token's `GET /repos/jumbleknot/mcm/branch_protections` push whitelist is still
`["jumbleknot"]`. `GET /repos/jumbleknot/mcm/collaborators` lists `mcm-automerge` and `mcm-renovate`.
`mcm-renovate`'s profile shows Restricted.

## V3. OWNER: empty queue, then switch (FR-010, SC-011)

```bash
node scripts/backlog.mjs setup-labels          # creates automerge/non-bot-work (idempotent)
git fetch -q origin && git branch -r | grep renovate/ || echo "no renovate branches"
```

- Open `renovate/*` PRs must be **zero** (merge or close each). Leftover `renovate/*` branches must be
  zero, because the new account would treat each one as edited and never update it.
- Replace the Actions secret `RENOVATE_TOKEN` with the V2 token. Merge the feature PR (policy v2,
  `accounts.dependencyBot: "mcm-renovate"`). The order is free (research R7).

## V4. Live: a scheduled run under the new account (FR-028, SC-001, SC-012)

A dispatched run defaults to a dry run, and a green dry run proves nothing. Wait for the next scheduled
run, or dispatch with `dryRun=false`, then:

- `renovate-preflight` prints `✓ RENOVATE_TOKEN is mcm-renovate, the dependency bot account`.
- At least one `renovate/*` branch **head moved** (compare `git ls-remote origin 'refs/heads/renovate/*'`
  before and after).
- Each new PR's `user.login` is `mcm-renovate`, and its commits' `author.login` and `committer.login` are
  `mcm-renovate`.
- The PR's `guardrails` and `app-ci` started without anyone approving them (research R9; if they wait for
  approval, stop and ask).

## V5. Live: the dashboard request still works (FR-009, SC-012)

Renovate keeps rewriting #29 (research R8). When the controller next ticks a box (a rebase or retry), the
ledger gets a `rebased` or `retried` record **posted by `mcm-automerge`**, #29's box is ticked, and the
following Renovate run acts on it.

## V6. Live: a person's fix survives (US3, SC-006, SC-007)

1. As the owner (or a session signing as the owner), push one commit to an eligible bot PR's branch.
2. At the next controller pass, the PR carries `automerge/non-bot-work`.
3. While it conflicts, the pass log says `carries non-bot work — no rebase, retry or re-request`, and the
   commit is still on the branch after the next Renovate run, which reports the PR as edited.
4. Once it is resolved and green, it merges at a pass. The `merged` record is by `mcm-automerge`.

## V7. Live: a wrong credential fails loudly (FR-008, SC-010)

Not run on production by default. It is proven by V1's preflight cases. If the owner chooses to prove it
live: point `RENOVATE_TOKEN` at a token of another account, dispatch `dryRun=true`, and expect
`renovate-preflight` red, naming `RENOVATE_TOKEN belongs to …`. Then restore the secret.

# Data model: Dependency update reliability (feature 117)

This feature has no database. Its "entities" are committed files, forge objects (items, labels,
comments, commit statuses) and structured CLI outputs. Each entry gives where it lives, its fields, the
rules that validate it, and its state transitions where it has them. Decisions come from
[research.md](research.md).

## Checksum pin (`PINS` entry), extended

- **Lives in**: `scripts/refresh-pinned-sha256.mjs` (`PINS`), and points at one `scripts/ci-install-*.sh`.
- **Fields**: `name`, `file`, `version` (the variable name), `shaFor` (the variable name), `assets(v)`
  giving `{ variable, name, url }[]`, and `published(v, io)` giving `{ [variable]: sha256 }`.
- **Rules**:
  - every file under `scripts/` that assigns a `*_SHA256_FOR=` has exactly one `PINS` entry; `--check`
    fails and names the file otherwise (FR-002, FR-003);
  - `--write` writes only a hash equal to the publisher's stated one; on any disagreement or fetch
    failure it writes nothing and exits 1 (FR-004).
- **New entry**: `cargo-llvm-cov` (R1).

## Override and override exemption

- **Override** lives in root `pnpm-workspace.yaml` `overrides:`,
  `tools/openwiki-generator/pnpm-workspace.yaml` `overrides:`, and `agents/*/pyproject.toml`
  `[tool.uv] override-dependencies`. `frontend/mcm-app/package.json` `overrides` is either removed as
  inert or added (R4).
  - **Fields**: `location`, `key` (package, with an optional `@<range>`), `value` (range).
  - **Bounded** means an exact version, or a range with an exclusive upper bound `<B`. A keyed floor's
    cap must also be at most the key's major + 1, which is the existing rule.
- **Override exemption** lives in `security/override-cap-exemptions.yaml`.
  - **Fields**: `location`, `key`, `reason` (non-empty), `reviewed` (ISO date), `owner`.
  - **Rules**: an exemption that matches no current override fails the gate, so a stale exemption is
    caught. An exemption missing a field fails it too. An uncapped override with no exemption fails
    (FR-009, FR-010).

## Advisory finding and advisory item

- **Advisory finding**: a row of `sast-scan.mjs`'s `findings.json` (existing schema v1) with
  `kind: 'sca'` and `blocking: true` after the existing gate and allowlist are applied.
- **Advisory check verdict**: `success | failure | error`. `error` means an advisory source could not
  be read (FR-008). It is posted as the commit status `dependency-advisories` on the scanned main sha,
  and is never required.
- **Advisory item**: a backlog item, labels `type/bug` and `priority/p1` (the labels `backlog.mjs` defines; it has no `type/security`), titled
  `Dependency advisory <ID> in <package> (<ecosystem>)`.
  - **Identity**: the advisory ID (GHSA, RUSTSEC, PYSEC or CVE). At most one *open* item per ID: the
    check searches open items for the ID first (FR-007).
  - **Body**: package, installed version, fixed version or "none", the lockfile(s) it is in, and a
    link to the scan run.
  - **Transitions**: created by the check → closed by a person when fixed or accepted. If the same ID
    appears again after the item is closed, a new item is filed.

## Renovate routine group

- **Lives in**: `renovate.json` `packageRules`.
- **Values**: `ci tooling`, `docker images`, `patch and minor`, `digest pins`, plus `lockFileMaintenance` (R5, as amended at T027: digests keep their own group).
- **Rules** (guarded by `renovate-workflow.guard.test.mjs`):
  - group rules come before every `dependencyDashboardApproval` and `enabled: false` rule;
  - every rule keeps `automerge: false`;
  - every lockstep set (`nx` + `@nx/*`, `@playwright/test` with its image pin, Tamagui) is in one
    group;
  - no `matchUpdateTypes: ["major"]` rule shares a routine group's name;
  - every custom-regex installer pin rule carries the `postUpgradeTasks` from R1.

## Mobile assistant flow classification

- **Lives in**: `scripts/mobile-flows.mjs`, as an ordered table `{ flow, tier }`.
- **Tier**: `gate | model-decision`.
- **Rules**: every agent-runnable flow is in exactly one tier, and order is preserved (the runner's
  gating → enable → … → disable order). A guard test checks both (AS 4.1).
- **Run rule**: `gate` runs wherever it runs today and fails the step. `model-decision` runs only when
  the event is not `pull_request`, never fails the step, and writes its rows to the existing results
  file with `tier=model-decision`.

## Auto-merge policy

- **Lives in**: `.forgejo/dependency-automerge-policy.json`. Schema:
  [contracts/dependency-automerge-policy.schema.json](contracts/dependency-automerge-policy.schema.json).
- **Fields**: `version`, `author`, `ledgerItem` (the ledger's item number), `eligible[]` (`{ branch | branchPattern, updateTypes[] }`),
  `order[]`, `allowedPaths[]`, `neverAutomerge[]`, `neverPackages[]` (optional), `majors: "never"`.
  *Amended 2026-12-13 (slice 5)*: `neverPackages` names packages a PR may not carry, on any branch, a security
  fix included. It holds both Langfuse images, because a Langfuse minor runs prod migrations (ADR-0002).
  *Amended 2026-12-13 (owner decision)*: it also holds `quay.io/keycloak/keycloak` and `unleashorg/unleash-server`,
  which migrate their prod databases on startup on a minor too.
- **Rules**: invalid → the controller merges nothing and exits 1. Changed only by a person's merge,
  because the file is in its own `neverAutomerge`.

## Eligibility verdict (computed, per PR and head sha)

`eligible | ineligible(reason)`, where the reason is one of `author`, `branch`, `major`, `path`,
`never-automerge`, `policy-invalid`, or `draft`. It is computed fresh on every pass and never stored,
except in a ledger record when acted on.

## Failure cause (computed)

- **Lives in**: `scripts/lib/failure-cause.mjs`, as an ordered table of `{ id, step, logTail }` patterns.
- **Verdict**: `not-caused-by-change(id) | caused-by-change`. No match, or an unreadable digest, gives
  `caused-by-change` (FR-036).

## Ledger

- **Lives in**: one backlog item, "Dependency automerge ledger" (`status/bot-managed`).
- **Labels as state**:

```text
            add automerge/paused (person)            remove automerge/paused (person)
 active ───────────────────────────────▶ paused ───────────────────────────────▶ active
   │
   │ deploy after an automatic merge failed (controller)
   ▼
 stopped ── next successful deploy on main (controller), or a person removes the label ──▶ active
 item closed ─▶ off (no pass does anything)
```

  paused and stopped can both hold. The controller merges only in active.
- **Records**: one comment per action, with a trailer
  ([contracts/automerge-ledger.md](contracts/automerge-ledger.md)). The record kinds are `merged`,
  `deploy`, `retried`, `rebased`, `shared-failure`, `re-requested` and `skipped`. Each automated act
  happens at most once per idempotency key (FR-021, AS 6.6).
- **Idempotency key**: it depends on the kind. `retried` is keyed on `(pr, branch, updates, cause)`,
  never on the head, because a retry regenerates the branch under a new head. `merged` and `rebased`
  are keyed on `(pr, head)`, with `rebased` capped at 3 per update set. The full table is in
  [contracts/automerge-ledger.md](contracts/automerge-ledger.md).

## Weekly digest additions

- **Lives in**: the item #311 comment posted by `renovate-health.mjs`.
- **New sections**: shared failure, waiting count with its delta, pre-window advisory check, automerge
  (merges, deploys, paused or stopped), routine PR count against the cap, and mobile model-decision
  freshness (R9, R11).
- **New trailer**: `<!-- renovate-health: waiting=<n> routine=<n> -->`, so the next digest can compute
  the delta.

## Batch helper outcome

`achieved (0) | failed (1) | usage (2) | auth (3) | timed-out (4)`. Every run prints one final line,
`outcome=<word> reason=<text>`
([contracts/dependency-batch-cli.md](contracts/dependency-batch-cli.md)).

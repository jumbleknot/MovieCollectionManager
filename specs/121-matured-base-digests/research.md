# Research: Matured base-image digests (feature 121)

Inputs: BELAY spec 026 Story 11 and research R19 (merged in BELAY PR #162, 2026-12-20, spec only — BELAY's spike
and implementation had not started on 2026-12-21). MCM's spike ran on 2026-12-21 against Renovate **45.39.0**
(`.forgejo/renovate-version`), `RENOVATE_PLATFORM=local`, `RENOVATE_DRY_RUN=full`, with a fixture record served over
local HTTP. Spike files lived in the session scratchpad; the fixture and its expected outcomes are reproduced as the
quickstart's V3 dry run.

## R1. Does Renovate apply a digest that comes from a custom datasource? — YES (spike, measured)

**Decision**: serve each recorded digest as a custom-datasource release with `digest` set; Renovate applies it.

**Evidence** (Renovate 45.39.0 source and run):

- `modules/datasource/custom/schema.js` accepts `releases[].digest` and maps it to `newDigest`.
- `workers/repository/process/lookup/digest.js` `resolveUpdateDigest`: `update.newDigest ??= releases.find(r =>
  r.version === update.newValue)?.newDigest`. The custom datasource's own `getDigest()` still returns `null`, which is
  what renovatebot issue #25197 was about, but it is consulted only when the release carried no digest.
- Measured: pin `a` (11 days), recorded `b` (20 days, older than the pin), `c` (3.5 days), `d` (1.5 days) → the update
  was `newDigest c` with c's stamp as `newValue`. With `c` 5.5 and `d` 3.5 days → `d`. With `c` 2 and `d` 1 day → the
  update carried `pendingChecks: true`, and `workers/repository/update/branch/index.js:101` refuses to create a branch
  for it ("creation is disabled because internalChecksFilter was not met"). With only `b` → no update.
  That is spec Story 1 scenarios 1–4 on the real lookup engine.

BELAY's fallback (a post-upgrade task that writes the digest) is **not needed** for the digest itself.

**Residual**: the spike did not watch Renovate write the file (the local platform does not commit, and calling
`doAutoReplace` outside a run failed for lack of initialised manager state). The written string is fully determined
by `autoReplaceStringTemplate`, and re-extracting it with the same `matchStrings` yields `currentValue = newValue` and
`currentDigest = newDigest`, which is exactly Renovate's post-replace confirmation. The forge dry run before delivery
(quickstart V4) observes the real branch content.

## R2. The version a release carries: a stamp, kept beside the pin

**Decision**: each release's `version` is a **stamp**, `YYYYMMDDHHMMSS` in UTC, of the digest's age reference
(registry push time, else first-seen; R5). The pin carries its current stamp in a comment **on the line above** the
image reference:

```dockerfile
# renovate-matured: 20261219173903
FROM node:26-bookworm@sha256:46b147…
```

```yaml
    # renovate-matured: 20261219173903
    image: postgres:18.7-alpine3.23@sha256:…
```

A regex custom manager matches the two lines; `currentValue` is the stamp, `currentDigest` the digest,
`packageName` `image:tag`. Versioning `regex:^(?<major>\d{8})(?<minor>\d{6})$` orders stamps.
`autoReplaceStringTemplate` rewrites both lines.

**Rationale**: Renovate's version ordering, `minimumReleaseAge` and `internalChecksFilter: strict` need an orderable
`currentValue`; a digest is not orderable. A stamp is. **Above, not trailing**: a Dockerfile instruction line cannot
carry a trailing comment (`FROM image # x` passes `x` as an argument), so both file kinds use the preceding line for
one regex shape.

**Consequence**: the stamp in the file must equal, byte for byte, the record's version for the pinned digest;
otherwise Renovate sees a newer "version" of the same digest and proposes a stamp-only change (observed in the spike
when the fixture recomputed the pin's stamp a few seconds later). The gate (R8) checks it.

**Alternatives rejected**: version = tag with one served release (the datasource decides maturity itself) — moves the
cooling-off out of Renovate into our code and loses `pendingChecks`/dashboard visibility; trailing comment — invalid
in Dockerfiles.

## R3. Where the record lives — a bot-only data branch (decided after the spike)

**Decision**: a data branch **`renovate-digest-record`** in this repository, holding one JSON file per image tag at
`records/<registry>/<repository>/<tag>.json`, written only by `mcm-renovate` and read by the custom datasource through
the forge's raw endpoint, `{endpoint}/{owner}/{repo}/raw/branch/renovate-digest-record/records/…`.

**Rationale**:

- A custom datasource fetches **one URL** per package. A per-tag JSON file is exactly one fetch, with no pagination.
- The issue-ledger alternative fails on that: the comments endpoint caps a page at 50 rows (measured forge trap,
  forgejo-issues skill), MCM's ~45 pins × a rebuild every few days passes 50 comments within weeks, and a datasource
  cannot follow pages. A JSONata authorship filter would also put FR-006's trust check in a transform nobody tests.
- Trust (FR-006) is enforced by the forge, not by parsing: branch protection on `renovate-digest-record` with a push
  allowlist of `mcm-renovate` only (an operator setting, like the `main` protection). Git history is the audit trail;
  the recorder refuses to write if the branch head's committer is not the bot (R6).
- No new credential, account or top-level folder on `main`: the bot's existing `RENOVATE_TOKEN` (`write:repository`)
  pushes it, and Renovate's existing host rule for the forge authenticates the raw read. No ADR is required (spec
  FR-012).

**To confirm in implementation** (quickstart V4): the raw endpoint answers the bot's token for a private repository,
and the forge host needs a `hostRules` entry with `allowInternal: true` — the spike logged Renovate 45's warning that
`internalHostAccess=block` (a future default) would refuse a tailnet host.

## R4. The recorder: inputs, registries, writing

**Decision**: `scripts/digest-recorder.mjs`, Node built-ins only, a step in `renovate.yml` **before** Renovate, using
`RENOVATE_TOKEN`; `continue-on-error`, so it never stops the run (FR-007).

1. Reads every served pin (R8's inventory: Dockerfiles and compose files with a `renovate-matured` line).
2. For each `image:tag`, asks the registry for the tag's current **index** digest:
   - Docker Hub: `GET hub.docker.com/v2/namespaces/<ns>/repositories/<repo>/tags/<tag>` → `digest` and
     `tag_last_pushed` (expected to be the manifest-list digest for multi-arch tags, the digest a pin holds; quickstart V2 confirms it
     against `manifests/<tag>` before the recorder trusts it).
   - ghcr.io, quay.io and any other v2 registry: anonymous bearer token, then `GET /v2/<repo>/manifests/<tag>` with the
     index `Accept` header → `docker-content-digest`; no push time, so first-seen (R5).
3. Appends a new entry to `history` when the digest is not in it; never edits an entry (FR-001). Then rebuilds
   `releases` from the `history` entries whose digest the registry still serves (`HEAD /v2/<repo>/manifests/<digest>`),
   so a withdrawn digest is never proposed (FR-004) while the history keeps it.
4. Writes all changed files in **one commit** through the forge's multi-file contents endpoint
   (`POST /repos/{owner}/{repo}/contents`, Gitea ≥ 1.20). The endpoint takes no expected branch head (checked on
   Forgejo 15.0.14 in implementation), so each update names the blob sha it was computed from and a create fails if the
   path exists; two runs cannot overwrite each other. The branch itself is created by a git push of an orphan commit.
5. Prints a summary line per image and writes a machine-readable run note (R7).

## R5. A digest's age reference

**Decision**: `stamp = max(registry push time, first-seen time)` truncated to seconds; when the registry gives no push
time, `stamp = first-seen`. FR-002 ("never older than either proves") is the `max`.

**The pin's own stamp at bootstrap**: when the recorder first sees a served pin whose digest is not in `history`, it
appends an entry with `source: config-created` and the pin's stamp, so every pin's stamp can afterwards be checked
against a record entry (the gate, R8). The pinned digest is usually not the tag's current digest, and registries do not
list past digests. Its stamp is taken from the image config's `created` time (index → linux/amd64 manifest → config
blob), which a registry serves for any digest it still holds, capped at the pin commit's date. Only ordering matters
for the pin: `created ≤ push` for the same digest, and every later digest is pushed later, so nothing newer is ever
stamped below the pin. A reproducible build whose `created` is the epoch simply stamps low, which is safe.

## R6. Trust and append-only enforcement

- Branch protection: push allowlist `mcm-renovate` on `renovate-digest-record`, no force push, no deletion (operator
  step, runbook).
- The recorder verifies, before writing, that every commit on the branch since its last run was made by the bot
  (`GET /repos/{o}/{r}/commits?sha=renovate-digest-record`); a foreign commit stops recording, is reported (FR-007),
  and is never built on.
- Unit tests: an entry is never rewritten or removed; a foreign-authored file is refused.

## R7. Reporting (FR-007, FR-010)

The recorder writes `records/_runs.json` (last 30 runs: time, outcome, per-image errors) on the same branch. The weekly
digest (`scripts/renovate-health.mjs`, item #311) reads the branch through the API and adds a "Matured digests"
section: recorder failures/missed runs this week, and per pin the pin's age, the newest recorded digest and the newest
digest past 3 days.

## R8. Gate coverage (FR-008) and Renovate configuration

- `renovate.json`: one regex `customManagers` entry for both file kinds; `customDatasources.digest-record` with the
  raw URL template; a `packageRules` entry routing `matchDatasources: ["custom.digest-record"]` into the existing
  `digest pins` group (the stamp change reads as `major`/`minor` to the versioning, so it must be routed explicitly,
  with `minimumReleaseAge: "3 days"` and no `timestamp-optional`, FR-009); and, for every served pin, the docker
  managers' **`digest`** update type disabled (their tag/version updates stay), so the two managers never both
  refresh one digest.
- Exclusions: `.forgejo/matured-digest-exclusions.json`, a committed list of `image:tag` with a reason each (e.g. a
  registry the recorder cannot read). An entry without a reason fails the gate.
- `scripts/check-matured-digest-coverage.mjs` (guardrails `naming` job): every `image:tag@sha256` pin in the
  inventory paths is either stamped (a `renovate-matured` line directly above) or excluded; a stamp is 14 digits; the
  `renovate.json` rules above are present. The Renovate contract is pinned by a new
  `scripts/__tests__/matured-digest-config.guard.test.mjs`; the existing `renovate-workflow.guard.test.mjs` is only
  narrowed where FR-009 changes the item #412 premise.

## R9. Tag changes by the version manager

When the docker manager moves a pin to a new tag (`18.7` → `18.8`), the stamp above it names the old tag's digest.
**Decision**: a `postUpgradeTasks` entry on docker-manager updates of served pins runs
`node scripts/digest-recorder.mjs restamp --write`, allowed in `RENOVATE_ALLOWED_COMMANDS` the same way as
`refresh-pinned-sha256.mjs` (renovate.yml:334). It rewrites the stamp from the new digest's config `created` (R5), so
the next window sees a consistent pin. Without it the next run would propose a stamp-only change: harmless but noisy,
and the gate would fail the version PR.

## R10. Bootstrap and rollout

1. Operator: create the branch protection (R6). 2. One PR stamps every served pin (`digest-recorder.mjs restamp
--write --all`, R5) and lands the config + gate. 3. The first recorder run seeds each tag's current digest. 4. The
first proposals arrive ≥ 3 days later (spec edge case). The forge dry run (quickstart V4) runs between 2 and 3.

## R11. Interaction with other items

- Item #412: `timestamp-optional` stays only for images that are not served; served pins always have a stamp (FR-009).
- Item #1294 (held stateful same-tag refresh blocks the group): unchanged; record-served refreshes of stateful images
  are held by the same policy. Out of scope.
- Item #1187 (lock-file cooldown bypass): unrelated mechanism, out of scope.
- BELAY: findings R1–R3 are posted back to BELAY's spec 026 work so both repositories share the spike.

## R12. What implementation changed in R1–R9 (2026-12-21, Renovate 45.39.0, live runs against Forgejo 15.0.14)

- **Versioning has a patch part only**, not major + minor (R2). With a major part a stamp change is a `major`, and
  `separateMajorMinor` would branch to `renovate/major-digest-pins`, which the automerge policy does not admit.
- **The PR table shows digests, not stamps** (`prBodyDefinitions`), so the unchanged automerge policy reads each row as the
  same-tag digest refresh it is (FR-005).
- **No `autoReplaceStringTemplate`** (R1, R2). It can read only Renovate's own fields, not the regex groups, so it could not
  rebuild the line. The default replacement edits both values in place and keeps everything else.
- **The URL is a `registryUrlTemplate`** (R3). `endpoint` is not available in a datasource's own URL template. Renovate holds
  it without `/api/v1`.
- **The record read needs its own host rule** (R3 said the platform's would do). Renovate applies the platform token to its own
  host types only; the custom datasource's is `custom`. `allowInternal` is not needed: the platform's own origin is always allowed.
- **`restamp` reads the record with git** (R9). Post-upgrade commands get no token, but Renovate's clone can fetch.
- **The build-time cap is "now"**, not the pin commit's date (R5). An image cannot be pinned before it is built, so the cap only
  meets a false `created`, and "now" needs no history.
- **A dispatched dry run does not test a branch's `renovate.json`** (V4): Renovate reads it from the default branch.

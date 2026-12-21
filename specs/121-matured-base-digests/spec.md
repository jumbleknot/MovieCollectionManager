# Feature Specification: Matured base-image digests

**Feature Branch**: `121-matured-base-digests`

**Created**: 2026-12-21

**Status**: Draft

**Input**: User description: "Backlog item #1313: Renovate proposes the newest base-image digest that has passed the cooling-off (recorder plus custom datasource). Adapted from BELAY spec 026 Story 11 (FR-047 to FR-055, research R19, merged in BELAY PR #162). Record home is decided after the spike in planning."

## Context

MCM pins about 45 container images by **tag and digest** (`image:tag@sha256:…`) across Dockerfiles and compose
files, on Docker Hub, ghcr.io and quay.io. The dependency bot refreshes such a pin under a **3-day cooling-off**
(supply-chain hold), and a refresh lands in the `digest pins` group, where the required image scans run.

The bot only ever knows a tag's **current** digest, and it ages a refresh from that digest's push time. When the
upstream maintainer rebuilds the tag again before that digest is 3 days old, the clock restarts. An older digest that
has passed the cooling-off is never proposed: the bot no longer sees it, and the registries do not list a tag's past
digests. A tag that rebuilds faster than every 3 days is therefore never refreshed, and a base-image security fix
waits for ever. MCM feels this more than an advisory setup would, because its image scans are **required**: a fixable
Critical waiting in a stale base blocks every pull request that touches infra paths.

BELAY measured the case on `node:26-bookworm` (rebuilt 2026-12-17 18:21Z and 2026-12-19 17:39Z; only the 12-19 digest
fixed a fixable `linux-libc-dev` Critical) and decided the design on 2026-12-20: a **recorder** that keeps each tag's
digests with their push times, and a **custom datasource** that serves that record so the cooling-off picks the newest
digest that has passed it. MCM adopts the same design; this spec states what it must do here.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A base-image fix is not lost to a rebuild inside the cooling-off (Priority: P1)

The Engineer relies on the bot to refresh every digest-pinned image under the 3-day cooling-off without anyone
stepping in. When upstream rebuilds a tag more often than every 3 days, the bot still proposes the newest digest of
that tag that has passed the cooling-off, instead of waiting for a digest that never gets old enough.

**Why this priority**: it decides whether a base-image fix arrives at all when upstream rebuilds often, and in MCM a
fix that never arrives keeps a required scan red. The 3-day cooling-off is kept (operator decision, carried from
BELAY 2026-12-18); the answer is to propose a digest that has passed it, not to skip it.

**Independent Test**: give the bot a recorded history with two digests of one tag pushed 2 days apart, newer than the
pin. Run it when only the older one is 3 days old, then when the newer one is.

**Acceptance Scenarios**:

1. **Given** a tag pinned by digest and two newer recorded digests D1 (pushed at T) and D2 (pushed at T + 2 days),
   **When** the bot runs at T + 3 days, **Then** it proposes D1.
2. **Given** the same history, **When** the bot runs at T + 5 days, **Then** it proposes D2 (updating the same
   proposal, not opening a second one).
3. **Given** no recorded digest that is both newer than the pin and at least 3 days old, **When** the bot runs,
   **Then** it proposes nothing for that image, and never a digest younger than the cooling-off.
4. **Given** a recorded digest older than the current pin, **When** the bot runs, **Then** it never proposes it: a
   re-pin only moves forward.
5. **Given** a digest the registry no longer serves, **When** the bot runs, **Then** it does not propose it.
6. **Given** a proposed digest, **When** its pull request is built, **Then** it takes the existing path unchanged: the
   `digest pins` group, the required image scans, and the existing automerge policy. Nothing new can merge it.

---

### User Story 2 - Every digest gets a cooling-off, including ones the registry gives no time for (Priority: P2)

Today a digest refresh on a registry that publishes no push time (ghcr.io, quay.io) is proposed with **no**
cooling-off at all (item #412, `timestamp-optional`), because otherwise it would never be proposed. With the record,
such a digest is aged from the first time the bot saw it, so the cooling-off applies to it as well.

**Why this priority**: it closes a supply-chain gap the current configuration accepts knowingly, but it depends on
Story 1's record existing.

**Independent Test**: record a digest on a registry without push times; confirm it is not proposed before 3 days
after it was first seen, and is proposed after.

**Acceptance Scenarios**:

1. **Given** a digest on a registry that gives no push time, first seen by the recorder at S, **When** the bot runs at
   S + 1 day, **Then** it is not proposed; **When** it runs at S + 3 days, **Then** it is.
2. **Given** a digest whose registry push time and first-seen time differ, **When** its age is computed, **Then** the
   later of the two is used, so a digest is never treated as older than either proves.

---

### User Story 3 - The Engineer can see the record is working (Priority: P2)

The weekly dependency health digest (item #311) tells the Engineer whether the recorder ran, and for each pinned
image how old the pin is, the newest recorded digest, and the newest digest that has passed the cooling-off. A
recorder that silently stopped would otherwise look exactly like "nothing to update".

**Why this priority**: on this forge the bot's failure mode is absence; without the report a broken recorder is
invisible until a CVE has waited for weeks.

**Independent Test**: break the recorder for one run; confirm the bot run still completes, its log names the failure,
and the next weekly digest reports it.

**Acceptance Scenarios**:

1. **Given** the recorder fails, **When** the bot runs, **Then** the bot still runs, and its log names the failure.
2. **Given** the recorder failed or missed runs during the week, **When** the weekly digest is published, **Then** it
   says so.
3. **Given** a normal week, **When** the weekly digest is published, **Then** each pinned image shows the pin's age,
   the newest recorded digest and the newest digest past the cooling-off.

---

### Edge Cases

- **Bootstrap**: on its first run the record knows only each tag's current digest. Earlier digests are unknowable, so
  protection starts from that run; the first proposals can come no sooner than 3 days later.
- **The same digest re-pushed** under the tag (rollback upstream): it is already recorded; its entry does not change.
- **A tag removed upstream**, or a registry error for one image: that image is skipped and reported; the others are
  recorded.
- **A pin in a stateful image** (MongoDB, Postgres, ClickHouse): the proposal is held by the existing automerge policy
  exactly as today; item #1294 (a held same-tag refresh blocking the group) is out of scope here.
- **A pin the record cannot serve** (an unsupported registry): it is explicitly excluded and named, never silently
  left on "current digest only".
- **Someone other than the bot writes to the record**: those entries are ignored.
- **The record grows**: entries are append-only; growth is bounded by upstream rebuild frequency (tens of entries per
  image per year).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** (BELAY FR-047): For every image pinned by tag and digest, each bot run MUST record the tag's current
  digest and the time the registry says it was pushed. Recording is append-only: a recorded entry is never changed.
- **FR-002** (FR-048): A digest's age MUST be measured from the registry's push time. When the registry gives none,
  it is measured from the first time the recorder saw the digest. A digest is never treated as older than either
  proves.
- **FR-003** (FR-049): For each such pin, the bot MUST propose the newest recorded digest that is newer than the pin
  and at least as old as the cooling-off (3 days). The cooling-off itself is unchanged.
- **FR-004** (FR-050): The bot MUST NOT propose a digest older than the current pin, or one the registry no longer
  serves.
- **FR-005** (FR-051): A proposal made this way MUST take the existing path: the `digest pins` group, the required
  image scans, and the existing automerge policy. It adds no merge rule and no new required check.
- **FR-006** (FR-052): The record MUST be written only by the bot's own run and be readable by it during the run.
  Entries from anyone else MUST be ignored, as the automerge ledger ignores records not written by its bot.
- **FR-007** (FR-053): A recorder failure MUST NOT stop the bot run. It MUST be reported in the run's log and in the
  weekly digest (item #311).
- **FR-008** (FR-054): The configuration gate MUST cover the mechanism. Every image pinned by tag and digest is either
  served from the record or explicitly excluded with a reason, so no pin silently falls back to "current digest
  only". A new pin that is neither fails CI.
- **FR-009**: Once a pin is served from the record, its refresh MUST be subject to the cooling-off even on a registry
  that publishes no push time (replacing the item #412 `timestamp-optional` exemption for that pin).
- **FR-010**: The weekly digest MUST show, per pinned image, the pin's age, the newest recorded digest and the newest
  digest that has passed the cooling-off, and MUST say when the recorder failed or missed runs.
- **FR-011** (FR-055): FR-003, FR-004 and FR-006 MUST be proven by automated tests. Before delivery, a dry run of the
  bot against a recorded history MUST show Story 1 scenarios 1 to 4.
- **FR-012**: The record MUST live where the bot's existing credential already reads and writes, and MUST NOT need a
  new account, credential or top-level folder. If planning finds it does, that is a structural decision requiring an
  ADR first. *Where exactly (a bot-only data branch or a ledger-style issue) is decided in planning, after the spike.*

### Key Entities

- **Digest record entry**: one observed digest of one image tag. Attributes: image (registry, repository), tag,
  digest, registry push time (may be absent), first-seen time, the run that recorded it, and who wrote it (only the
  bot's entries count). Never modified after it is written.
- **Pin**: an `image:tag@digest` reference in the repository. Either *served* (refreshed from the record) or
  *excluded* (with a stated reason).
- **Proposal**: the bot's pull request moving a pin forward to a matured digest. It is the existing digest-refresh
  proposal, not a new kind.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (BELAY SC-019): With upstream rebuilding a tag every 2 days, a digest that has passed the 3-day
  cooling-off and is newer than the pin is proposed in the next routine window.
- **SC-002** (SC-020): No digest younger than the cooling-off, or older than the pin, is ever proposed, including on
  registries without push times.
- **SC-003**: 100% of tag-and-digest pins are either served from the record or excluded by name, checked in CI.
- **SC-004**: A recorder failure is visible in the next weekly digest in every case, and never stops the bot run.
- **SC-005**: Within 2 weeks of delivery, no digest-pinned image's pin is older than 10 days while a matured newer
  digest exists in the record (beyond held stateful images).

## Assumptions

- The cooling-off stays 3 days for digest refreshes; shortening or skipping it, even for security fixes, is out of
  scope (BELAY owner decision 2026-12-18, adopted here).
- The design follows BELAY's decision (research R19): a recorder step before the bot runs, Node built-ins only, and a
  custom datasource in the bot's own configuration. Whether the bot applies a digest from a custom datasource, and
  where the record lives, are settled by a spike in planning; the spec does not depend on the answer. BELAY's
  fallback, a build-stamp version kept in a comment plus a post-upgrade step that writes the recorded digest, is
  acceptable if the spike requires it.
- BELAY has the same spec amended but not implemented (BELAY PR #162, 2026-12-20); MCM does not wait for it, and
  findings from either spike are shared.
- The bot account and its token are the ones feature 118 created (`mcm-renovate`); no new identity.
- Pins of MCM's own images (`mcm-*`, promoted by digest via CD) and the dev-container pin (item #1311) are not
  tag-and-digest pins of upstream images and are out of scope.
- Item #1187 (lock-file refreshes bypassing the cooldown) and item #1294 (held stateful same-tag refreshes) are
  related but separate.

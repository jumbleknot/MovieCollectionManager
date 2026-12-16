# Feature Specification: PostgreSQL 19, one database stack at a time

**Feature Branch**: `120-postgres-19-upgrade`

**Created**: 2026-12-16

**Status**: Draft

**Input**: User description: "Proposal #1269: PostgreSQL 19 major upgrade"

## Context

Every PostgreSQL database this project runs uses one in-tree image, built from the official PostgreSQL
18 image with its vulnerable privilege-drop helper replaced (feature 119). The dependency bot holds the move
to PostgreSQL 19 for approval, because as a bot change it would be harmful:

- one line would move all five production databases at once;
- PostgreSQL 19 refuses to start on a data directory written by 18 (measured for 16 → 18 on 2026-10-20:
  the server exits on the old volume), so each database needs a dump, a restore into a new volume, and
  its old volume kept as the rollback;
- CI starts every database on an empty volume, so it cannot see that problem: the change would pass every
  check and then fail in production;
- the image name says 18, and would then run 19.

The databases, the production deployment unit each belongs to, and what is at stake:

| Database | Production stack | Holds | Blast radius of an outage |
| --- | --- | --- | --- |
| Token usage store (+ two one-shot setup jobs that use the image as a client) | dev-usage | development telemetry | low: reporting only |
| Assistant checkpoint store | agents | conversation checkpoints | medium: the assistant |
| Feature flag store (Unleash) | observability | flags, strategies, tokens | medium: SDKs serve cached flags |
| Trace store (Langfuse) | observability | traces, init-recreated org/project | low: traces |
| Identity provider store (Keycloak) | auth | every account and realm | high: every sign-in |

The operator chose (2026-12-16) to move **one production stack at a time**: first an image change that
moves no database, then one change per stack, the identity provider last, and finally the retirement of
the 18 image.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A PostgreSQL 19 image is ready, and no database has moved (Priority: P1)

As the operator, I want a PostgreSQL 19 variant of our image, built and scanned the same way as the 18 one,
next to the 18 image, so each database can later move on its own schedule, and merging this change alone
changes nothing that runs.

**Why this priority**: every later story needs the image. It is the only change that is safe to merge
without operator action, so it is the first deliverable.

**Independent Test**: build the 19 image, scan it with the gating scanner and policy, start it on an empty
volume and on a volume restored from an 18 dump; confirm no running service's configuration changed.

**Acceptance Scenarios**:

1. **Given** the 19 image, **When** it is scanned with the scanner and policy that gate the 18 image,
   **Then** it passes with no new allowlist entry.
2. **Given** the 19 image, **When** it is inspected, **Then** the vulnerable helper is absent, the server
   runs as the database user, and its server major is 19.
3. **Given** every image name in the repository, **When** a guard compares each image's name with the
   major of the PostgreSQL it is built from, **Then** they agree, and the guard fails if one is changed
   without the other.
4. **Given** this change is merged, **When** production deploys, **Then** every database still runs 18 on
   its current volume.

---

### User Story 2 - The token usage store runs 19 (Priority: P2)

As the operator, I want the lowest-risk database moved first, with a rehearsed dump, restore, verify and
rollback, so the method is proven on production before it touches anything that matters more.

**Why this priority**: it proves the per-stack method where an outage costs least.

**Independent Test**: locally and then in production: dump the 18 store, restore into a new 19 volume,
start the stack on it, compare row counts per table, then show the stack restarts on the untouched 18
volume when the change is reverted.

**Acceptance Scenarios**:

1. **Given** the operator has pre-seeded the new 19 volume and the change is merged, **When** the stack
   deploys, **Then** the store runs 19 on the new volume and its row counts equal the pre-dump counts.
2. **Given** the change is merged before the new volume exists, **When** the stack deploys, **Then** the
   deploy fails up front and the 18 database keeps running unchanged.
3. **Given** a problem after the move, **When** the operator reverts the change, **Then** the stack runs 18
   again on its untouched old volume.
4. **Given** the two setup jobs, **When** the stack starts, **Then** they complete against the 19 server.

---

### User Story 3 - The assistant checkpoint store runs 19 (Priority: P3)

As the operator, I want the assistant's checkpoint store moved with the same method, so conversations
resume across the move.

**Independent Test**: as Story 2, plus an existing conversation's thread resumes after the move.

**Acceptance Scenarios**:

1. **Given** a pre-seeded 19 volume, **When** the stack deploys, **Then** the checkpoint row counts match
   and an assistant turn on an existing thread succeeds.
2. **Given** local development and CI, **When** they start the checkpoint store, **Then** it runs 19.

---

### User Story 4 - The feature flag and trace stores run 19 (Priority: P4)

As the operator, I want the two observability databases moved together (they share one stack and, by
an existing guard, one image), so flags and traces keep working.

**Independent Test**: as Story 2 for the flag store (flags, strategies, tokens, per-environment state and
migrations counted); the trace store starts fresh or restored, and a new assistant turn produces a trace.

**Acceptance Scenarios**:

1. **Given** pre-seeded volumes, **When** the stack deploys, **Then** every flag, its per-environment state
   and its strategies match the pre-move state.
2. **Given** the stack is on 19, **When** an assistant turn runs, **Then** a trace appears under the
   assistant's project.

---

### User Story 5 - The identity provider store runs 19 (Priority: P5)

As the operator, I want the identity provider's database moved last, after the method has run three times
in production, so the highest-risk move uses a proven procedure.

**Independent Test**: as Story 2, plus every account can still sign in and the realm's clients, roles and
users match their pre-move counts.

**Acceptance Scenarios**:

1. **Given** a pre-seeded 19 volume, **When** the auth stack deploys, **Then** users, clients, roles and
   credentials counts match and a real account signs in to the app.
2. **Given** CI's end-to-end tier, **When** it starts the identity provider, **Then** its database runs 19
   and the suite passes.

---

### User Story 6 - The 18 image is retired (Priority: P6)

As an engineer, I want the 18 image and every reference to it removed once no database uses it, so one
image remains, named for the major it runs.

**Independent Test**: search the repository for the 18 image name: no service, build target, scan or
document outside historical records names it; the guard from Story 1 still holds.

**Acceptance Scenarios**:

1. **Given** all five databases on 19, **When** the retirement change merges, **Then** only the 19 image
   is built and scanned.
2. **Given** a retired 18 volume, **When** the operator decides to delete it, **Then** the runbook says how
   and only after a stated soak period; nothing deletes it automatically.

### Edge Cases

- The change for a stack merges before its volume is pre-seeded: the deploy must fail rather than start an
  empty database (an existing empty volume would come up empty and silently lose state, so the runbook
  orders volume creation and seeding inside one step).
- A dump is truncated: the restore must not start; the dump's completion marker is checked first.
- The 19 image still needs the helper replacement, or upstream has fixed it: the image keeps whichever
  form passes the scan, and the decision is recorded.
- A client does not support 19: that database's story stops before its production move, and the finding
  is recorded on the proposal.
- Local development volumes written by 18: developers get the same new-volume behaviour; the local
  runbook says how to carry data across or start fresh.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The repository MUST provide a PostgreSQL 19 variant of the in-tree image with the same
  hardening as the 18 one, built and scanned in CI by the same gate, while the 18 image remains available.
- **FR-002**: Each in-tree PostgreSQL image's name MUST state the server major it is built from, and a
  guard MUST fail when the name and the base image's major disagree.
- **FR-003**: Merging the image change (Story 1) MUST NOT change any service's image or volume.
- **FR-004**: Each database MUST move in a change scoped to its production stack, mounting a NEW volume
  dedicated to 19 and leaving the 18 volume untouched as its rollback.
- **FR-005**: A stack's production configuration MUST refuse to deploy when its new volume does not exist
  (no automatic creation of an empty volume).
- **FR-006**: For each stack, the runbook MUST give paste-safe operator steps: pre-flight counts, freeze
  writers, dump with completion check, create and pre-seed the new volume from the dump, compare counts,
  merge and redeploy, verify, and rollback.
- **FR-007**: Each stack's procedure MUST be rehearsed locally (dump, restore, count comparison, rollback)
  before its change is marked ready to merge, and the evidence recorded.
- **FR-008**: Local development stacks and CI MUST run the same major as production for each database
  once its stack has moved.
- **FR-009**: Every client of a database MUST be shown to work against 19 before that database's
  production move: the identity provider, the flag service, the trace service, the usage API and the
  assistant's checkpoint driver.
- **FR-010**: When no service uses the 18 image, it MUST be removed from builds, scans, guards and
  current documentation.
- **FR-011**: The dependency bot's approval rule for stateful datastores MUST stay in force; its pending
  PostgreSQL 19 row is closed by this feature, not ticked.

### Key Entities

- **Database image**: the in-tree hardened PostgreSQL image, one per server major while both exist.
- **Data volume**: a database's persistent storage, tied to the server major that wrote it; the 18 volume
  is the rollback for the 19 one.
- **Stack**: the production deployment unit; one merge redeploys one stack.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: All five production databases run 19, each with row counts equal to its pre-move counts.
- **SC-002**: No more than one production stack is unavailable at any time during the upgrade, and each
  stack's outage stays under 15 minutes.
- **SC-003**: Each moved database's rollback restores service on its 18 volume in under 5 minutes,
  rehearsed at least once locally.
- **SC-004**: The image scan gate passes on every image built, with no new allowlist entries.
- **SC-005**: After retirement, zero current configuration files or current documents name the 18 image.

## Assumptions

- The upgrade starts on 19.0 (released 2026-12-10). The 18 line stays supported for years, so any stack's
  move can wait for a later 19 release without harm; the operator chooses the timing of each production
  move, and merging a stack change is that choice.
- The trace store may start fresh on 19 (its organisation, project and keys are re-created from
  configuration, as in feature 081); its dump is the rollback copy only.
- Rehearsals run in the development container against local copies of the stacks; production steps are
  run by the operator, not by CI.
- Deleting the 18 volumes is out of scope: the operator retires them after the soak period.
- Other datastores' majors (MongoDB, Redis, ClickHouse, OpenSearch) and service-to-database assignment are
  out of scope.

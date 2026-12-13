# Feature Specification: Postgres without the vulnerable privilege-drop helper

**Feature Branch**: `119-postgres-su-exec`

**Created**: 2026-12-13

**Status**: Draft

**Input**: User description: "Backlog item #1262: Replace gosu in our postgres images with su-exec so CVE-2025-68121 is fixed, not allowlisted"

## Context

Every PostgreSQL database this project runs uses the official PostgreSQL container image. That image
starts as root and then drops to the database user through a small helper program. The helper is
compiled with an old toolchain release that carries **CVE-2025-68121**, a Critical vulnerability with
a published fix. The image scan blocks on it, so two allowlist entries suppress it, and neither has an
expiry. A suppression with no expiry is never re-examined.

No upstream image fixes it. Measured 2026-12-13 with the scanner version CI pins: the newest Alpine
build (published 2026-12-10) and the newest Debian build ship the same helper, built with the same old
toolchain. The helper's newest release (2026-10-25) is also built with it.

The operator decided (2026-12-13) to stop waiting for upstream: run our own thin variant of the
official image, in which the vulnerable helper is removed and a small, maintained replacement from the
operating system's own package repository does the same job.

The databases involved, and whether they hold production data:

| Database | Development | CI | Production |
| --- | --- | --- | --- |
| Identity provider store (Keycloak) | yes | yes (end-to-end tests) | yes |
| Assistant checkpoint store (agent-db) | yes | no | yes |
| Token usage store (dev-usage), plus its two one-shot setup jobs | yes | yes (integration tier) | yes |
| Trace store (Langfuse) | yes | no | yes |
| Feature flag store (Unleash) | yes | no | yes |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - No database ships the vulnerable helper (Priority: P1)

As the operator, I want every PostgreSQL database in every environment to run an image that does not
contain the vulnerable helper, so the Critical finding is fixed rather than accepted.

**Why this priority**: This is the security outcome. The rest of the feature exists to deliver it
safely.

**Independent Test**: Start each database from the new image, confirm it reaches healthy, and confirm
the vulnerable helper is absent from the image and a scan of the image reports no fixable Critical.

**Acceptance Scenarios**:

1. **Given** the new image, **When** it is scanned with the same scanner and policy that gates other
   images, **Then** no fixable Critical finding is reported and CVE-2025-68121 is absent.
2. **Given** any environment's configuration, **When** every PostgreSQL service in it is listed,
   **Then** each one runs the new image, and none runs the unmodified official image.
3. **Given** a fresh, empty data volume, **When** a database starts on the new image as root (the
   normal path), **Then** it initialises, drops to the database user, and serves connections exactly
   as the official image does.

---

### User Story 2 - Existing data starts unchanged (Priority: P1)

As the operator, I want each existing database to start on the new image over its existing data with
no migration, so moving to the new image risks nothing that is already stored.

**Why this priority**: Five production stores hold data, including the identity provider's. Losing or
rewriting any of it would cost far more than the vulnerability.

**Independent Test**: Create a data volume with the current official image and write known data, stop
it, start the same volume on the new image, and read the data back unchanged.

**Acceptance Scenarios**:

1. **Given** a data volume initialised and written by the current official image, **When** the same
   volume is started on the new image, **Then** the database starts without re-initialising, and every
   row written earlier reads back unchanged.
2. **Given** the new image, **When** its database major version and data directory layout are
   compared with the current image's, **Then** both are identical.
3. **Given** production after the change is deployed, **When** each production stack is checked,
   **Then** every database is healthy on the new image and every application that depends on it
   behaves as before.

---

### User Story 3 - The image is scanned where it is built, and kept current (Priority: P2)

As the operator, I want the new image to go through the same scan gate and allowlist as every other
image, and to receive upstream security updates as it does today, so owning the image does not mean
it quietly falls out of maintenance.

**Why this priority**: An image we build ourselves and nothing scans would be a worse position than
an allowlisted one.

**Independent Test**: Change the image definition in a pull request and observe the scan gate build
and judge it. Confirm the dependency bot proposes base image updates for it.

**Acceptance Scenarios**:

1. **Given** a pull request that changes the image definition, **When** CI runs, **Then** the scan gate
   builds the image and judges it with the existing severity policy and allowlist, and a fixable
   Critical in it fails the required check.
2. **Given** the weekly scheduled sweep, **When** it runs, **Then** it also builds and scans the new
   image.
3. **Given** a newer upstream PostgreSQL release in the same major line, **When** the dependency bot
   runs, **Then** it proposes the update for the new image's base, under the same approval rules that
   apply to PostgreSQL today.
4. **Given** the two allowlist entries for CVE-2025-68121 on PostgreSQL, **When** this feature lands,
   **Then** both are deleted, with a note saying why, so a regression blocks again.

---

### Edge Cases

- **The base image changes the way it starts.** If a future upstream image calls the helper with
  arguments the replacement does not accept, the database must fail to start loudly (in CI, before
  merge), never start silently as root.
- **The replacement is unavailable at build time.** If the package repository is unreachable, the build
  must fail rather than produce an image that still contains the vulnerable helper or no helper at all.
- **The one-shot setup jobs** use the PostgreSQL image only for its client tools. They must keep working
  on the new image.
- **Containers already started as a non-root user** must keep working, because the helper is not
  called on that path.
- **The development container's restricted network** must still be able to build the image.
- **Two observability databases share one image by construction** (a guard test asserts it). They
  must keep sharing exactly one image definition, and remain on the same major line.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The project MUST define one PostgreSQL image variant, derived from the official image at
  a pinned, immutable version, in which the vulnerable helper is absent and a maintained replacement
  performs the same privilege drop under the same name, so the official startup logic runs unchanged.
- **FR-002**: Every PostgreSQL service in every environment's configuration (development, CI and
  production) MUST run that variant. No PostgreSQL service may reference the unmodified official image.
- **FR-003**: The variant MUST keep the official image's database major version, data directory layout,
  database user and identifiers, configuration defaults, and initialisation behaviour, so existing data
  volumes start without migration.
- **FR-004**: The variant MUST be produced from the repository's own definition wherever it runs, with
  no new credential or private registry access required in development, CI or production.
- **FR-005**: The infra-image scan gate MUST build the variant and judge the result with its existing
  scanner version, severity policy and allowlist, both on pull requests that touch infrastructure and
  on the weekly sweep. A fixable Critical in the variant MUST fail the required scan check.
- **FR-006**: The sweep MUST NOT treat the variant's local name as a third-party image to pull, and MUST
  NOT judge the unmodified official base in place of the built variant.
- **FR-007**: The dependency bot MUST continue to propose PostgreSQL base updates for the variant, with
  the existing approval rule for stateful datastore majors applying unchanged.
- **FR-008**: Both CVE-2025-68121 PostgreSQL entries MUST be removed from the infra-image allowlist,
  with a comment recording why.
- **FR-009**: Guard tests that assert facts about the PostgreSQL image pin MUST be updated at their cause,
  so they still fail if the protected property regresses (one shared image for the two observability
  databases, the 18 major line, an immutable base pin).
- **FR-010**: A rehearsal MUST show that a data volume created and written by the current official image
  starts on the variant with its data unchanged, and its result MUST be recorded.
- **FR-011**: After deployment, every production database MUST be confirmed healthy on the variant, and
  the result recorded.
- **FR-012**: The documentation that names the PostgreSQL image (architecture, runbooks and their wiki
  summaries) MUST describe the variant and why it exists.

### Key Entities

- **PostgreSQL image variant**: the project's own definition. It has a pinned upstream base, a removed
  helper and an installed replacement. Every database service uses it.
- **Infra-image allowlist entry**: an accepted finding, keyed to an image and an advisory. Two of these
  are retired by this feature.
- **Production data volume**: the stored data of one database. It must be read unchanged by the variant.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A scan of the variant reports 0 fixable Critical findings, and CVE-2025-68121 does not
  appear.
- **SC-002**: 0 PostgreSQL services in the repository reference the unmodified official image (from 14
  service references today).
- **SC-003**: 0 infra-image allowlist entries remain for CVE-2025-68121 on PostgreSQL (from 2 today).
- **SC-004**: In the rehearsal, 100% of the rows written by the current image read back unchanged on the
  variant, and the database starts without re-initialising.
- **SC-005**: All 5 production databases are healthy on the variant after deployment, and their
  dependent services pass their existing health checks.
- **SC-006**: Every existing CI tier that starts a PostgreSQL database passes on the variant, with no
  new skips.

## Assumptions

- The operating system's package repository for the base image's release carries the replacement
  helper. It does today (version 0.3 in the 3.23 and 3.24 release lines, measured 2026-12-13).
- The production host can reach that package repository when it builds the image. It already pulls
  images from the internet.
- A merge to the main branch redeploys the production stacks, as it does today, so the production
  check (FR-011) happens after merge.
- The official image calls the helper in exactly one place, with the plain form `<user> <command>`,
  which the replacement accepts. Verified on the current image; FR-001 relies on CI to catch a change.
- Bumping the PostgreSQL major version is out of scope. The variant stays on 18.
- Running the databases as a non-root user from the start, which would avoid the helper entirely but
  changes volume ownership behaviour, is out of scope.

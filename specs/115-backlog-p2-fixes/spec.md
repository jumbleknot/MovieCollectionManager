# Feature Specification: Backlog p2 fixes (items #523, #943, #579, #532, #935, #531)

**Feature Branch**: `backlog/p2-batch`

**Created**: 2026-12-10

**Status**: Approved

**Input**: Operator, 2026-12-10: "work on the top 7, grouping in an efficient PR approach, work to green, then merge".
The seventh item, #987, is a measurement recorded in spec 098's research, not a change specified here.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The member is told why a request was refused (Priority: P1) — item #523

Creating a collection whose name is taken shows "Failed to create collection", although the service answered
"A collection with this name already exists." The reason reaches the browser and is thrown away.

**Acceptance Scenarios**:

1. **Given** a refusal carrying a problem description, **Then** the member sees its detail, else its title.
2. **Given** a refusal carrying a recognised sign-in error code, **Then** the existing mapped message is unchanged,
   even if the response also carries a description.
3. **Given** a refusal carrying neither, **Then** the existing fallback is unchanged.
4. **Given** a duplicate collection name, **Then** the home screen banner says the name already exists.

### User Story 2 - The assistant's first message is never lost (Priority: P1) — item #943

A message sent before the assistant has finished connecting is answered by the server, but nothing is shown and no
navigation happens.

**Acceptance Scenarios**:

1. **Given** the assistant is still connecting, **When** the member sends a message, **Then** it is held and sent once
   the connection completes, exactly once, and its reply and any navigation appear.
2. **Given** the assistant is connected, **Then** sending is unchanged.
3. **Given** the connection failed, **Then** sending is unchanged (today's attempt still happens).

### User Story 3 - Mobile agent flows do not gate on the model's choice of route (Priority: P2) — item #579

1. Every mobile flow that waits on a choice the assistant may or may not offer first waits for the turn itself, and
   treats the choice as optional.
2. A new flow that breaks the rule fails a static check, proven by planting one.

### User Story 4 - Leaked E2E collections are caught (Priority: P2) — item #532

1. A web E2E spec that causes collections to exist by any known route without declaring cleanup fails a static check.
2. A new server route that creates collections fails the check until it is added to the list.

### User Story 5 - A cancelled E2E run leaves nothing running (Priority: P1) — item #935

1. Each Playwright container CI starts has a per-run name and is removed when the job ends, however it ends.
2. A run starts by removing any Playwright container older than the longest possible job, and never a younger one.

### User Story 6 - CI failure evidence is readable from the dev container (Priority: P2) — item #531

1. One documented command lists, and fetches one file from, a failed run's Maestro and Playwright evidence.
2. Published evidence is bounded in size and expires with the run's bundle.
3. Nothing published carries a credential: a Playwright trace is reduced to an allow-listed timeline first.

## Requirements *(mandatory)*

- **FR-001**: One shared helper reads problem descriptions (RFC 9457). A recognised error code always wins over it.
- **FR-002**: The collections hooks and the backups hooks use that helper; the backups-only copy is deleted.
- **FR-003**: A message is never dispatched to a placeholder agent while the assistant is connecting.
- **FR-004**: No mobile flow makes a required wait on `selection-options` / `disambiguation-options` in a segment that
  has not first waited for the turn.
- **FR-005**: The ownership check covers direct creation, the collection form, and backup restore, and pins the set
  of server modules that create collections.
- **FR-006**: CI Playwright containers are named, removed on every exit, and swept by age at job start.
- **FR-007**: Evidence publishing never changes a job's outcome, and caps file count, file size and total size.

## Success Criteria *(mandatory)*

- **SC-001**: Creating a duplicate collection shows the service's reason, asserted in the web E2E gate.
- **SC-002**: With the assistant's connection delayed, its first navigation still lands, asserted in the web E2E gate;
  the same test fails on `main`.
- **SC-003**: Each new static check fails on a planted violation.

## Assumptions

- Rendering a problem's detail is safe: mc-service and the BFF write every one themselves, and mc-service's internal
  errors use a fixed sentence (`error_handler.rs`).

<!-- forked-from: .specify/templates/spec-template.md sha256=3945437fc35cd30a5b2bf7beea680337c3516826d3efa5a6b92c4a7eca1ba28e spec-kit=1.4.2 -->
# Feature Specification: Detect a wrong-environment flag token in production

**Feature Branch**: `123-unleash-token-environment`

**Created**: 2026-12-25

**Status**: Draft

**Input**: User description: "Backlog item #1345: Detect a non-production Unleash client token in production (flag changes silently ignored)"

## Context

Feature 122 made runtime feature flags governed: their state lives in the flag service (Unleash), and the BFF,
mc-service and the assistant each read it with one shared client credential. Unleash scopes that credential to a
single environment, and the parts read whichever environment it names.

On 2026-12-24, production's credential was scoped to `development`, the format the local secret generator writes. All
three parts therefore read the development environment, and every change the product owner made in production was
silently ignored: the switch moved, the event log recorded it, and nothing changed for users. Nothing reported the
problem. It was found only because the operator ran a manual kill-switch check (feature 122, T061), and it was fixed by
hand. The flag service's start-up token setting cannot prevent a recurrence, because it applies only to an empty
database (measured).

This feature makes that misconfiguration visible the moment a part starts, so it is caught at deploy time rather than
when someone notices that a switch does nothing.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A wrong-environment credential is reported at start (Priority: P1)

As the operator, when a production part starts with a flag credential that reads an environment other than production,
I see it straight away: the part logs an error that names the environment the credential reads (never the secret),
and its health signal shows the problem, without my having to test a switch.

**Why this priority**: this is the whole defect. A wrong credential today makes every production flag change a silent
no-op, including the assistant's kill switch, which exists for emergencies.

**Independent Test**: start one part in a production configuration with a development-scoped credential, and observe
the error log line and the health signal; start it with a production-scoped credential and observe neither.

**Acceptance Scenarios**:

1. **Given** a part configured to expect the production flag environment, **When** it starts with a credential scoped
   to `development`, **Then** it logs one error-level line naming `development` as the environment the credential
   reads and `production` as the expected one, and the line contains no part of the secret.
2. **Given** the same part and credential, **When** the operator checks its health signal, **Then** the signal shows
   the flag configuration is wrong, as a detail, while the part stays healthy and keeps serving; the post-deploy
   probe prints that detail as a warning and does not fail or roll back the deploy.
3. **Given** a part configured to expect production, **When** it starts with a production-scoped credential, **Then**
   it logs no such error and its health signal shows the flag configuration as correct.
4. **Given** each of the three parts (BFF, mc-service, assistant), **When** scenarios 1 to 3 are run against it,
   **Then** each behaves the same way.

---

### User Story 2 - Local development and CI are unaffected (Priority: P1)

As a developer, my local stack and CI keep using development-scoped credentials, as they do by design, with no new
error, no changed health signal and no new setting to provide.

**Why this priority**: a check that fires in every local and CI run would be ignored, or would break the pipeline.
It must fire only where production is expected.

**Independent Test**: run the existing local stack and the CI integration and end-to-end suites unchanged; no part
logs the new error and every health check passes.

**Acceptance Scenarios**:

1. **Given** a part with no expected flag environment configured (local development, CI), **When** it starts with a
   development-scoped credential, **Then** it performs no check and logs nothing new.
2. **Given** the existing CI suites, **When** they run on this feature's branch, **Then** they pass with no change to
   their configuration.

---

### User Story 3 - The operator knows what to do (Priority: P2)

As the operator, when the signal fires, the runbook's troubleshooting table tells me what it means and points me to
the existing procedure for replacing the credential.

**Why this priority**: the replacement procedure already exists (feature 122); this connects the new signal to it.

**Independent Test**: read the troubleshooting table and follow it from the error line's wording to the replacement
procedure.

**Acceptance Scenarios**:

1. **Given** the new error line or health signal, **When** the operator looks it up in the feature-flags runbook's
   troubleshooting table, **Then** a row quotes its wording and links the token-replacement procedure.

### Edge Cases

- **A credential whose environment cannot be read** (an unexpected format, for example a token from another tool): in
  a production configuration it is reported the same way as a wrong environment, as "cannot tell", never silently
  accepted.
- **No credential at all** in a production configuration: reported with the same error line and health detail, as
  "missing". It is the same silent failure: switches in the flag service do nothing, and every flag uses its declared
  default.
- **A credential scoped to all environments** (`*`): it does not name production, so in a production configuration it
  is reported.
- **The flag service is unreachable at start**: the check does not need it. It reads only the credential's own scope,
  so it gives the same answer whether or not the service is up, and it never delays start-up.
- **The expected environment is set to something other than production** (for example a future staging stack): the
  check compares against whatever is expected, so it works for any named environment.

## Feature Flag Decision

**Does this feature need a flag, and why?** No — operational safeguard for a misconfiguration, with no user-visible change.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Each part that reads flags (BFF, mc-service, assistant) MUST, at start, compare the environment its flag
  credential reads with the environment it is configured to expect, when an expected environment is configured.
- **FR-002**: When they differ, when the credential's environment cannot be determined, or when no credential is
  set, the part MUST log one error-level line that names the credential's environment (or "unknown", or "missing")
  and the expected one, and MUST NOT include any part of the secret.
- **FR-003**: The part's health output MUST carry a detail saying whether its flag configuration matches. A mismatch
  MUST NOT make the part unhealthy or stop it serving: a flag misconfiguration must never take the application down,
  and a failed health check would roll the deploy back to an image without the check, hiding the problem.
- **FR-003a**: The post-deploy probe MUST print a mismatch detail as a visible warning, without failing the deploy.
- **FR-004**: When no expected environment is configured, the part MUST perform no check and change no behaviour.
- **FR-005**: The production deployment configuration of each part MUST declare `production` as the expected flag
  environment; local and CI configurations MUST NOT declare one.
- **FR-006**: The check MUST NOT contact the flag service and MUST NOT delay or block start-up.
- **FR-007**: A wrong credential MUST NOT change how flags are evaluated: the part keeps today's behaviour (it reads
  whatever the credential allows), and only the reporting is new.
- **FR-008**: Each part MUST have tests covering a production-scoped credential (no report), a development-scoped one
  (report), an unreadable one (report as unknown), a missing one (report as missing), and no expected environment (no
  check).
- **FR-009**: The feature-flags runbook's troubleshooting table MUST gain a row quoting the new error line and linking
  the credential-replacement procedure.

### Key Entities

- **Flag credential**: the client token a part uses to read flags. Its environment is part of its non-secret scope.
- **Expected flag environment**: a per-deployment setting naming the environment a part must read. Set in
  production, absent elsewhere.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A production part started with a wrong-environment, unreadable or missing credential reports it within
  its first start-up, in 3 of 3 parts, and keeps serving: mc-service and the assistant before they serve any
  request, the BFF from a self-check within 10 seconds of listening (its server cannot run the check before it listens).
- **SC-002**: Zero new errors and zero changed health results across the local stack and every CI suite.
- **SC-003**: The 2026-12-24 incident, re-enacted (a development-scoped credential in a production configuration), is
  visible to the operator from the deploy's own output (the post-deploy probe's warning) and each part's log, without
  testing a switch.
- **SC-004**: No log line or health output produced by this feature contains any part of a credential's secret
  (checked by test).

## Assumptions

- "Production" is declared, not inferred. No existing setting marks production uniformly: the BFF's production mode
  is also used by CI's containers. A dedicated per-deployment setting is therefore assumed.
- The flag service's credential format names its environment in a fixed, non-secret prefix. Feature 122 measured this
  on the flag-service version in use.
- The assistant, mc-service and BFF each already expose a health signal the deployment tool can read. Where one does
  not, the plan adds the smallest one needed.
- Replacing a wrong credential stays the manual procedure documented by feature 122; this feature detects and does not
  repair.

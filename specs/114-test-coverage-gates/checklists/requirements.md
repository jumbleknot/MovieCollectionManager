# Specification Quality Checklist: Test Coverage Gates

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-08
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

- Validated 2026-12-08 after the clarification session (five questions, all answered; no markers remain).
- Re-validated 2026-12-08 after two author changes: an informational E2E figure for mcm-app, and a scope-by-tier table stated up front under one rule (a tier counts toward the gates when the same commit always executes the same lines). Deterministic integration tiers and golden replay now count toward the gates; movie-assistant's live-model integration tests and the web E2E tier are informational. Functional requirements were renumbered FR-001 to FR-044.
- The feature's subject is the repository's own engineering process, so the spec names MCM's projects, testing tiers, the CI pipeline and pull requests. These are the domain of the feature, not implementation choices. No coverage tool, report format, script or file path is named; the proposal's tool suggestions are recorded under Assumptions for planning.
- Initial floors other than design-system's are now set from the first CI measurement of the gated figure, with the unit-only measurements at commit `73f7173d` as lower bounds (FR-013, FR-014).
- Assumptions to confirm with the author: SC-009's 5 minutes covers coverage collection in existing jobs plus the check, and excludes the duration of a job that runs only because of FR-021; the gated integration tiers and golden replay are assumed deterministic, with FR-004 as the route if one is not.
- Proposal #1207 lists E2E code coverage as out of scope and describes unit-only measurement outside mc-service. The spec records the author's later decisions of 2026-12-08 and is the current statement.

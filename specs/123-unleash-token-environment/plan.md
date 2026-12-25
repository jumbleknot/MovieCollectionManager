<!-- forked-from: .specify/templates/plan-template.md sha256=7e637502d41eccf0ca672496636365691fdca62ef37b27ec07fcb412dbfa90d4 spec-kit=1.4.2 -->
# Implementation Plan: Detect a wrong-environment flag token in production

**Branch**: `123-unleash-token-environment` | **Date**: 2026-12-25 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/123-unleash-token-environment/spec.md`

## Summary

Each part that reads flags (BFF, mc-service, assistant) gains one pure function. It reads only the non-secret
environment segment of `UNLEASH_API_TOKEN` (`<project>:<environment>.<secret>`) and compares it with a new
per-deployment setting, `UNLEASH_EXPECTED_ENVIRONMENT`. The result is one of five statuses:
`not-checked`, `ok`, `wrong-environment`, `unknown` or `missing`.

- **At start**, each part logs one ERROR line for the three bad statuses, naming the token's environment and the
  expected one and never the secret.
- **Health**: each part's health output carries the status as `flagToken`, and stays HTTP 200.
- **Deploys**: the post-deploy probe reads the BFF's new public `GET /bff-api/health` and prints a warning when the
  status is bad. It never fails the deploy.
- **Configuration**: only the three production compose files set `UNLEASH_EXPECTED_ENVIRONMENT=production`. Local and
  CI set nothing, so every check there is `not-checked`.

Flag evaluation is unchanged. See [research.md](research.md) for each decision.

## Feature Flag Decision

**Does this feature need a flag?** No — operational safeguard for a misconfiguration, with no user-visible change.
**Added for risk (not asked for in the spec):** None. The check only logs and reports; it cannot change flag answers,
block start-up or fail a health check, so there is no behaviour to switch off.

## Technical Context

**Language/Version**:
- BFF: TypeScript on Node 26 (Expo Router server output, plus a CommonJS `server.js`)
- mc-service: Rust (edition 2024)
- assistant: Python 3.14

**Primary Dependencies**: no new ones.
- BFF: the existing `@/bff-server/logger` and route helpers.
- mc-service: `tracing` and `axum`.
- assistant: `logging` and FastAPI.

**Storage**: N/A.

**Testing**:
- BFF: Jest unit tests, plus an integration test for the new route against the live dev BFF.
- mc-service: a `cargo test` unit test (the classifier) and an integration test (`/health`).
- assistant: pytest unit tests.
- scripts: a `node --test` guard for the compose files and the probe.

**Target Platform**: Linux containers (Komodo in production; Docker Compose locally and in CI).

**Project Type**: web services, three parts of one system.

**Performance Goals**: the check is a string parse at start and a cached value read per health call.

**Constraints**:
- no network call;
- no start-up delay;
- never logs the secret;
- never changes flag evaluation or the health status code.

**Scale/Scope**: 3 parts, 3 production compose files, 1 probe script, 1 runbook row, 2 API specs.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | How the plan meets it |
|---|---|
| Test-Driven Development | Every part's classifier and health detail is test-first, with RED/GREEN tasks. The BFF route gets an integration test against the real dev BFF. No integration test mocks its dependency (the check has none). |
| Test Type Integrity | The classifier tests are unit tests (pure functions). The health tests that start the real server are integration tests. |
| Logging & Monitoring: sensitive data | Only the environment segment (before the first `.`) is ever logged or returned. A test in each part asserts the secret is absent from the log line and the health body (SC-004). |
| Logging: severity | ERROR for an actionable misconfiguration, logged once at start, never in a loop. |
| Logging: structured | Each part uses its structured logger (BFF `logger`, Rust `tracing` JSON, Python `logging` through the gateway's JSON setup). |
| Error Handling: safe responses | The public BFF route returns only a coarse status word (`ok`, `not-checked` or `misconfigured`), never environment names. The internal parts return the fine status. |
| API-First | `api-specs/mc-service-api.yaml` `/health` gains `flagToken`. A new `api-specs/bff-health-api.yaml` describes `GET /bff-api/health`. Both are written before the code. The assistant gateway has no spec file; its `/health` contract is in [contracts/](contracts/flag-token-check.md). |
| Clean Architecture (mc-service) | The classifier is pure application logic in `application/flag_token.rs`. `api/health.rs` reads the value computed once at start; no adapter is involved. |
| Docker-Native: configuration via environment | `UNLEASH_EXPECTED_ENVIRONMENT` is a plain, non-secret literal in each `compose.prod.yaml`, beside the literal `UNLEASH_URL`. It is not a Komodo Variable. |
| Code Coverage | Each part's changed lines are covered by its unit tier; the route and `/health` changes by integration. |
| Nx task runner | Every test runs through the existing Nx targets. |

**Result**: pass, no violations.

## Project Structure

### Documentation (this feature)

```text
specs/123-unleash-token-environment/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/flag-token-check.md
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
api-specs/
├── bff-health-api.yaml                         # new: GET /bff-api/health
└── mc-service-api.yaml                         # /health gains flagToken

frontend/mcm-app/
├── server.js                                   # after listen: one loopback GET /bff-api/health (logs at start)
├── src/bff-server/flag-token-check.ts          # new: classify(), checkOnce() (memoised, logs once)
├── src/app/bff-api/health+api.ts               # new: public route, coarse status
├── src/bff-server/flag-token-check.test.ts     # new unit tests
├── tests/app/bff-api/health+api.test.ts        # new route unit tests
├── tests/integration/health-route.integration.test.ts  # new, against the dev BFF
└── tests/integration/route-coverage-map.ts     # map the new route

backend/mc-service/
├── src/application/flag_token.rs               # new: FlagTokenStatus + classify(), with unit tests
├── src/application/mod.rs
├── src/config.rs                               # reads UNLEASH_EXPECTED_ENVIRONMENT
├── src/api/health.rs                           # returns flagToken
├── src/api/router.rs                           # passes the start-up status to /health
├── src/main.rs                                 # logs the ERROR line at start
└── tests/integration/health_test.rs            # flagToken present

agents/movie-assistant/
├── src/flag_token.py                           # new: classify(), check_at_start()
├── src/gateway.py                              # logs at start; /health returns flagToken
└── tests/unit/test_flag_token.py               # new

infrastructure-as-code/docker/{bff,mc-service,agents}/compose.prod.yaml   # UNLEASH_EXPECTED_ENVIRONMENT: production
scripts/cd/health-probe.sh                      # reads /bff-api/health, warns, never fails
scripts/__tests__/flag-token-expected-environment.guard.test.mjs  # new guard
docs/runbooks/feature-flags.md                  # troubleshooting row + the new signal
openwiki/runbooks/feature-flags.md              # refreshed (same PR)
```

**Structure Decision**: one module per part, mirroring the per-part flag clients of feature 122. The same five
statuses and the same log wording are used in every part ([data-model.md](data-model.md)), so the runbook row quotes
one line.

## Complexity Tracking

No constitution violations to justify.

# Feature Specification: The agent's Unleash client on unleashclient 7

**Feature Branch**: `115-unleash-client-v7`

**Created**: 2026-12-12

**Status**: Draft

**Input**: User description: "Backlog item #1244: move the agent's Unleash client to unleashclient 7 (api_key instead of an Authorization header), so Renovate's held major bump (#1242) can merge."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The kill switch and flags keep working on unleashclient 7 (Priority: P1)

An operator flips the agent's kill switch (`mcm.agent.kill-switch`) in Unleash, and the assistant stops answering. This must still be true after the agent's Python SDK moves from unleashclient 6.9.1 to 7.0.1.

v7 removed the constructor arguments the agent uses. It no longer accepts `custom_headers`: the token goes in a new `api_key` argument. An `Authorization` header passed to a transport raises `ValueError` unless `api_key` is also set. On today's code the bump makes `UnleashFlags(...)` raise `TypeError: unexpected keyword argument 'custom_headers'`, measured on 2026-12-12. In production (`UNLEASH_URL` set), every assistant run would then fail at the kill-switch check. The unit tests mock `UnleashClient`, so they would stay green.

**Why this priority**: it is the whole feature. Without it the dependency bump breaks the assistant in production.

**Independent Test**: a unit test builds the REAL v7 `UnleashClient` through `UnleashFlags`, with no network.

**Acceptance Scenarios**:

1. **Given** `UNLEASH_URL` and `UNLEASH_API_TOKEN` set, **When** `UnleashFlags` is constructed against the real v7 SDK, **Then** it does not raise, and the client's API key is the token.
2. **Given** `UNLEASH_API_TOKEN` unset, **When** `UnleashFlags` is constructed, **Then** it does not raise and sends no API key. The server refuses the client, and the flags fall back to the environment, as they did before.
3. **Given** the v6-style call (`custom_headers={"Authorization": …}`), **When** the same test runs against v7, **Then** it fails.

---

### User Story 2 - A real toggle in a live Unleash still reaches the agent (Priority: P2)

The integration test `tests/integration/test_unleash_flags.py` toggles the kill switch through the Unleash admin API and waits for the SDK and `assistant_disabled()` to follow. It builds its own client with `refresh_interval`, `custom_headers` and `disable_metrics`, all removed in v7.

**Why this priority**: only a live server proves that the token reaches Unleash in the place v7 expects it.

**Independent Test**: run the test against the local observability Unleash with `MCM_REQUIRE_LIVE_STACK=1`, so that a skip fails.

**Acceptance Scenarios**:

1. **Given** the local Unleash and its generated tokens, **When** the test runs on v7, **Then** it passes with 0 skipped.
2. **Given** the test's old v6 constructor, **When** it runs on v7, **Then** it fails.

---

### User Story 3 - No flag decision changes because `environment` left the constructor (Priority: P3)

v6 put `environment` into every evaluation context. The agent never passed it, so it was always `"default"`. v7 derives it from the API token (`project:environment.secret`), falling back to `"default"`. A strategy constraint on the `environment` context field could therefore evaluate differently.

**Independent Test**: list every flag's strategies through the admin API, and confirm none constrains the `environment` context field.

**Acceptance Scenarios**:

1. **Given** the local Unleash, **When** every flag's strategies are listed, **Then** none has a constraint on `environment`.
2. **Given** production Unleash, **When** the operator does the same after deploy, **Then** none has one, or any found is recorded and corrected.

### Edge Cases

- **A malformed `UNLEASH_URL`**: v7 raises `ValueError` unless the URL is an absolute http(s) URL with a host. The production value `http://unleash-service:4242/api` is valid. A malformed value fails loudly at construction, and does not fail silently.
- **Fallback behaviour**: since 7.0.1, `fallback_function` is called for a flag that fails to evaluate, as well as for an unknown flag. The env fallback is the intended answer in both cases.
- **`initialize_client()`**: it no longer raises when registration fails. The agent never relied on it raising.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: `UnleashFlags` MUST pass the token as `api_key=`, and MUST NOT pass a `custom_headers` or `Authorization` header. When the token is unset or blank, it MUST pass no key.
- **FR-002**: `UnleashFlags` MUST keep the explicit writable `cache_directory`. This is the 2026-07-08 outage regression, and `UNLEASH_CACHE_DIR` still overrides it.
- **FR-003**: A unit test MUST construct the real `UnleashClient` (no class mock), and MUST fail on the v6-style call.
- **FR-004**: The live integration test MUST construct its client with the v7 API: `api_key`, `mode=PollingOptions(interval=…)` and `metrics=MetricsOptions(disabled=True)`. It MUST pass with the live-stack requirement flag set.
- **FR-005**: `agents/movie-assistant` MUST depend on `unleashclient>=7.0.1,<8`, locked at 7.0.1 with yggdrasil-engine 3.0.1. This is the same lock Renovate's #1242 proposes, so Renovate closes #1242 as satisfied.
- **FR-006**: No strategy constraint on the `environment` context field may exist, locally (checked here) or in production (checked by the operator after deploy).

### Key Entities

- **Flag provider**: `UnleashFlags` or `EnvFlags`, chosen by `get_flag_provider(env)`.
- **Kill switch**: `mcm.agent.kill-switch`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The agent's unit, lint, typecheck and integration targets pass on unleashclient 7.0.1. The Unleash integration test runs with 0 skipped under `MCM_REQUIRE_LIVE_STACK=1`.
- **SC-002**: The new real-client test fails on today's code. The failure is recorded in tasks.md.
- **SC-003**: After deploy, toggling the kill switch in production Unleash stops the assistant, and turning it off restores it.

## Assumptions

- The Docker image (`python:3.14-slim`, glibc x86_64) installs yggdrasil-engine 3.0.1 from its `cp310-abi3-manylinux2014_x86_64` wheel. That wheel is in the lock, so no build toolchain is needed.
- Flags are configured in the Unleash UI, not in code. The repository holds no flag definitions to check.
- The provider's lifecycle stays as it is: a client per `get_flag_provider` call. This is out of scope.

# Implementation Plan: The agent's Unleash client on unleashclient 7

**Branch**: `115-unleash-client-v7` | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/115-unleash-client-v7/spec.md`

## Summary

Bump `unleashclient` to 7.0.1 in `agents/movie-assistant`, with the same lock as Renovate's #1242. Move `UnleashFlags` from `custom_headers={"Authorization": token}` to `api_key=token`, and move the live integration test to v7's options objects. A unit test that builds the real client proves the change, and so does the live test with the skip-fails flag. The `environment` change is checked against the local server's flags, and by the operator in production.

## Technical Context

- **Language/Version**: Python 3.14 (image `python:3.14-slim`). mypy targets 3.13.
- **Primary Dependencies**: `unleashclient` 6.9.1 → 7.0.1, `yggdrasil-engine` 2.0.1 → 3.0.1 (transitive).
- **v7 constructor** (read from the installed 7.0.1 source):
  `UnleashClient(url, app_name, *, api_key=None, identity=None, mode=None, metrics=None, …, cache_directory=None, transport=None, …)`.
  - `custom_headers`, `refresh_interval`, `disable_metrics` and `environment` are gone.
  - `mode=PollingOptions(interval=…)` replaces `refresh_interval`, and `metrics=MetricsOptions(disabled=True)` replaces `disable_metrics`.
  - Extra headers belong to a transport (`RequestsTransport(headers=…)`). An `Authorization` header raises `ValueError` there without `api_key`.
  - The context's `environment` is `extract_environment_from_api_key(api_key) or "default"`.
- **Testing**: pytest. The unit tests are network-free. The integration test needs the local observability Unleash (`up-observability`, or just `unleash-service`) and the tokens in `stacks/observability.env`.
- **Target Platform**: the agent gateway container, run non-root.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How |
| --- | --- | --- |
| SDD is not optional | Pass | spec → plan → tasks before any code under `agents/`. |
| AI Assistant: Clarification | Pass | Item #1244's acceptance criteria fix the scope. The user asked on 2026-12-12 to work it to green and merge. |
| Documentation + doc-impact sweep | Pass | The sweep (T001) found no document naming the SDK's constructor. |
| TDD (NON-NEGOTIABLE) | Pass | The real-client unit test is RED on today's `flags.py` (`TypeError`). The live test is RED with its v6 constructor on v7. |
| Test type integrity | Pass | The unit test uses the real SDK class, with only `initialize_client` (network) replaced. The integration test uses a live server. |
| A guard is updated at the cause | Pass | The cache-directory regression tests stay, and still assert the same premise. Their mock-based checks gain the `api_key` and no-`custom_headers` assertions. |
| Security | Pass | The token stays out of logs. v7 sends it as the `Authorization` header itself. The client token is used, never the admin token. |

No violations. **Post-design re-check**: unchanged.

## Project Structure

```text
agents/movie-assistant/
├── pyproject.toml                          # unleashclient>=7.0.1,<8
├── uv.lock                                 # 7.0.1 / yggdrasil-engine 3.0.1
├── src/flags.py                            # api_key=, no custom_headers
└── tests/
    ├── unit/test_flags.py                  # real-client test + kwarg assertions
    └── integration/test_unleash_flags.py   # v7 options objects
```

## Complexity Tracking

None.

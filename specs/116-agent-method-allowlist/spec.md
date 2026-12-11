# Feature Specification: Accept only the CopilotKit methods the app uses (item #1212)

**Feature Branch**: `fix/agent-method-allowlist` | **Created**: 2026-12-11 | **Status**: Approved

**Input**: Operator, 2026-12-11: "yes, file the bug and open the fix PR".

## Problem

`POST /bff-api/agent/run` hosts CopilotKit's single-route runtime, which serves ten methods. One,
`resource/request`, carries a runtime path (`/threads/<id>/messages`) in `params.path`.
`extractThreadId` does not look there, so `enforceAgentThreadOwnership` sees no thread and the runtime
returns another member's conversation to any member who knows its thread id. Measured locally against
`@copilotkit/runtime` 1.87.1 and 1.91.0 (evidence on item #1212).

## Requirements

- **FR-001**: The route MUST accept only `info`, `agent/connect`, `agent/run` and `agent/stop`.
- **FR-002**: Any other method, and a body that names no method, MUST be refused with 403 before the
  run config is resolved, any cost accrues, or the runtime is called.
- **FR-003**: A test MUST show `resource/request` for another member's thread never reaches the
  runtime, and MUST fail without the fix.

## Why these four

They are what the client sends. `trajectory/connect`, `inspector/*` and `resource/request` belong to
CopilotKit features this app does not configure; `transcribe` and `agent/suggest` have no caller here.

## Alternatives rejected

- **Upgrading CopilotKit**: `thread-access.mjs` is identical in 1.87.1 and 1.91.0.
- **`identifyUser`**: the v1 `CopilotRuntime` wrapper passes it on only with `intelligence` configured,
  so it would have no effect.
- **Teaching `extractThreadId` the path form**: closes this method only, not the next one added upstream.

## Success criteria

- **SC-001**: The FR-003 test is red before the fix and green after.
- **SC-002**: The agent `@gate` E2E tier is green.

# Implementation Plan: Accept only the CopilotKit methods the app uses

**Branch**: `fix/agent-method-allowlist` | **Date**: 2026-12-11 | **Spec**: [spec.md](./spec.md)

1. `bff-server/agent-method-allowlist.ts`: `enforceAllowedAgentMethod(bodyText)` throws
   `ForbiddenError` unless the envelope's `method` exactly matches an allowed one.
2. `run+api.ts`: call it right after the POST body is read.
3. Wiki: `openwiki/projects/bff.md`, `openwiki/architecture/agent-layer.md`.

## Risk

A method the client needs but the list omits would break the assistant. The agent `@gate` E2E tier
covers open, run, reconnect and stop.

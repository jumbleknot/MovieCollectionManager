# Implementation Plan: Backlog p2 fixes

**Spec**: [spec.md](./spec.md). One pull request: each change's failure names itself (unit test, named static guard, one
new E2E test per story), per `openwiki/process/pull-request-batching.md`. No new dependency.

- **US1**: `src/utils/errors.ts` gains `problemMessage(error)`: a string `detail`, else `title`, from a body that also
  has a string `type` or numeric `status`. `getErrorMessage` = recognised code → problem → generic. `use-collections`
  uses `problemMessage(err) ?? <its own sentence>`, so its fallbacks stay. `backup-error-message.ts` is deleted.
- **US2**: cause: `useAgent` (CopilotKit 1.87.1) returns a placeholder agent with `isReady: false` until the runtime's
  info call returns, and caches it **per hook call**. `useAssistantRun` sent on its own placeholder while the panel
  rendered a different one. Fix: in `useAssistantRun`, an agent that is not ready counts as unavailable unless the
  connection status is `error`, so the existing queue holds the message and the existing effect flushes it.
- **US3**: `agent-search.yaml`, `agent-add-ownership.yaml`: `_await-turn.yaml`, an optional wait, then a
  `when: visible` block. Guard: `scripts/__tests__/mobile-agent-branch-tolerance.guard.test.mjs` (parses the YAML).
- **US4**: route table in `scripts/__tests__/e2e-collection-ownership.guard.test.mjs`; `cleanupRestoredCollections` in
  `e2e-cleanup.ts` replaces the sweep inlined in `backups.spec.ts`.
- **US5**: `scripts/ci-playwright-container.sh sweep|remove`; both `docker run`s in `app-ci.yml` get `--name`.
- **US6**: `scripts/ci-evidence-files.mjs` publishes files beside the run's existing bundle
  (`<run>--app-e2e` in the evidence package, so retention already covers it). `ci-status.mjs evidence` reads them.
  Security posture: no build-host access; same credential and package as the bundles; traces are never uploaded raw.

**Constitution check**: test-first; no contract, schema, role or logging change. No violation.

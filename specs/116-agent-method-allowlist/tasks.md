# Tasks: Accept only the CopilotKit methods the app uses (item #1212)

**Input**: [spec.md](./spec.md), [plan.md](./plan.md). `APP` = `frontend/mcm-app`.

- [X] T001 **Doc-impact sweep**. Behaviour changed: which methods `/bff-api/agent/run` accepts. Hits
  outside `specs/`: `openwiki/projects/bff.md`, `openwiki/architecture/agent-layer.md`.
- [X] T002 `APP/src/bff-server/unit-tests/agent-method-allowlist.test.ts`. **Verify RED**: 17 of 21
  failed (the first draft; one rate-limit case was later dropped with the behaviour it asserted).
- [X] T003 `APP/src/bff-server/agent-method-allowlist.ts` and its call in `run+api.ts`; update the
  cases in `agent-run-api.test.ts` whose premise changed. **Verify GREEN**: 126 agent tests passed.
- [X] T004 [P] Doc task: `openwiki/projects/bff.md`.
- [X] T005 [P] Doc task: `openwiki/architecture/agent-layer.md`.
- [X] T006 **Close-out re-search** of `resource/request` outside `specs/`.
- [X] T007 Lint, typecheck, `wiki-refresh --stale`.
- [X] T008 **Open the PR** from `fix/agent-method-allowlist`.

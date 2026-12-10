# Tasks: Backlog p2 fixes

**Doc-impact sweep**: T001.

- [X] T001 Doc-impact sweep: `docs/runbooks/{ci-diagnostics,e2e-testing,android-emulator}.md`, and the wiki pages
  `runbooks/{ci-diagnostics,e2e-testing,android-emulator}`, `gotchas/{rfc-9457-problem-details,playwright-testid-mapping}`,
  `projects/expo-app`.

## US1 — the member is told why (item #523)

- [X] T002 Unit tests: `src/utils/unit-tests/errors.test.ts`, `src/hooks/unit-tests/use-collections.test.ts`.
  Verify RED: 13 failures. Verify GREEN: after T003.
- [X] T003 `src/utils/errors.ts`, `use-collections.ts`, `use-backup-jobs.ts`, `use-backup-destinations.ts`; delete
  `backup-error-message.ts`.
- [X] T004 `tests/e2e/web/collections.spec.ts`: the duplicate-name test asserts the reason.

## US2 — the first message is never lost (item #943)

- [X] T005 Unit tests in `src/hooks/use-assistant.test.tsx`. Verify RED: the held-message test fails. GREEN: after T006.
- [X] T006 `src/hooks/use-assistant.tsx`.
- [X] T007 `tests/e2e/web/assistant-navigate.spec.ts`: a message sent while the connection call is held open.

## US3 — mobile flows tolerate the route (item #579)

- [X] T008 Guard `scripts/__tests__/mobile-agent-branch-tolerance.guard.test.mjs`. Verify RED: 5 waits reported.
- [X] T009 `agent-search.yaml`, `agent-add-ownership.yaml` and their sub-flows. Verify GREEN: the guard passes.

## US4 — leaked collections are caught (item #532)

- [X] T010 Extend the ownership guard. Verify RED: `backups.spec.ts` reported for both routes.
- [X] T011 `e2e-cleanup.ts`, `backups.spec.ts`. Verify GREEN: the guard passes.

## US5 — no leaked containers (item #935)

- [X] T012 Confirm the mechanism: SIGKILL to the docker CLI leaves the container running.
- [X] T013 `scripts/__tests__/ci-playwright-container.test.mjs`. Verify RED: the workflow assertion fails.
- [X] T014 `scripts/ci-playwright-container.sh`, `.forgejo/workflows/app-ci.yml`. Verify GREEN.

## US6 — evidence is readable (item #531)

- [X] T015 `scripts/__tests__/ci-evidence-files.test.mjs`, `scripts/ci-evidence-files.mjs`, `ci-status.mjs evidence`,
  the app-ci step, and a separate Playwright output folder for the model tier.

## Close-out

- [ ] T016 Preflight, pull request, CI green, merge, deploy confirmed.

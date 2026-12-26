---
type: Runbook
title: DAST scanning (OWASP ZAP)
description: "Config-as-code dynamic application security testing against the BFF, mc-service and the agent gateway: the baseline-vs-full scan split, the network-attach-not-published-ports design, and the guard that refuses a destructive active scan outside a disposable environment."
resource: docs/runbooks/dast-scanning.md
resource-sha256: 9652078ce5811db4bcabfa78ea02e9cb26e373adfe2680dfe072bc1c0b610b77
tags: [security, dast, zap, ci, runbook]
generated: { by: "openwiki/0.11.0", at: "2026-12-26T14:30:35.063Z" }
timestamp: 2026-12-26T14:37:22.892Z
---

# DAST scanning (OWASP ZAP)

DAST here is config-as-code OSS OWASP ZAP — one Automation Framework scan definition run in two
modes. **Baseline** (spider + passive, non-destructive) is the local default
(`pnpm nx dast infrastructure-as-code`); **full** adds an active scan that sends attack payloads and
is destructive, and is what the CI `dast` job runs against an ephemeral throwaway stack, gating
merges on any un-allowlisted High finding.

Three targets are scanned, all authenticated as the existing non-admin E2E test user:

| Target | Auth style | Active scan |
|---|---|---|
| BFF | session cookie (the `mcm_session_id` session reference — since feature 085 the BFF's only client-held credential, with tokens held server-side) | yes |
| mc-service | bearer JWT minted from Keycloak via ROPC | yes |
| agent gateway | bearer JWT (same ROPC token) | **never** — spider + passive only, because active fuzzing there triggers real, slow, non-deterministic LLM runs |

Auth is not a ZAP "user": two registered HTTP Sender scripts decorate every spidered *and* attacked
request — one attaches the BFF session cookie, one injects the bearer token for the API hosts — and
each reacts to a 401, so the crawl survives the 300s access-token TTL. Keycloak authenticates the
scan but is deliberately not a scan target. The credential chain the scan impersonates is the same
one the app uses — see [Auth chain](../invariants/auth-chain.md).

ZAP runs as a container attached to the shared external `backend-network` and reaches every target
by Compose DNS. No new published host ports are introduced, which satisfies the port-collision
check by construction and is the only way to reach the gateway (it has no host port) — see
[Published-port reservation](../invariants/published-port-reservation.md).

Each run writes three report files: `report.html` (human triage), `report.json` (the gate's input),
and `report-sarif.json` (portable SARIF). The gate, `scripts/check-dast-findings.mjs`, fails only on
an un-allowlisted High finding; Medium/Low/Informational are printed as warnings.

```mermaid
flowchart TD
  T["Targets on backend-network: BFF, mc-service, agent gateway"]
  A["Auth: BFF session cookie; API hosts bearer JWT from Keycloak ROPC"]
  M["Mode: baseline is spider plus passive; full adds active scan on BFF and mc-service only"]
  R["Reports: HTML for triage, JSON for the gate, SARIF for interchange"]
  G["Gate: fail on un-allowlisted High; allowlist suppresses the gate only"]
  T --> A --> M --> R --> G
```

One scan definition: target selection, auth, mode, report set, gate.

## Gotchas

- **The active (destructive) scan refuses to run unless both an explicit opt-in flag is set and the
  target is a disposable environment.** `--mode full` is rejected unless `DAST_ALLOW_ACTIVE=1` is
  set *and* `--target` is a disposable throwaway stack (`local`/`ci`); baseline is always permitted.
  This guard exists specifically to prevent an active scan from ever being pointed at shared or
  production data by mistake.
- **Credentials are reused from existing E2E test secrets, not new secret material** — the scan
  scripts fall back to the `E2E_*` equivalents when DAST-specific env vars are unset, so no new
  credential surface is introduced for this feature. See
  [Secrets management](../invariants/secrets-management.md) for the broader posture this follows.
- **An unreachable target logs a warning and is skipped — it never silently produces a clean-looking
  passing report.** Treat a target-skip warning as "coverage gap," not "all clear." The runner also
  refuses to continue if *no* target is reachable, and fails if the scan produced no `report.json` at
  all (a crashed or OOM-killed scanner must not reach the gate as an empty input). Conversely, if the
  BFF session itself cannot be established, the whole run fails fast rather than quietly falling back
  to an unauthenticated, low-coverage scan: a protected post-auth endpoint must be reachable with the
  fresh session, and that check runs *before* the scan — a post-scan check was a bug, because the scan
  outlives the access-token TTL and stale cookies then fail a scan that was actually authenticated.
- **The CI job scans its own reports for leaked secrets before uploading the artifact.** A test
  password, ROPC client secret, model-provider key, or JWT appearing in a ZAP report fails that step
  before the report ever becomes a downloadable artifact. That check fails *closed*: an unexpectedly
  empty guarded secret, or a missing/empty reports directory, is an error rather than a silent
  "no leaks". Two further controls keep credentials out of the reports in the first place — the
  runner redacts token-shaped values (JWTs, bearer credentials, API keys, `*_token=`/`session_id=`
  pairs) from the generated report files, and the BFF session cookie file is written *outside* the
  reports directory so it is never part of the uploaded artifact.
- **The gate fails only on an un-allowlisted High finding** — Medium/Low findings are warnings, and
  a fully justified allowlist entry suppresses a finding from the *gate* only; it stays visible in the
  generated reports rather than disappearing from view. An allowlist entry needs all four of
  `pluginId`, `uriPattern`, `justification` and `addedBy`; a blank field is a gate error, and the
  suppression is scoped by URL pattern rather than a blanket wildcard.
- **`dast` is path-gated and CI tears both dependent stacks down unconditionally afterward** — a
  docs-only or Komodo-only PR skips the job entirely, and the always-on teardown exists so a stray
  DAST-spun stack can never hold a host port against a later deploy (the same incident class as
  [Published-port reservation](../invariants/published-port-reservation.md)).
- **The agent gateway is in the scan only for spider + passive coverage**, so no real inference is
  triggered; the model-provider key in the CI job exists solely so the gateway can boot. The CI job
  also brings up the agent stack explicitly, otherwise that third target simply would not exist and
  the reachability sweep would skip it.

## Where to go next

- The step-by-step operator procedure (prerequisites, PowerShell/Bash local baseline invocation, the
  exact CI job behavior, and the full target/auth table):
  [docs/runbooks/dast-scanning.md](../../docs/runbooks/dast-scanning.md).
- The triage/allowlist workflow, the report-file contract, and the feature-032 header/CORS
  remediation detail: [security/zap/README.md](../../security/zap/README.md).
- Sibling scans: [SAST scanning](sast-scanning.md) covers source and dependency graphs,
  [Infra image scanning](infra-image-scanning.md) covers pulled third-party images, and this page
  covers the running app exercised over HTTP.
- The CI job/evidence machinery this runbook relies on: [CI diagnostics](ci-diagnostics.md) and
  [CI evidence pipeline](ci-evidence-pipeline.md).

# Quickstart: validating feature 123

Run from the worktree. Exact Nx target names are confirmed in tasks.

## 1. Classifier and health detail, per part (unit tiers)

```bash
pnpm nx test mcm-app --output-style=static -- flag-token-check health+api   # BFF: 5 statuses, secret never logged
cargo test --manifest-path backend/mc-service/Cargo.toml flag_token        # mc-service: 5 statuses
(cd agents/movie-assistant && uv run pytest tests/unit/test_flag_token.py -q) # assistant: 5 statuses, /health detail
```

Expected: every status is covered in each part. A development token with `production` expected gives
`wrong-environment` and one ERROR line naming `development`. No output contains the token's secret part.

## 2. Integration (live)

```bash
cargo test --manifest-path backend/mc-service/Cargo.toml --test health_test           # /health carries flagToken
pnpm nx run mcm-app:test:integration --output-style=static -- tests/integration/health-route.integration.test.ts
```

Expected:
- The dev BFF answers `GET /bff-api/health` with 200, `flagToken: "not-checked"` (no expectation locally) and
  `no-store`.
- mc-service `/health` carries `flagToken`.

## 3. Configuration guard and probe

```bash
node --test scripts/__tests__/flag-token-expected-environment.guard.test.mjs
```

Expected: the three production compose files set `UNLEASH_EXPECTED_ENVIRONMENT: production`, no other compose file
sets it, and the probe warns without failing.

## 4. Re-enact 2026-12-24 locally (SC-003)

Start the mc-service container with `UNLEASH_EXPECTED_ENVIRONMENT=production` and the local development token.
- Expected: one ERROR line `feature flags: client token reads environment 'development' but this deployment expects
  'production'…`, and `/health` 200 with `flagToken: "wrong-environment"`.
- Unset the variable: no line, and `flagToken: "not-checked"`.

## 5. Production, after merge

`cd-deploy`'s probe log shows `probe: flag token ok` on the first deploy, because the production token is now
production-scoped (fixed by hand on 2026-12-24).

# Research: Detect a wrong-environment flag token in production

## R1. How a part knows production is expected

- **Decision**: a new per-deployment setting, `UNLEASH_EXPECTED_ENVIRONMENT`, set as a literal `production` only in
  the three `compose.prod.yaml` files. Unset means `not-checked`.
- **Rationale**: nothing marks production uniformly. The BFF's `NODE_ENV=production` is also how CI builds and runs
  its BFF container, so keying on it would fire in every CI run (spec US2). mc-service and the assistant have no
  production marker at all. An explicit expectation also covers a future named environment (spec edge case).
- **Alternatives**:
  - `NODE_ENV` or an `APP_ENV`: fires in CI, or needs a new global convention across three languages.
  - A Komodo Variable: needs operator setup, and a non-secret literal belongs in the compose file, beside the literal
    `UNLEASH_URL` (feature 122).

## R2. Reading the token's environment without the secret

- **Decision**: parse `^([^:.\s]+):([^:.\s]+)\.(.+)$`. Group 2 is the environment, and only group 2 is ever used.
  - No token: `missing`.
  - No match (a personal `user:…` token, a legacy token): `unknown`.
  - Group 2 equal to the expectation: `ok`.
  - Anything else, including `*`: `wrong-environment`.
- **Rationale**: Unleash 8.4 client tokens are `<project>:<environment>.<secret>`, measured in feature 122. Both the
  generator's `default:development.…` and the UI's `default:production.…` follow it. The prefix is the token's public
  scope, shown in the Unleash UI's Environment column, so naming it is not a secret disclosure.
- **Alternatives**: asking Unleash which environment the token reads (the admin token-info endpoint). That needs the
  network, an admin credential the parts must not hold, and a reachable service at start, against FR-006.

## R3. "At start" in each part

- **mc-service**: `main.rs` computes the status after `Config::from_env()`, logs it, and hands it to the router.
- **Assistant**: `gateway.create_app` beside `flags.start(os.environ)`.
- **BFF**: `server.js` is CommonJS outside the Metro bundle and cannot import bundle modules (its comment, feature
  073). The bundle's `checkOnce()` is memoised and logs on its first call. `server.js` calls `GET /bff-api/health` once
  over loopback right after `listen`, the existing pattern of the backup tick, so the line appears at start. If the
  loopback call fails, it logs a warning and swallows the error.
- **Alternatives**: a duplicate CommonJS classifier in `server.js`, giving two copies of the rule; or checking lazily on
  the first flag read, which may come late or never.

## R4. The health signal (operator decision, 2026-12-25)

- **Decision**: stay HTTP 200 and healthy, and add `flagToken`.
  - mc-service `/health` and the assistant `/health` return the fine status.
  - The new public BFF `GET /bff-api/health` returns a coarse one: `ok`, `not-checked`, or `misconfigured` for the
    three bad statuses.
- **Rationale**: the operator chose "healthy, show detail". A failed health check would roll the deploy back to an
  image without the check, hiding the problem, and would take the application down over a flag setting. The public
  route says only whether there is a problem, not what the environments are; the operator reads the detail in the
  logs (constitution, Safe Error Responses).
- **Alternatives**: unhealthy (rejected by the operator); unhealthy without a rollback (a special case in the probe,
  and a red stack that keeps serving).

## R5. Where the deploy shows it

- **Decision**: `scripts/cd/health-probe.sh` fetches `https://mcm.${BASE_DOMAIN}/bff-api/health` after its existing
  checks pass.
  - A `misconfigured` answer prints `::warning::` with the runbook anchor.
  - An unreachable route or one returning non-JSON prints a warning too.
  - Neither changes the exit code.
- **Rationale**: the probe reaches only public URLs (the issuer and the app). mc-service and the assistant are
  internal. All three parts read one Komodo Variable, `UNLEASH_CLIENT_TOKEN`, so the BFF's answer covers the
  2026-12-24 class of failure (SC-003). Each part's own log and `/health` hold its own detail.
- **Alternatives**: the BFF aggregating the other parts' health (new inter-service calls for a warning); a probe step
  on the host (the CI runner has no host shell).

## R6. Guarding the configuration

- **Decision**: a `node --test` guard asserts:
  - each of the three `compose.prod.yaml` files sets `UNLEASH_EXPECTED_ENVIRONMENT` to `production`;
  - no other compose file under `infrastructure-as-code/docker/` sets it (FR-005);
  - `health-probe.sh` reads `/bff-api/health` and has no `exit 1` on that path.
- **Rationale**: a check that silently stops being configured is the failure this feature exists to prevent.

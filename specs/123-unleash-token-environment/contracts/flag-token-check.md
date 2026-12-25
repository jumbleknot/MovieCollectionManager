# Contract: the flag-token check's outputs

## Health responses (all HTTP 200, status unchanged)

| Part | Endpoint | Reachable from | Body |
|---|---|---|---|
| mc-service | `GET /health` | backend network | `{"status":"ok","flagToken":"<FlagTokenStatus>"}` (`api-specs/mc-service-api.yaml`) |
| assistant gateway | `GET /health` | backend network | `{"status":"ok","flagToken":"<FlagTokenStatus>"}` (no spec file exists for the gateway; this is its contract) |
| BFF | `GET /bff-api/health` (new, public, no auth) | the internet, through the edge | `{"status":"ok","flagToken":"ok" \| "not-checked" \| "misconfigured"}` (`api-specs/bff-health-api.yaml`); `Cache-Control: no-store`; the standard security headers |

`<FlagTokenStatus>` is one of `not-checked`, `ok`, `wrong-environment`, `unknown` or `missing`
([data-model.md](../data-model.md)).

Existing consumers that read only `status`, such as Docker health checks, keep working: the field is additive.

## The post-deploy probe

`scripts/cd/health-probe.sh`, after its issuer and app checks pass, prints exactly one of:
- `probe: flag token ok`, or `probe: flag token not checked` (the latter if production ever stops declaring an
  expectation, which the guard also catches);
- `::warning::flag token misconfigured: … see docs/runbooks/feature-flags.md#the-parts-client-token-must-be-a-production-token`;
- `::warning::flag token status unavailable (…)`, when the route is unreachable or does not answer JSON.

Its exit code is decided by the existing checks alone.

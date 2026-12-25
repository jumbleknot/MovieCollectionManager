#!/usr/bin/env bash
# cd-deploy build-deploy — "Post-deploy health probe (issuer + app health)".
# Extracted for failure-digest coverage (feature 042). Inherits BASE_DOMAIN from the step env.
# Its exit code is preserved by ci-log-step.sh, so `steps.probe.outcome` still drives rollback.
set -euo pipefail
: "${BASE_DOMAIN:?set BASE_DOMAIN var}"
# Komodo needs time to pull + recreate; poll briefly for convergence.
# A Keycloak realm's OIDC issuer is "<base>/realms/<realm>", so the expected value MUST
# include the realm path — comparing to the bare "https://auth.${BASE_DOMAIN}" never matches
# and the probe fails on a perfectly healthy app (2026-07-02: first deploy=true run, app=200
# + issuer resolving every attempt, yet failed 30/30).
expected_iss="https://auth.${BASE_DOMAIN}/realms/grumpyrobot"
# Feature 123: after the issuer + app checks pass, report the BFF's flag-token check (one line).
# A warning only, NEVER an exit code: a failed probe rolls back to an image without the check,
# which would hide a wrong-environment Unleash token instead of surfacing it (spec FR-003a).
report_flag_token() {
  local body status
  body=$(curl -fsS --max-time 10 "https://mcm.${BASE_DOMAIN}/bff-api/health" 2>/dev/null || true)
  status=$(printf '%s' "$body" | grep -o '"flagToken":"[a-z-]*"' | cut -d'"' -f4 || true)
  case "$status" in
    ok) echo "probe: flag token ok" ;;
    not-checked) echo "probe: flag token not checked" ;;
    misconfigured)
      echo "::warning::flag token misconfigured: a part's Unleash client token does not read this" \
        "deployment's environment, so flag changes may not reach it; see the parts' start-up logs and" \
        "docs/runbooks/feature-flags.md#the-parts-client-token-must-be-a-production-token" ;;
    *)
      if [ -z "$body" ]; then
        echo "::warning::flag token status unavailable (GET /bff-api/health did not answer 200)"
      else
        echo "::warning::flag token status unavailable (GET /bff-api/health answered no flagToken)"
      fi ;;
  esac
}
for i in $(seq 1 30); do
  iss=$(curl -fsS "https://auth.${BASE_DOMAIN}/realms/grumpyrobot/.well-known/openid-configuration" \
          | grep -o '"issuer":"[^"]*"' | cut -d'"' -f4 || true)
  app=$(curl -s -o /dev/null -w '%{http_code}' "https://mcm.${BASE_DOMAIN}" || echo 000)
  if [ "$iss" = "$expected_iss" ] && [ "$app" = "200" ]; then
    echo "probe ok (issuer + app health)"
    report_flag_token
    exit 0
  fi
  echo "probe attempt $i: issuer='$iss' app=$app — waiting"; sleep 10
done
echo "::error::post-deploy probe failed"; exit 1

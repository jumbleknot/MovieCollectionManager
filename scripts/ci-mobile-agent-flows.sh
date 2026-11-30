#!/usr/bin/env bash
# Feature 023 — mobile agent E2E flows on the CI emulator.
#
# Kept in a script (not inline in the workflow's android-emulator-runner `script:`) because that
# block is executed LINE-BY-LINE in separate shells, which breaks multi-line constructs like a for
# loop with backslash continuations ("Syntax error: end of file unexpected"). A single
# `bash scripts/ci-mobile-agent-flows.sh` invocation parses normally.
#
# Flows run PER-FILE (the parallel suite trips the per-user rate-limit + ~5-min token expiry —
# CLAUDE.md). CI uses the ANTHROPIC provider (no local Ollama): the enable flow is the -anthropic
# variant and the agent turns run through the anthropic gateway. The Ollama-specific
# `assistant-config-test-connection` flow is intentionally NOT run here (its assertions probe an
# Ollama status row); config-UI behavior is covered by the web suite.
#
# Order (018): gating asserts the no-dock/disabled state on a clean user → enable-anthropic seeds a
# runnable config → the 4 agent flows drive the dock → disable tears down (so the next run starts
# disabled for the gating assertion). cwd is the repo root.
#
# After the agent flows, `admin-settings-access` (a NON-agent nav flow) runs LAST and SPECIALLY:
# it logs in as the seeded mc-admin `e2e-admin-user` (not `e2e-test-user`), so it must first drop the
# persistent e2e-test-user Keycloak SSO session that the agent flows leave in Chrome — see reset_chrome_sso
# below. It rides in this script because this is the single CI mobile emulator runner (reuses the harness).
#
# Env (from the job): E2E_TEST_USER, E2E_TEST_PASSWORD, ANTHROPIC_API_KEY, TMDB_API_KEY. `admin-settings-access`
# reuses E2E_TEST_PASSWORD (the realm seeds e2e-admin-user with ${E2E_TEST_PASSWORD}); its username is
# the fixed public identity `e2e-admin-user`, hardcoded in _login-admin-helper.yaml (not a secret).
set -euo pipefail

# Diagnostic (feature 023 CI mobile-login): capture the emulator logcat so a login
# failure ("Cannot pipe to a closed or destroyed stream" on the BFF) can be diagnosed
# from the CLIENT side. Clear the buffer now; on ANY exit dump it to a persistent path
# on the (non-ephemeral) runner — SSH-readable post-mortem, since this Forgejo's API
# does not expose workflow logs/artifacts. Filtered to RN/JS + networking + crashes.
LOGCAT_OUT="$HOME/ci-mobile-logcat.txt"
adb logcat -c 2>/dev/null || true
dump_logcat() {
  rc=$?
  { echo "=== ci-mobile-agent-flows exit rc=$rc ==="
    echo "=== adb reverse --list ==="; adb reverse --list 2>&1 || true
    echo "=== logcat: ReactNativeJS only (our console.error/logs live here) ==="
    adb logcat -d -v time ReactNativeJS:V '*:S' 2>&1 || true
    echo "=== logcat: OAuth redirect handoff (does mcm-app:// intent ever fire back to the app?) ==="
    adb logcat -d -v time 2>&1 | grep -iE "mcm-app://|native-auth-callback|com.grumpyrobot.mcmapp|ActivityTaskManager.*(VIEW|mcm-app|localhost:8099)|ERR_UNKNOWN_URL_SCHEME|RedirectUriReceiver|webview_shell|net::ERR" 2>&1 || true
    echo "=== logcat: network/auth/login keywords ==="
    adb logcat -d -v time 2>&1 | grep -iE "login|ECONNRESET|ECONNREFUSED|ERR_NETWORK|ECONNABORTED|SocketException|broken pipe|reset by peer|okhttp|timeout|:8082|:8099" 2>&1 || true
  } > "$LOGCAT_OUT" 2>&1 || true
  # Full unfiltered buffer too — the filtered greps above can miss the decisive line.
  adb logcat -d -v time > "$HOME/ci-mobile-logcat-full.txt" 2>&1 || true
  return $rc
}
trap dump_logcat EXIT

# Complete Chrome's First Run Experience ONCE before any login (google_apis_playstore image).
# Chrome's "Welcome to Chrome" FRE otherwise sits on top of the OAuth Custom Tab and hides the
# Keycloak form, so the credential step is skipped and login never completes. Best-effort — the
# helper is fully guarded/optional, so a missing/already-done FRE is a no-op. (feature 023.)
# Complete Chrome's FRE (best-effort). Retried a few times because the "Use without an account"
# button can render as not-yet-visible on the first launch (logcat: visible:false) — a relaunch
# usually settles it. Each attempt is a no-op once FRE is already done.
echo "=== pre-step: complete Chrome FRE ==="
for _ in 1 2 3; do
  maestro test frontend/mcm-app/tests/e2e/mobile/_chrome-skip-fre.yaml && break || true
done

flows=(
  assistant-config-gating
  assistant-config-enable-anthropic
  # 098 US2: the dock + panel stay above the on-screen keyboard (edge-to-edge Android does not resize
  # for the IME). Needs the dock enabled, so it follows enable. It waits only on the user's OWN message
  # (client-rendered), never on a model choice, so it adds no model nondeterminism to this list.
  assistant-keyboard
  agent-search
  agent-card-navigate
  agent-disambiguation
  agent-navigate-movie
  # 040 — navigate-to-collection reliability (US1) + TMDB-add ownership & detail nav (US4).
  # agent-add-ownership needs a unique COLLECTION_NAME per run (create-if-missing), passed via
  # MAESTRO_-prefixed env by maestro-run.sh — never on argv (feature 027).
  agent-navigate-collection
  agent-add-ownership
  assistant-config-disable
)

# Each flow starts with `launchApp clearState: true` and logs in via the real Keycloak SSO Custom
# Tab. That CCT is flaky on a headless emulator (Chrome renderer can crash mid-load — logcat
# "CustomTabActivity app died"), and a crash fails the flow at login BEFORE any server-state change.
# Retry each flow up to 3 attempts so a transient CCT crash / slow form doesn't fail the suite. A
# real (deterministic) failure still fails all attempts and exits non-zero.
run_flow() {
  # Feature 027: secrets go to Maestro via the MAESTRO_-prefixed process env (the wrapper reads them
  # from THIS job env), NOT via `--env <secret>=` on the argv where `ps` would leak them. The job
  # env still supplies E2E_TEST_USER/E2E_TEST_PASSWORD/ANTHROPIC_API_KEY/TMDB_API_KEY.
  # Invoked via `bash` so a checkout that lost the wrapper's execute bit (e.g. authored on Windows)
  # still runs — the file is also committed mode 0755.
  #
  # Non-secret per-flow `--env` pairs are fine on argv (the argv rule is about CREDENTIALS).
  # 040 US4: agent-add-ownership adds via create-if-missing, so it needs a UNIQUE collection per
  # ATTEMPT — a retry against the same name would re-add the same movie, mc-service 409s, and the
  # approval assertion fails for a reason unrelated to the code under test.
  local extra=()
  if [ "$1" = "agent-add-ownership" ]; then
    extra=(--env "COLLECTION_NAME=t040own-$(date +%s)-${RANDOM}")
  fi
  begin_attempt_device_log
  bash scripts/maestro-run.sh "frontend/mcm-app/tests/e2e/mobile/$1.yaml" ${extra[@]+"${extra[@]}"}
}

# Device-side diagnostics on a failed attempt (feature 062) — capture_mobile_diagnostics — and the
# Chrome SSO reset (reset_chrome_sso) live in ci-mobile-lib.sh, shared with ci-mobile-full-flows.sh.
# shellcheck source=scripts/ci-mobile-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/ci-mobile-lib.sh"
prepare_device_log

# Feature 108: one `flow<TAB>result<TAB>attempts` row per flow for app-e2e's outcomes step, in the file the workflow
# names (MCM_OUTCOMES_TSV); unset (every local run), nothing is written. Recorded AFTER a flow's retry loop decides,
# so the flows, the retries and the exit code are exactly as before; a failed write never fails the run.
record_outcome() {
  [ -n "${MCM_OUTCOMES_TSV:-}" ] || return 0
  printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$MCM_OUTCOMES_TSV" 2>/dev/null || true
}

for flow in "${flows[@]}"; do
  echo "=== flow: $flow ==="
  attempt=1; max=3
  until run_flow "$flow"; do
    capture_mobile_diagnostics "$flow" "$attempt"
    if [ "$attempt" -ge "$max" ]; then
      echo "::error::flow $flow failed after $max attempts"
      record_outcome "$flow" FAIL "$attempt"
      exit 1
    fi
    echo "flow $flow failed (attempt $attempt/$max) — retrying"
    attempt=$((attempt + 1))
  done
  record_outcome "$flow" PASS "$attempt"
done

# ── admin-settings-access (040 follow-on, 062 rename) — NON-agent nav flow, run LAST and specially ───
# It logs in as a DIFFERENT user (the seeded mc-admin `e2e-admin-user`) than every agent flow above
# (`e2e-test-user`). Those flows leave a persistent e2e-test-user Keycloak SSO session in Chrome — flows
# 2+ SKIP the credential form and re-auth silently via that session (visible in the CI log). Without
# intervention admin-settings-access would do the same → authenticate as e2e-test-user (mc-user) → the
# Admin sub-navigation entry is correctly gated out → `scrollUntilVisible settings-nav-admin` times out
# and the flow fails. (Feature 062 renamed the flow and the selector; the rationale is unchanged — it
# still logs in as e2e-admin-user, not e2e-test-user.)
# `pm clear com.android.chrome` drops the SSO cookie so Keycloak shows the login form and the admin's
# credentials actually get used. That also resets Chrome's First-Run Experience, so we re-skip the FRE
# right after (and again on each retry, since a prior attempt re-establishes the SSO session) —
# reset_chrome_sso, in ci-mobile-lib.sh.
echo "=== flow: admin-settings-access (fresh Chrome SSO — logs in as the seeded mc-admin) ==="
attempt=1; max=3
reset_chrome_sso
until run_flow admin-settings-access; do
  capture_mobile_diagnostics admin-settings-access "$attempt"
  if [ "$attempt" -ge "$max" ]; then
    echo "::error::flow admin-settings-access failed after $max attempts"
    record_outcome admin-settings-access FAIL "$attempt"
    exit 1
  fi
  echo "flow admin-settings-access failed (attempt $attempt/$max) — retrying"
  attempt=$((attempt + 1))
  reset_chrome_sso
done
record_outcome admin-settings-access PASS "$attempt"

#!/usr/bin/env bash
# Shared helpers for the CI mobile runners — sourced (never executed) by
#   scripts/ci-mobile-agent-flows.sh  (the default agent half: always runs when the mobile half does)
#   scripts/ci-mobile-full-flows.sh   (the OPT-IN full mobile suite: label `mobile-e2e-full` or a
#                                      dispatch with `mobile_suite=full`)
# so both capture device evidence and reset Chrome's SSO session the SAME way. cwd is the repo root.

# ── Device-side diagnostics on a failed attempt (feature 062) ─────────────────────────────────────
#
# WHY THIS EXISTS. A mobile flow that fails on `Assert that id: X is visible` says only that X was
# not found. It cannot say whether the screen crashed, rendered empty, or was never navigated to —
# and the two channels that CAN say are both unreachable from a session:
#
#   * the Maestro debug directory (view hierarchy + screenshots) is uploaded as a Forgejo Actions
#     artifact, and this Forgejo build exposes NO artifacts API — `/api/v1/repos/…/actions/runs/
#     {n}/artifacts` 404s, and the web download needs a browser session cookie. (The failure digest
#     used to report it as "not present" as well, for a second reason — it packed container-logs/
#     from a FLAT listing, so this directory was dropped; fixed under item #241, which also made
#     "captured but not carried" render differently from "not present".)
#   * `adb logcat` holds the ReactNativeJS exception for a JS render error, and the emulator is
#     TERMINATED by the android-emulator-runner action before the workflow's collect-logs step
#     runs — so logcat must be captured HERE, inside the emulator script, or not at all.
#
# Both are copied into `mobile-diagnostics/`, which the collect step folds into `container-logs/`
# — the bundle `node scripts/ci-status.mjs failure --run <id> --full` can actually retrieve.
#
# Measured on run 2043: the settings destination failed 3/3 on native while the whole 165-test web
# tier passed on the same commit, and no channel existed to see what the device was showing.
capture_mobile_diagnostics() {
  # SEPARATE `local` statements, deliberately. Bash expands every assignment word in a single
  # `local` builtin call BEFORE any of the locals exist, so `local a="$1" b="${a}"` interpolates the
  # OUTER `a`, not the one being assigned. Measured on run 2049: the admin flow's capture landed in
  # `mobile-diagnostics/assistant-config-disable-attempt1` — the previous flow's name (the global
  # left behind by the `for flow in …` loop) and the global `attempt`. The evidence was filed under
  # the wrong flow, which is the one thing a diagnostic must never do.
  local flow="$1"
  local attempt="$2"
  local dest="mobile-diagnostics/${flow}-attempt${attempt}"
  mkdir -p "$dest" || return 0
  # ReactNativeJS carries a JS exception; AndroidRuntime carries a native crash. `-d` dumps and
  # exits rather than streaming. Never fail the run on a diagnostic, nor wait for a device that is gone:
  # adb does that for ever, hence the limits.
  timeout 60 adb logcat -d -v time ReactNativeJS:V ReactNative:V AndroidRuntime:E '*:S'     > "$dest/logcat-react.log" 2>&1 || true
  # `Maestro:S` silences Maestro's own on-device driver, which logs "Skipping invisible child" for
  # every node of every hierarchy poll — on run 7296 that was ~1900 of ~1910 lines and the dump
  # reached back barely a second, so the event that failed the flow (Chrome, ActivityManager, the
  # app) had already been overwritten. See begin_attempt_device_log for the other half of the fix.
  timeout 60 adb logcat -d -v time 'Maestro:S' '*:V' > "$dest/logcat-full.log" 2>&1 || true
  # Maestro writes a timestamped directory per flow run under its user.home (job-private on CI:
  # MCM_MAESTRO_HOME, item #1152); take the newest.
  local latest
  latest="$(ls -1dt "${MCM_MAESTRO_HOME:-$HOME}"/.maestro/tests/*/ 2>/dev/null | head -1)"
  [ -n "$latest" ] && cp -r "$latest" "$dest/maestro/" 2>/dev/null || true
  echo "--- captured device diagnostics -> $dest ---"
}

# Give the device log room for ONE whole attempt, and start it empty (item #986).
#
# The emulator's default logcat ring buffer is a few hundred KB, and Maestro's on-device driver fills
# it within seconds while it polls the view hierarchy. Measured on run 7296: both auth-guard attempts'
# `logcat-full.log` began AFTER the failing step had already started — the window in which the OAuth
# Custom Tab ended without a redirect was gone, so the cause could only be narrowed, not named. A
# larger buffer, cleared at the start of every attempt, makes the capture cover exactly that attempt.
# Best-effort, like every diagnostic here: a device that refuses -G still runs the flow.
prepare_device_log() {
  adb logcat -G 16M >/dev/null 2>&1 || echo "--- logcat -G 16M refused; device log keeps its default size ---"
}

begin_attempt_device_log() {
  timeout 30 adb logcat -c >/dev/null 2>&1 || true
}

# Drop Chrome's persistent Keycloak SSO session (and with it the First-Run Experience, which is
# therefore re-skipped right after). Without this, a flow that must log in as a DIFFERENT user than
# the previous flow silently re-authenticates as the previous user via the SSO cookie — see the
# admin-settings-access note in ci-mobile-agent-flows.sh, and the post-admin reset in
# ci-mobile-full-flows.sh.
reset_chrome_sso() {
  echo "--- reset Chrome SSO (pm clear com.android.chrome) + re-skip FRE ---"
  adb shell pm clear com.android.chrome >/dev/null 2>&1 || true
  for _ in 1 2 3; do
    maestro test frontend/mcm-app/tests/e2e/mobile/_chrome-skip-fre.yaml && break || true
  done
}

# ── Recovery between attempts (item #1385) ────────────────────────────────────────────────────────
#
# Maestro records each running session in ~/.maestro/sessions and takes a record whose heartbeat is under 21 s old
# for a live one: it then connects to that session's driver instead of starting its own. It registers the hook that
# deletes its record only AFTER its driver has started (MaestroSessionManager.newSession, 2.14.0), so a Maestro that
# dies while starting the driver leaves a fresh record behind. Measured on main f9e3e7a1, app-ci run 12939: a start
# that hung was killed at the attempt limit, and the five attempts in the next 15 s, three of them a gate flow's, each
# failed on "Connection refused" without running a step. Nothing else runs Maestro under this home, so before an
# attempt every record is a leftover.
forget_maestro_sessions() {
  rm -f "${MCM_MAESTRO_HOME:-$HOME}/.maestro/sessions"
}

device_answers() {
  [ "$(timeout 20 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]
}

# After an attempt was killed at its limit, and after its diagnostics were captured: make sure the device answers,
# remove the driver the killed Maestro left on it (the next attempt installs its own), and put back any app port
# that was lost. Returns 1 when the device cannot be recovered. It never kills processes by name: the CI host is
# shared, and `timeout` has already ended the attempt's own process group.
reset_maestro_after_timeout() {
  echo "--- reset Maestro after a timed-out attempt ---"
  local try port pkg
  for try in 1 2 3; do
    device_answers && break
    echo "device does not answer (check $try/3) — adb reconnect"
    timeout 30 adb reconnect >/dev/null 2>&1 || true
    sleep "${MCM_DEVICE_RETRY_SECONDS:-10}"
  done
  device_answers || return 1
  for pkg in dev.mobile.maestro dev.mobile.maestro.test; do
    timeout 30 adb shell am force-stop "$pkg" >/dev/null 2>&1 || true
    timeout 60 adb uninstall "$pkg" >/dev/null 2>&1 || true
  done
  # The app reaches the BFF and Keycloak through these; app-ci.yml sets them before the flows.
  for port in 8082 8099; do
    timeout 20 adb reverse --list 2>/dev/null | grep -q "tcp:$port tcp:$port" && continue
    timeout 20 adb reverse "tcp:$port" "tcp:$port" >/dev/null || return 1
  done
  echo "--- device answers, leftover driver removed, app ports in place ---"
}

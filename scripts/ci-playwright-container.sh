#!/usr/bin/env bash
# app-e2e — make sure no Playwright container outlives the run that started it (item #935).
#
# app-e2e runs ON the ci host. `docker run --rm` removes its container when the CONTAINER exits; when
# the job is cancelled the runner kills the docker CLI instead, the daemon keeps the container, and
# its eight browsers go on loading the host for hours. Reproduced 2026-12-10: SIGKILL the CLI and the
# container stays up; SIGTERM does the same when PID 1 in the container ignores it.
#
#   remove  — (if: always()) force-remove every Playwright container THIS run named
#   sweep   — (job start) the same, plus any Playwright container older than MAX_AGE_MIN. Covers a
#             leak whose own run never reached its `remove` (host reboot, runner killed).
#
# Containers are named mcm-web-e2e-<run id>-<tier>; scripts/__tests__/ci-playwright-container.test.mjs
# pins that against app-ci.yml. MAX_AGE_MIN exceeds the longest app-e2e timeout (110 min) so a
# concurrent run's live container is never removed. Cleanup must not change a job's outcome, so both
# commands exit 0; only a bad invocation exits 2.
set -euo pipefail

MAX_AGE_MIN=180
IMAGE_PREFIX='mcr.microsoft.com/playwright:'

usage() { echo "usage: GITHUB_RUN_ID=<id> $0 remove|sweep" >&2; exit 2; }
[ "$#" -eq 1 ] || usage
case "$1" in remove | sweep) ;; *) usage ;; esac
# Digits only: it is spliced into a docker name filter, where an empty value would match every run.
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]] || usage

rm_container() {
  if docker rm -f "$1" >/dev/null 2>&1; then
    echo "playwright-container: removed $2"
  else
    echo "playwright-container: could not remove $2"
  fi
}

while read -r name; do
  [ -n "$name" ] && rm_container "$name" "$name (this run)"
done < <(docker ps -a --filter "name=^mcm-web-e2e-${GITHUB_RUN_ID}-" --format '{{.Names}}' || true)

if [ "$1" = sweep ]; then
  now=$(date +%s)
  while read -r id image name; do
    [[ "$image" == "$IMAGE_PREFIX"* ]] || continue
    created=$(docker inspect -f '{{.Created}}' "$id" 2>/dev/null) || continue
    epoch=$(date -d "$created" +%s 2>/dev/null) || continue
    age=$(((now - epoch) / 60))
    if [ "$age" -ge "$MAX_AGE_MIN" ]; then rm_container "$id" "$name (${age} min old)"; fi
  done < <(docker ps -a --format '{{.ID}} {{.Image}} {{.Names}}' || true)
fi
exit 0

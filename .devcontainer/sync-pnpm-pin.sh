#!/usr/bin/env bash
# sync-pnpm-pin.sh — keep the dev container's pnpm at the root package.json `packageManager` pin.
#
# The image bakes pnpm at the pin it was BUILT with (scripts/install-pnpm.sh in toolchain.Dockerfile).
# A Renovate pnpm bump publishes a new image, but a running container keeps the old pnpm until someone
# re-pins MCM_DEVCONTAINER_IMAGE and recreates it. Inside the workspace pnpm self-switches to the pin,
# so the drift only shows OUTSIDE it: nested workspaces that declare no packageManager
# (tools/openwiki-generator, the sast audit) run the stale pnpm, and check-pnpm-version's
# "installed pnpm is the root pin" test fails. That happened for a week after the 2026-11-20 bump.
#
# This re-installs pnpm through scripts/install-pnpm.sh (the one provisioning path, which verifies
# the result) whenever the pnpm on PATH differs from the pin. It runs from postStartCommand in both
# devcontainer configs. Run it by hand after pulling a pnpm bump into a container that is still up:
#
#     bash .devcontainer/sync-pnpm-pin.sh
#
# It never blocks container start: every failure is a warning and the exit status is 0.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="${ROOT}/package.json"

want=$(node -p "((require(process.argv[1]).packageManager ?? '').replace(/^pnpm@/, '').split('+')[0])" "$MANIFEST" 2>/dev/null) || want=''
if [ -z "$want" ]; then
  echo "sync-pnpm-pin: WARN could not read packageManager from ${MANIFEST}; leaving pnpm as is" >&2
  exit 0
fi

# Probe from an empty directory: inside the repository pnpm switches to the pin and would print it
# whatever is installed (the same rule as install-pnpm.sh and check-pnpm-version.mjs).
probe=$(mktemp -d)
got=$(cd "$probe" && pnpm --version 2>/dev/null | tail -n 1) || got=''
rmdir "$probe"

if [ "$got" = "$want" ]; then
  echo "sync-pnpm-pin: pnpm ${got} matches packageManager"
  exit 0
fi

echo "sync-pnpm-pin: pnpm on PATH is ${got:-absent}, packageManager pins ${want}; reinstalling"
# npm's global prefix is root-owned in the image, so the install runs as root (coder has NOPASSWD sudo).
if sudo sh "${ROOT}/scripts/install-pnpm.sh" "$MANIFEST"; then
  exit 0
fi
echo "sync-pnpm-pin: WARN reinstall failed; pnpm stays at ${got:-absent}. Re-run this script, or re-pin the image." >&2
exit 0

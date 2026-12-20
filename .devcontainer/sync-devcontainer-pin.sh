#!/usr/bin/env bash
# sync-devcontainer-pin.sh — re-pin your gitignored MCM_DEVCONTAINER_IMAGE to the committed,
# reviewed dev-container digest (item #1308).
#
# .devcontainer/devcontainer-image.digest holds the `mcm-devcontainer` index digest everyone should
# run. registry-retention protects it (and its previous 5 versions); a local pin that does NOT match
# it is unprotected and the Sunday retention run deletes it once it is older than 21 days.
#
# Run on the machine that runs `devcontainer up` (the sandbox VM shell, not the container):
#
#     bash .devcontainer/sync-devcontainer-pin.sh            # rewrite the digest, keep host/namespace
#     bash .devcontainer/sync-devcontainer-pin.sh --check    # compare only; exit 1 when they differ
#
# Options: --env-file <path> (default ~/.mcm-sandbox-env), --digest-file <path> (default: the
# committed file next to this script).
#
# It only ever substitutes the 64-hex digest inside the existing `MCM_DEVCONTAINER_IMAGE=` line, so
# the forge host, the namespace and the quoting stay as they were, and the host never comes from git.
# It REFUSES (exit 2) a pin that is not digest-pinned — the ref is never guessed — and a committed
# file that is not exactly one `sha256:<64 hex>` line. A backup is written to <env-file>.bak.
#
# Exit: 0 pin matches (or was rewritten) · 1 --check found a difference · 2 refused / bad input.

set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${HOME}/.mcm-sandbox-env"
DIGEST_FILE="${HERE}/devcontainer-image.digest"
CHECK=0

while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK=1; shift ;;
    --env-file) [ $# -ge 2 ] || { echo "sync-devcontainer-pin: --env-file needs a path" >&2; exit 2; }; ENV_FILE="$2"; shift 2 ;;
    --digest-file) [ $# -ge 2 ] || { echo "sync-devcontainer-pin: --digest-file needs a path" >&2; exit 2; }; DIGEST_FILE="$2"; shift 2 ;;
    -h|--help) sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "sync-devcontainer-pin: unknown argument '$1' (see --help)" >&2; exit 2 ;;
  esac
done

# The committed digest: exactly one non-comment, non-blank line, `sha256:<64 hex>` (the same rule
# scripts/registry-retention.mjs applies, so a file one accepts the other accepts).
[ -f "$DIGEST_FILE" ] || { echo "sync-devcontainer-pin: REFUSED — no committed digest at $DIGEST_FILE" >&2; exit 2; }
lines=$(grep -v -E '^[[:space:]]*(#|$)' "$DIGEST_FILE" | wc -l | tr -d '[:space:]')
want=$(grep -v -E '^[[:space:]]*(#|$)' "$DIGEST_FILE" | tr -d '[:space:]')
if [ "$lines" != 1 ] || ! printf '%s' "$want" | grep -qxE 'sha256:[0-9a-f]{64}'; then
  echo "sync-devcontainer-pin: REFUSED — $DIGEST_FILE must hold exactly one line 'sha256:<64 hex>'" >&2
  exit 2
fi

[ -f "$ENV_FILE" ] || { echo "sync-devcontainer-pin: REFUSED — no $ENV_FILE (create your pin first: docs/runbooks/devcontainer-sandbox.md)" >&2; exit 2; }
current=$(grep -m1 '^MCM_DEVCONTAINER_IMAGE=' "$ENV_FILE" | cut -d= -f2- | tr -d "\"'")
if [ -z "$current" ]; then
  echo "sync-devcontainer-pin: REFUSED — $ENV_FILE has no MCM_DEVCONTAINER_IMAGE= line" >&2
  exit 2
fi
if ! printf '%s' "$current" | grep -qE '@sha256:[0-9a-f]{64}$'; then
  echo "sync-devcontainer-pin: REFUSED — the current pin is not digest-pinned ($current); set it by hand once, then re-run" >&2
  exit 2
fi

have="sha256:${current##*@sha256:}"
if [ "$have" = "$want" ]; then
  echo "sync-devcontainer-pin: PIN OK — $ENV_FILE matches the committed digest ($want)"
  exit 0
fi
if [ "$CHECK" = 1 ]; then
  echo "sync-devcontainer-pin: PIN DIFFERS — local $have, committed $want. Run without --check to re-pin." >&2
  exit 1
fi

cp "$ENV_FILE" "${ENV_FILE}.bak"
hex="${want#sha256:}"
sed -i "/^MCM_DEVCONTAINER_IMAGE=/s|@sha256:[0-9a-f]\{64\}|@sha256:${hex}|" "$ENV_FILE"
after=$(grep -m1 '^MCM_DEVCONTAINER_IMAGE=' "$ENV_FILE" | cut -d= -f2- | tr -d "\"'")
case "$after" in
  *"@${want}") ;;
  *) cp "${ENV_FILE}.bak" "$ENV_FILE"
     echo "sync-devcontainer-pin: REFUSED — the rewrite did not take; $ENV_FILE restored from the backup" >&2
     exit 2 ;;
esac

cat <<EOF
sync-devcontainer-pin: RE-PINNED — $have -> $want (backup: ${ENV_FILE}.bak)
Next, in THIS shell (set -a is load-bearing: the file has no 'export'):
  docker pull "$after"
  set -a; . "$ENV_FILE"; set +a
  devcontainer up --workspace-folder /workspaces/mcm \\
    --config /workspaces/mcm/.devcontainer/sandbox/devcontainer.json --remove-existing-container
EOF
exit 0

#!/usr/bin/env bash
# Install the PINNED PowerShell release for CI, from its GitHub release assets (feature 108; user decision 2026-11-29).
#
#   bash scripts/ci-install-pwsh.sh <dir>
#
# WHY CI NEEDS IT. scripts/__tests__/feature-numbering.test.mjs runs Spec Kit's real branch scripts, the bash AND the
# PowerShell form, and a missing pwsh FAILS that test rather than skipping it. guardrails' `ubuntu-latest` image has
# no pwsh (measured on PR #1167, run 8772: `pwsh could not be started (ENOENT)`). The dev container bakes the same
# version (.devcontainer/toolchain.Dockerfile ARG POWERSHELL_VERSION); a test holds the two equal. Pattern: BELAY's
# install-pwsh.mjs (cdaf325), written in MCM's installer form (scripts/ci-install-trivy.sh).
#
# THE PIN LIVES IN THIS FILE: the version and the tarball's sha256, taken 2026-11-29 from the release's
# hashes.sha256 AND checked against the downloaded bytes. At run time the tarball must match the sha256 committed
# HERE, and the release's own hashes.sha256 must agree too — two independent sources, so a compromised release (whose
# attacker controls both its files) is refused. Renovate moves PWSH_VERSION alone; PWSH_SHA256_FOR names the version
# the checksum was taken for, so a bump arrives RED until `node scripts/refresh-pinned-sha256.mjs --write` follows.
#
# NOT ONE BINARY: the tarball is a folder of ~760 files (BELAY measured), unpacked whole into <dir>; the workflow puts
# <dir> on the PATH. The installed pwsh must report the pinned version, so "the step passed" means "this version is
# on PATH". DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1 lets it start without libicu, which the CI image may lack; the
# workflow exports it for the steps after this one too.
#
# Test seams (scripts/__tests__/ci-install-pwsh.test.mjs runs a copy offline against file://, its pin lines
# rewritten; there is deliberately NO environment override for the pin):
#   MCM_PWSH_BASE_URL     release-asset base, default https://github.com/PowerShell/PowerShell/releases/download
#   MCM_PWSH_RETRY_DELAY  seconds between curl retries, default 5
set -euo pipefail

PWSH_VERSION=v7.6.5
PWSH_SHA256_FOR=v7.6.5
PWSH_SHA256_LINUX_X64=b34ab3b19acac1d3d4d0d3cfdb02acf62f457b0b6a962ff008132033f7566844

die() { echo "ci-install-pwsh: $*" >&2; exit 1; }
[ "$#" -eq 1 ] || { echo "usage: $0 <dir>   (the version pin lives in this file)" >&2; exit 2; }

DEST=$1
TAG=$PWSH_VERSION
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "PWSH_VERSION '$TAG' is not a vX.Y.Z tag"
VERSION=${TAG#v}
[ "$PWSH_SHA256_FOR" = "$PWSH_VERSION" ] ||
  die "PWSH_VERSION is $PWSH_VERSION but PWSH_SHA256_LINUX_X64 was taken for $PWSH_SHA256_FOR — run: node scripts/refresh-pinned-sha256.mjs --write"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) die "no pinned PowerShell asset for $(uname -s)-$(uname -m) (only linux-x64 is pinned)" ;;
esac
if [ -e "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null)" ]; then
  die "$DEST is not empty: refusing to mix this install with another"
fi

BASE=${MCM_PWSH_BASE_URL:-https://github.com/PowerShell/PowerShell/releases/download}
DELAY=${MCM_PWSH_RETRY_DELAY:-5}
ASSET="powershell-${VERSION}-linux-x64.tar.gz"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fetch() {
  curl -fsSL --retry 3 --retry-all-errors --retry-delay "$DELAY" -o "$2" "$1" 2>"$work/curl.err" ||
    die "download failed: $1 ($(tr '\n' ' ' <"$work/curl.err"))"
}
fetch "$BASE/$TAG/$ASSET" "$work/$ASSET"
fetch "$BASE/$TAG/hashes.sha256" "$work/hashes.sha256"

actual=$(sha256sum "$work/$ASSET" | cut -d' ' -f1)
[ "$actual" = "$PWSH_SHA256_LINUX_X64" ] ||
  die "$ASSET: sha256 $actual does not match the pinned $PWSH_SHA256_LINUX_X64 — refusing to install it"
# The release's hashes.sha256 is UTF-16LE with CRLF lines (measured 2026-11-29): `<sha256> *<asset>`.
publisher=$(node -e '
  const [file, asset] = process.argv.slice(1);
  const b = require("fs").readFileSync(file);
  const t = b[0] === 0xff && b[1] === 0xfe ? b.toString("utf16le") : b.toString("utf8");
  const line = t.split(/\r?\n/).map((l) => l.trim()).find((l) => /^[0-9a-fA-F]{64}\s/.test(l) && l.replace(/^\S+\s+\*?/, "") === asset);
  process.stdout.write(line ? line.split(/\s+/)[0].toLowerCase() : "");
' "$work/hashes.sha256" "$ASSET")
[ "$publisher" = "$actual" ] ||
  die "$ASSET: the release's hashes.sha256 says '${publisher:-nothing}', not the pinned $actual — refusing to install it"
echo "ci-install-pwsh: sha256 verified for $ASSET (pinned, and matching the release's hashes.sha256)"

mkdir -p "$DEST"
tar -xzf "$work/$ASSET" -C "$DEST" || die "the tarball did not unpack into $DEST"
[ -f "$DEST/pwsh" ] || die "the tarball has no pwsh at its top level ($DEST/pwsh)"
chmod +x "$DEST/pwsh"
got=$(DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1 "$DEST/pwsh" --version 2>&1 | sed -n 's/^PowerShell \([^ ]*\).*/\1/p' | head -n 1)
[ "$got" = "$VERSION" ] || die "installed $DEST/pwsh reports version '${got:-<none>}', expected $VERSION"
echo "ci-install-pwsh: installed PowerShell $VERSION at $DEST/pwsh"

#!/usr/bin/env bash
# Install cargo-llvm-cov (feature 114, research R2/R5) from a sha256-verified release binary, plus the
# `llvm-tools-preview` component of the repository's pinned toolchain (rust-toolchain.toml). The ONE
# installer for every CI job that measures mc-service: app-ci's mc-service-checks (unit) and the
# rust:1-bookworm container that runs the integration guard (mc-service-checks-integration, app-e2e).
#
#   bash scripts/ci-install-cargo-llvm-cov.sh     (run from the repository root)
#
# The static musl build runs on both the ubuntu runner and Debian bookworm. The pin is a
# (version, sha256) PAIR, and the sha256 names the version it was taken for, as in
# ci-install-rustup.sh: moving the version alone fails here, naming where to read the new sha256.
# The sha256 is the one GitHub publishes for the release asset (the release API's `digest`).
#
# Test seams: MCM_LLVM_COV_BASE_URL (default the GitHub release download URL), MCM_RUST_RETRY_DELAY.
set -euo pipefail

CARGO_LLVM_COV_VERSION=0.9.2
CARGO_LLVM_COV_SHA256_FOR=0.9.2
CARGO_LLVM_COV_SHA256=8d863ab2df1fb53d4f41052b3fa4627ac003d00c46a6388ce037d17472c504ef

die() { echo "ci-install-cargo-llvm-cov: $*" >&2; exit 1; }
[ "$#" -eq 0 ] || { echo "usage: $0   (no arguments; the pin lives in this file)" >&2; exit 2; }

ASSET=cargo-llvm-cov-x86_64-unknown-linux-musl.tar.gz
[ "$CARGO_LLVM_COV_SHA256_FOR" = "$CARGO_LLVM_COV_VERSION" ] ||
  die "CARGO_LLVM_COV_VERSION is $CARGO_LLVM_COV_VERSION but the sha256 was taken for $CARGO_LLVM_COV_SHA256_FOR — read the new one from the release's $ASSET digest"
[ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || die "pinned for Linux-x86_64 only"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
URL="${MCM_LLVM_COV_BASE_URL:-https://github.com/taiki-e/cargo-llvm-cov/releases/download}/v$CARGO_LLVM_COV_VERSION/$ASSET"
rc=0
curl -fsSL --proto '=https,file' --retry 3 --retry-all-errors --retry-delay "${MCM_RUST_RETRY_DELAY:-5}" \
  --connect-timeout 20 -o "$WORK/$ASSET" "$URL" || rc=$?
[ "$rc" -eq 0 ] || die "download failed (curl exit $rc, after retries): $URL"
printf '%s  %s\n' "$CARGO_LLVM_COV_SHA256" "$WORK/$ASSET" | sha256sum -c --status - ||
  die "checksum mismatch for $ASSET (expected $CARGO_LLVM_COV_SHA256, got $(sha256sum "$WORK/$ASSET" | cut -d' ' -f1))"
echo "ci-install-cargo-llvm-cov: sha256 verified for $ASSET v$CARGO_LLVM_COV_VERSION"

BIN_DIR="${CARGO_HOME:-$HOME/.cargo}/bin"
mkdir -p "$BIN_DIR"
tar -xzf "$WORK/$ASSET" -C "$BIN_DIR" cargo-llvm-cov
# Inside the repository, so rustup resolves rust-toolchain.toml's channel (installing it if needed).
rustup component add llvm-tools-preview
cargo llvm-cov --version

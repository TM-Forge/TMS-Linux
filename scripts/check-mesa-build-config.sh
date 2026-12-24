#!/usr/bin/env bash
# Verify the fetched Mesa runtime matches Mesa-Build's current version config.
set -euo pipefail

RUNTIME_DIR="${1:?usage: check-mesa-build-config.sh RUNTIME_DIR MESA_BUILD_CONF}"
CONFIG_FILE="${2:?usage: check-mesa-build-config.sh RUNTIME_DIR MESA_BUILD_CONF}"

die() { printf 'TMS Mesa-Build config check: %s\n' "$*" >&2; exit 1; }

[[ -d "$RUNTIME_DIR" ]] || die "runtime directory not found: $RUNTIME_DIR"
[[ -r "$CONFIG_FILE" ]] || die "mesa-build.conf not found: $CONFIG_FILE"

# shellcheck disable=SC1090
source "$CONFIG_FILE"
[[ -n "${MESA_TAG:-}" ]] || die "MESA_TAG is missing in $CONFIG_FILE"

MANIFEST="$RUNTIME_DIR/mesa/manifest.json"
[[ -r "$MANIFEST" ]] || die "bundled Mesa manifest not found: $MANIFEST"
actual_tag="$(sed -nE 's/.*"tag"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$MANIFEST" | head -n1)"
actual_version="$(sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$MANIFEST" | head -n1)"
actual_commit="$(sed -nE 's/.*"commit"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$MANIFEST" | head -n1)"
[[ -n "$actual_tag" ]] || die "Mesa manifest has no tag: $MANIFEST"
[[ "$actual_tag" == "$MESA_TAG" ]] ||
  die "Mesa-Build config expects $MESA_TAG, but the fetched runtime has $actual_tag; build and publish the configured Mesa-Build version first"

printf 'Mesa-Build config matches runtime: %s (version %s, commit %s)\n' \
  "$actual_tag" "${actual_version:-unknown}" "${actual_commit:-unknown}"

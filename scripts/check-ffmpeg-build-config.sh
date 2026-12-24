#!/usr/bin/env bash
# Verify the fetched FFmpeg runtime matches FFmpeg-Build's current version config.
set -euo pipefail

RUNTIME_DIR="${1:?usage: check-ffmpeg-build-config.sh RUNTIME_DIR FFMPEG_BUILD_CONF}"
CONFIG_FILE="${2:?usage: check-ffmpeg-build-config.sh RUNTIME_DIR FFMPEG_BUILD_CONF}"

die() { printf 'TMS FFmpeg-Build config check: %s\n' "$*" >&2; exit 1; }

[[ -d "$RUNTIME_DIR" ]] || die "runtime directory not found: $RUNTIME_DIR"
[[ -r "$CONFIG_FILE" ]] || die "ffmpeg-build.conf not found: $CONFIG_FILE"

# shellcheck disable=SC1090
source "$CONFIG_FILE"
[[ -n "${FFMPEG_TAG:-}" ]] || die "FFMPEG_TAG is missing in $CONFIG_FILE"
[[ -n "${LIBVA_VERSION:-}" ]] || die "LIBVA_VERSION is missing in $CONFIG_FILE"

MANIFEST="$RUNTIME_DIR/ffmpeg/media-stack-versions.txt"
[[ -r "$MANIFEST" ]] || die "bundled FFmpeg manifest not found: $MANIFEST"

actual_tag="$(sed -nE 's/^FFmpeg: FFmpeg\/FFmpeg (n?[0-9]+(\.[0-9]+){1,2}) \(([0-9a-f]{40})\)$/\1/p' "$MANIFEST" | head -n1)"
actual_commit="$(sed -nE 's/^FFmpeg: FFmpeg\/FFmpeg (n?[0-9]+(\.[0-9]+){1,2}) \(([0-9a-f]{40})\)$/\3/p' "$MANIFEST" | head -n1)"
actual_libva="$(sed -nE 's/^libva: ([^ ]+) \(([0-9a-f]{40})\)$/\1/p' "$MANIFEST" | head -n1)"
actual_libva_commit="$(sed -nE 's/^libva: ([^ ]+) \(([0-9a-f]{40})\)$/\2/p' "$MANIFEST" | head -n1)"

[[ -n "$actual_tag" && -n "$actual_commit" ]] ||
  die "runtime manifest does not identify FFmpeg tag/commit: $MANIFEST"
[[ -n "$actual_libva" ]] || die "runtime manifest does not identify libva version: $MANIFEST"

[[ "$actual_tag" == "$FFMPEG_TAG" ]] ||
  die "FFmpeg-Build config expects FFmpeg $FFMPEG_TAG, but the fetched runtime has $actual_tag; build and publish the configured FFmpeg-Build version first"
[[ "$actual_libva" == "$LIBVA_VERSION" ]] ||
  die "FFmpeg-Build config expects libva $LIBVA_VERSION, but the fetched runtime has $actual_libva; build and publish the configured FFmpeg-Build version first"

printf 'FFmpeg-Build config matches runtime: FFmpeg %s (%s), libva %s (%s)\n' \
  "$actual_tag" "$actual_commit" "$actual_libva" "${actual_libva_commit:-unknown}"

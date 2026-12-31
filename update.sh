#!/usr/bin/env bash
# Owner: Time And Time Studio
# Date: 2026-10-10 +0700
#
# Syncs the Node.js app (src/, web/, metadata) into an existing dist bundle
# without touching the packed Chromium app — use after ./pack.sh has run once
# and only the launcher code changed:
#
#   ./update.sh          -> dist/tms-<version>/ refreshed (+ .tar.gz)
#
# The shared `tma` binary, content_shell.pak and the rest of the Chromium pack stay
# exactly as they are.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/build-settings.sh"
REPO_ROOT="$(cd -- "$ROOT/../.." && pwd)"
[[ -d "$REPO_ROOT/App/TMA" ]] || REPO_ROOT="$ROOT"
TMFORGE_SCRIPTS="$ROOT/scripts"
[[ -f "$TMFORGE_SCRIPTS/tma_ui.sh" ]] || TMFORGE_SCRIPTS="$REPO_ROOT/App/TMA/scripts"
source "$TMFORGE_SCRIPTS/tma_ui.sh"
APP_OUTPUT_DIR="$(tmforge_app_output_dir "$ROOT")"
tma_ui_bootstrap 'TMS UPDATE' "$REPO_ROOT" "$ROOT/update.log" "$0" "$@"
tma_ui_begin 'TMS UPDATE'
tma_plan_singleton "action-${BASHPID}-update" 'TMS UPDATE'

die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null || die "node is required to read the version"
VER="$APP_VERSION"
DIST="$APP_OUTPUT_DIR"
OUT="$DIST/tms-$VER"

[[ -d "$OUT" ]] || die "dist/tms-$VER does not exist — run ./pack.sh first"
"$ROOT/scripts/check-native-bridge.sh" "$OUT/tma"

CLIENT_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-client.XXXXXX")"
GPU_PROBE_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-gpu-probe.XXXXXX")"
MEDIA_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-media.XXXXXX")"
BROKER_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-broker.XXXXXX")"
GPU_TMP="$(mktemp "${TMPDIR:-/tmp}/libtms-kms-gpu.XXXXXX")"
GPU_ABI_TMP="$(mktemp "${TMPDIR:-/tmp}/libtms-kms-gpu-abi.XXXXXX")"
MEDIA_ABI_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-media-abi.XXXXXX")"
trap 'rm -f "$CLIENT_TMP" "$GPU_PROBE_TMP" "$MEDIA_TMP" "$BROKER_TMP" "$GPU_TMP" "$GPU_ABI_TMP" "$MEDIA_ABI_TMP"' EXIT
GPU_ABI="$(sed -n 's/^#define TMS_KMS_GPU_COMPOSITOR_ABI_VERSION \([0-9][0-9]*\)u$/\1/p' \
  "$ROOT/src/media/kms-gpu-compositor.h")"
[[ "$GPU_ABI" =~ ^[0-9]+$ ]] || die "could not determine the KMS GPU compositor ABI version"
if command -v cc >/dev/null; then
  cc -std=c17 -O2 -Wall -Wextra -Werror "$ROOT/src/kms/client.c" "$ROOT/src/kms/tms-kms-client.c" -o "$CLIENT_TMP"
  if command -v pkg-config >/dev/null && pkg-config --exists egl glesv2 libdrm vulkan; then
    cc -std=c17 -O2 -Wall -Wextra -Werror \
      $(pkg-config --cflags egl glesv2 libdrm vulkan) "$ROOT/src/kms/client.c" \
      "$ROOT/src/media/kms-gpu-compositor.c" "$ROOT/src/media/kms-vulkan-copy.c" "$ROOT/src/media/tms-kms-gpu-probe.c" \
      -o "$GPU_PROBE_TMP" $(pkg-config --libs egl glesv2 libdrm vulkan)
  else
    [[ -x "$OUT/tools/tms-kms-gpu-probe" && \
       "$("$OUT/tools/tms-kms-gpu-probe" --version 2>/dev/null || true)" == "TMS_KMS_GPU_PROBE_ABI=$GPU_ABI" ]] || \
      die "KMS GPU probe dependencies are unavailable and no compatible probe is bundled"
    cp "$OUT/tools/tms-kms-gpu-probe" "$GPU_PROBE_TMP"
  fi
  # build-kms-media.sh selects the persistent SDK or the verified TMFORGE FFmpeg
  # source cache. Always rebuild this small engine so update cannot preserve a
  # stale media binary merely because the SDK directory has not been materialized.
  "$ROOT/scripts/build-kms-media.sh" "$MEDIA_TMP"
  if command -v pkg-config >/dev/null && pkg-config --exists gio-2.0 libdrm; then
    cc -std=c17 -O2 -Wall -Wextra -Werror \
      $(pkg-config --cflags gio-2.0 libdrm) "$ROOT/src/kms/tms-kms-broker.c" \
      -o "$BROKER_TMP" $(pkg-config --libs gio-2.0 libdrm) -pthread
  else
    [[ -x "$OUT/tools/tms-kms-broker" ]] || \
      die "GLib/GIO development files are unavailable and no KMS broker is bundled"
    cp "$OUT/tools/tms-kms-broker" "$BROKER_TMP"
  fi
  if command -v pkg-config >/dev/null && pkg-config --exists egl glesv2 libdrm vulkan; then
    cc -std=c17 -O2 -Wall -Wextra -Werror -fPIC -shared -Wl,-z,defs \
      $(pkg-config --cflags egl glesv2 libdrm vulkan) "$ROOT/src/media/kms-gpu-compositor.c" "$ROOT/src/media/kms-vulkan-copy.c" \
      -o "$GPU_TMP" $(pkg-config --libs egl glesv2 libdrm vulkan)
  else
    [[ -s "$OUT/tools/libtms-kms-gpu.so" && -s "$OUT/tools/libtms-kms-gpu.so.abi" && \
       "$(cat "$OUT/tools/libtms-kms-gpu.so.abi")" == "$GPU_ABI" ]] || \
      die "KMS GPU compositor dependencies are unavailable and the bundled compositor ABI is missing or incompatible"
    cp "$OUT/tools/libtms-kms-gpu.so" "$GPU_TMP"
  fi
else
  [[ -x "$OUT/tools/tms-kms-client" && \
     "$($OUT/tools/tms-kms-client --version 2>/dev/null || true)" == "TMS_KMS_CLIENT_PROTOCOL=1" ]] || \
    die "TMS KMS client is missing or incompatible and cc is unavailable"
  cp "$OUT/tools/tms-kms-client" "$CLIENT_TMP"
  [[ -x "$OUT/tools/tms-kms-gpu-probe" && \
     "$("$OUT/tools/tms-kms-gpu-probe" --version 2>/dev/null || true)" == "TMS_KMS_GPU_PROBE_ABI=$GPU_ABI" ]] || \
    die "KMS GPU probe is missing or incompatible and cc is unavailable"
  cp "$OUT/tools/tms-kms-gpu-probe" "$GPU_PROBE_TMP"
  [[ -x "$OUT/tools/tms-kms-media" && -s "$OUT/tools/tms-kms-media.abi" && \
     "$("$OUT/tools/tms-kms-media" --version 2>/dev/null || true)" == "$(cat "$OUT/tools/tms-kms-media.abi")" ]] || \
    die "KMS media engine is missing or incompatible and cc is unavailable"
  TMS_RUNTIME_ROOT="$OUT/runtime" "$ROOT/scripts/check-ffmpeg-runtime.sh" \
    "$OUT/runtime/ffmpeg/bin/ffmpeg" "$OUT/tools/tms-kms-media" "$GPU_ABI" || \
    die "cc is unavailable and the bundled media engine does not match the bundled FFmpeg runtime"
  cp "$OUT/tools/tms-kms-media" "$MEDIA_TMP"
  [[ -s "$OUT/tools/libtms-kms-gpu.so" && -s "$OUT/tools/libtms-kms-gpu.so.abi" && \
     "$(cat "$OUT/tools/libtms-kms-gpu.so.abi")" == "$GPU_ABI" ]] || \
    die "KMS GPU compositor is missing or incompatible and cc is unavailable"
  cp "$OUT/tools/libtms-kms-gpu.so" "$GPU_TMP"
  if [[ -x "$OUT/tools/tms-kms-broker" ]]; then
    cp "$OUT/tools/tms-kms-broker" "$BROKER_TMP"
  elif command -v cc >/dev/null && command -v pkg-config >/dev/null && pkg-config --exists gio-2.0 libdrm; then
    cc -std=c17 -O2 -Wall -Wextra -Werror \
      $(pkg-config --cflags gio-2.0 libdrm) "$ROOT/src/kms/tms-kms-broker.c" \
      -o "$BROKER_TMP" $(pkg-config --libs gio-2.0 libdrm) -pthread
  else
    die "KMS broker is missing and GLib/GIO development files are unavailable"
  fi
fi
printf '%s\n' "$GPU_ABI" >"$GPU_ABI_TMP"
FFMPEG_RUNTIME_LIBS="$OUT/runtime/ffmpeg/lib"
LD_LIBRARY_PATH="$FFMPEG_RUNTIME_LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
  "$MEDIA_TMP" --version >"$MEDIA_ABI_TMP"
chmod +x "$CLIENT_TMP"

printf 'Updating the Node.js app in %s …\n' "$OUT"

rm -rf "$OUT/src" "$OUT/web"
rm -f "$OUT/tools/tms-desktop-capture"
cp -a "$ROOT/src"        "$OUT/src"
cp -a "$ROOT/web"        "$OUT/web"
printf '%s\n' "$VER" > "$OUT/APP_VERSION"
cp "$ROOT/build-settings.conf" "$OUT/build-settings.conf"
cp "$ROOT/run-tms.sh"    "$OUT/run-tms.sh"
cp "$ROOT/scripts/repair-bundled-links.cjs" "$OUT/repair-bundled-links.cjs"
cp "$ROOT/scripts/check-ffmpeg-runtime.sh" "$OUT/check-ffmpeg-runtime.sh"
cp "$ROOT/scripts/check-native-bridge.sh" "$OUT/check-native-bridge.sh"
cp "$ROOT/TMS.desktop"   "$OUT/TMS.desktop"
cp "$ROOT/web/favicon.svg" "$OUT/favicon.svg"
cp "$ROOT/install.sh" "$OUT/install.sh"
rm -rf "$OUT/packaging"
cp -a "$ROOT/packaging" "$OUT/packaging"
cp "$ROOT/scripts/install-kms-broker.sh" "$OUT/install-kms-broker.sh"

# Rebuild the bundle setup installer so a changed APP_VERSION/TMR_VERSION in
# build-settings.conf is reflected in the installed setup header/config.
SETUP_TEMPLATE="$("$ROOT/scripts/fetch_tmr_setup.sh")"
node "$ROOT/scripts/build-bundle-setup.cjs" --template "$SETUP_TEMPLATE" --out "$OUT/setup" \
  --name TMS --title TMS --version "$VER" --app-id tms --launcher run-tms.sh \
  --desktop-file TMS.desktop --icon-file favicon.svg --icon-rgba "$ROOT/packaging/setup-icon.rgba"
chmod +x "$OUT/setup"

chmod +x "$OUT/run-tms.sh" "$OUT/check-ffmpeg-runtime.sh" "$OUT/check-native-bridge.sh" "$OUT/install.sh" "$OUT/install-kms-broker.sh"
mkdir -p "$OUT/tools"
cp "$CLIENT_TMP" "$OUT/tools/tms-kms-client"
chmod +x "$OUT/tools/tms-kms-client"
cp "$GPU_PROBE_TMP" "$OUT/tools/tms-kms-gpu-probe"
chmod 0755 "$OUT/tools/tms-kms-gpu-probe"
cp "$MEDIA_TMP" "$OUT/tools/tms-kms-media"
cp "$BROKER_TMP" "$OUT/tools/tms-kms-broker"
chmod 0755 "$OUT/tools/tms-kms-broker"
cp "$MEDIA_ABI_TMP" "$OUT/tools/tms-kms-media.abi"
chmod 0755 "$OUT/tools/tms-kms-media"
chmod 0644 "$OUT/tools/tms-kms-media.abi"
cp "$GPU_TMP" "$OUT/tools/libtms-kms-gpu.so"
chmod 0644 "$OUT/tools/libtms-kms-gpu.so"
cp "$GPU_ABI_TMP" "$OUT/tools/libtms-kms-gpu.so.abi"
chmod 0644 "$OUT/tools/libtms-kms-gpu.so.abi"
TMS_RUNTIME_ROOT="$OUT/runtime" "$ROOT/scripts/check-ffmpeg-runtime.sh" \
  "$OUT/runtime/ffmpeg/bin/ffmpeg" "$OUT/tools/tms-kms-media" "$GPU_ABI"
node "$TMFORGE_SCRIPTS/prepare_app_bundle.cjs" "$OUT" tms "$VER"
command -v desktop-file-validate >/dev/null && desktop-file-validate "$OUT/TMS.desktop"

tar -C "$DIST" -czf "$DIST/tms-$VER.tar.gz" "tms-$VER"

printf '\n  folder    %s  (%s)\n' "$OUT" "$(du -sh --apparent-size "$OUT" | cut -f1)"
printf '  tarball   %s  (%s)\n' "$DIST/tms-$VER.tar.gz" "$(du -sh "$DIST/tms-$VER.tar.gz" | cut -f1)"
printf '  node app synced; bundled scrcpy kept; tma binary untouched\n'

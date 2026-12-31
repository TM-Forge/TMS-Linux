#!/usr/bin/env bash
# Owner: Time And Time Studio
# Packs the TMS app, server, UI, native media tools and shared TMA launcher.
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
tma_ui_bootstrap 'TMS PACK' "$REPO_ROOT" "$ROOT/pack.log" "$0" "$@"
tma_ui_begin 'TMS PACK'
tma_plan_singleton "action-${BASHPID}-pack" 'TMS PACK'
# All TMG/TML/TMS apps share the single TMA runtime staged by App/TMA/build.sh.
source "$TMFORGE_SCRIPTS/tma_shared.sh"
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
tma_shared_ensure "$REPO_ROOT" >/dev/null || \
  die "shared TMA runtime is unavailable — publish a TMA-Linux release first"
APP_SRC="$(tma_shared_stage_dir "$REPO_ROOT")" || \
  die "shared TMA runtime is not built — publish a TMA-Linux release first"

[[ -x "$APP_SRC/tma" ]] || die "shared TMA binary is missing: $APP_SRC/tma"
"$ROOT/scripts/check-native-bridge.sh" "$APP_SRC/tma"
for required in content_shell.pak icudtl.dat snapshot_blob.bin v8_context_snapshot.bin libvulkan.so.1; do
  [[ -f "$APP_SRC/$required" ]] || die "missing $required from $APP_SRC"
done
command -v node >/dev/null || die "node is required to read the version"
command -v cc >/dev/null || die "cc is required to build the DRM/KMS tools"
command -v pkg-config >/dev/null || die "pkg-config is required to build the DRM/KMS tools"
pkg-config --exists egl glesv2 libdrm vulkan gbm || die "EGL, GLES2, libdrm, Vulkan and GBM development files are required to build the KMS GPU compositor"
pkg-config --exists gio-2.0 || die "GLib/GIO development files are required to build the KMS broker"

CLIENT_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-client.XXXXXX")"
GPU_PROBE_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-gpu-probe.XXXXXX")"
MEDIA_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-media.XXXXXX")"
BROKER_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-broker.XXXXXX")"
GPU_TMP="$(mktemp "${TMPDIR:-/tmp}/libtms-kms-gpu.XXXXXX")"
GPU_ABI_TMP="$(mktemp "${TMPDIR:-/tmp}/libtms-kms-gpu-abi.XXXXXX")"
MEDIA_ABI_TMP="$(mktemp "${TMPDIR:-/tmp}/tms-kms-media-abi.XXXXXX")"
RUNTIME_TMP="$(mktemp -d "${TMPDIR:-/tmp}/tms-bundled-runtime.XXXXXX")"
SDK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/tms-ffmpeg-sdk.XXXXXX")"
trap 'rm -f "$CLIENT_TMP" "$GPU_PROBE_TMP" "$MEDIA_TMP" "$BROKER_TMP" "$GPU_TMP" "$GPU_ABI_TMP" "$MEDIA_ABI_TMP"; rm -rf "$RUNTIME_TMP" "$SDK_TMP"' EXIT
"$ROOT/scripts/fetch-bundled-media.sh" "$RUNTIME_TMP"
mkdir -p "$SDK_TMP/usr/include" "$SDK_TMP/usr/lib64/pkgconfig"
cp -a "$RUNTIME_TMP/ffmpeg/include/." "$SDK_TMP/usr/include/"
cp -a "$RUNTIME_TMP/ffmpeg/pkgconfig/." "$SDK_TMP/usr/lib64/pkgconfig/"
cp -a "$RUNTIME_TMP"/ffmpeg/lib/*.so* "$SDK_TMP/usr/lib64/"
cp -a "$RUNTIME_TMP/ffmpeg/VERSION" "$SDK_TMP/VERSION"
export TMFORGE_FFMPEG_SDK_ROOT="$SDK_TMP"
cc -std=c17 -O2 -Wall -Wextra -Werror "$ROOT/src/kms/client.c" "$ROOT/src/kms/tms-kms-client.c" -o "$CLIENT_TMP"
cc -std=c17 -O2 -Wall -Wextra -Werror \
  $(pkg-config --cflags egl glesv2 libdrm vulkan gbm) "$ROOT/src/kms/client.c" \
  "$ROOT/src/media/kms-gpu-compositor.c" "$ROOT/src/media/kms-vulkan-copy.c" "$ROOT/src/media/tms-kms-gpu-probe.c" \
  -o "$GPU_PROBE_TMP" $(pkg-config --libs egl glesv2 libdrm vulkan gbm)
"$ROOT/scripts/build-kms-media.sh" "$MEDIA_TMP"
cc -std=c17 -O2 -Wall -Wextra -Werror \
  $(pkg-config --cflags gio-2.0 libdrm) "$ROOT/src/kms/tms-kms-broker.c" \
  -o "$BROKER_TMP" $(pkg-config --libs gio-2.0 libdrm) -pthread
FFMPEG_RUNTIME_LIBS="$RUNTIME_TMP/ffmpeg/lib"
LD_LIBRARY_PATH="$FFMPEG_RUNTIME_LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
  "$MEDIA_TMP" --version >"$MEDIA_ABI_TMP"
cc -std=c17 -O2 -Wall -Wextra -Werror -fPIC -shared -Wl,-z,defs \
  $(pkg-config --cflags egl glesv2 libdrm vulkan gbm) "$ROOT/src/media/kms-gpu-compositor.c" "$ROOT/src/media/kms-vulkan-copy.c" \
  -o "$GPU_TMP" $(pkg-config --libs egl glesv2 libdrm vulkan gbm)
sed -n 's/^#define TMS_KMS_GPU_COMPOSITOR_ABI_VERSION \([0-9][0-9]*\)u$/\1/p' \
  "$ROOT/src/media/kms-gpu-compositor.h" >"$GPU_ABI_TMP"
[[ "$(wc -l <"$GPU_ABI_TMP")" -eq 1 ]] || die "could not determine the KMS GPU compositor ABI version"
GPU_ABI="$(tr -d '\n' <"$GPU_ABI_TMP")"

VER="$APP_VERSION"
NAME="tms-$VER"
DIST="$APP_OUTPUT_DIR"
OUT="$DIST/$NAME"

printf 'Packing %s …\n' "$NAME"
rm -rf "$OUT"
mkdir -p "$OUT"

# Chromium shell and runtime files.
cp -a "$APP_SRC/." "$OUT/"
rm -f -- "$OUT/browser.svg" "$OUT/tmb.svg" "$OUT/tms.svg" "$OUT/tms"
rm -f "$OUT/content_shell.log"

# Embedded FFmpeg + libva + AMD-only Mesa runtime used by the Node server,
# native KMS media engine and TTS player; no system ffmpeg/mesa is required.
mkdir -p "$OUT/runtime"
cp -a "$RUNTIME_TMP/." "$OUT/runtime/"

# Record the runtime's symlink set. The TMR bundle installer copies regular
# files only, so repair-bundled-links.cjs needs this manifest to rebuild the
# SONAME links (libva's radeonsi_drv_video.so has no derivable name).
( cd "$OUT/runtime" && find . -type l -printf '%p\t%l\n' | LC_ALL=C sort ) \
  > "$OUT/runtime/bundled-links.manifest"
[[ -s "$OUT/runtime/bundled-links.manifest" ]] ||
  die "bundled runtime lost its library symlinks — check the staged runtime"

# TMS server, interface, TikTok gateway and metadata. The Android scene uses
# the scrcpy tools bundled under tools/scrcpy.
SCRCPY_WORK_ROOT="${TMFORGE_APP_WORK_ROOT:-$ROOT/.tmforge-cache}"
SCRCPY_STAGE="$SCRCPY_WORK_ROOT/TMS/scrcpy"
node "$ROOT/scripts/update-scrcpy-for-image.mjs"
for required in adb scrcpy scrcpy-server; do
  [[ -f "$SCRCPY_STAGE/$required" ]] || die "bundled scrcpy is missing $required in $SCRCPY_STAGE"
done
rm -rf "$OUT/src" "$OUT/web" "$OUT/TTS" "$OUT/tools/scrcpy"
cp -a "$ROOT/src" "$OUT/src"
cp -a "$ROOT/web" "$OUT/web"
cp -a "$ROOT/TTS" "$OUT/TTS"
mkdir -p "$OUT/tools"
printf '%s\n' "$VER" > "$OUT/APP_VERSION"
cp "$ROOT/build-settings.conf" "$OUT/build-settings.conf"
cp "$ROOT/run-tms.sh" "$OUT/run-tms.sh"
cp "$ROOT/scripts/repair-bundled-links.cjs" "$OUT/repair-bundled-links.cjs"
cp "$ROOT/scripts/check-ffmpeg-runtime.sh" "$OUT/check-ffmpeg-runtime.sh"
cp "$ROOT/scripts/check-native-bridge.sh" "$OUT/check-native-bridge.sh"
cp "$ROOT/TMS.desktop" "$OUT/TMS.desktop"
cp "$ROOT/web/favicon.svg" "$OUT/favicon.svg"
cp "$TMFORGE_SCRIPTS/app-process.cjs" "$TMFORGE_SCRIPTS/managed_app_lifecycle.sh" "$OUT/"
cp -a "$ROOT/packaging" "$OUT/packaging"
cp "$ROOT/scripts/install-kms-broker.sh" "$OUT/install-kms-broker.sh"
cp -a "$SCRCPY_STAGE" "$OUT/tools/scrcpy"

chmod +x "$OUT/run-tms.sh" "$OUT/check-ffmpeg-runtime.sh" "$OUT/check-native-bridge.sh" "$OUT/tma" "$OUT/install-kms-broker.sh" "$OUT/tools/scrcpy/adb" "$OUT/tools/scrcpy/scrcpy"

rm -f "$OUT/tools/tms-desktop-capture"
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

cp "$ROOT/install.sh" "$OUT/install.sh"
chmod +x "$OUT/install.sh"
SETUP_TEMPLATE="$("$ROOT/scripts/fetch_tmr_setup.sh")"
node "$ROOT/scripts/build-bundle-setup.cjs" --template "$SETUP_TEMPLATE" --out "$OUT/setup" \
  --name TMS --title TMS --version "$VER" --app-id tms --launcher run-tms.sh \
  --desktop-file TMS.desktop --icon-file favicon.svg --icon-rgba "$ROOT/packaging/setup-icon.rgba"
chmod +x "$OUT/setup"
[[ -x "$OUT/setup" ]] || die "bundle setup binary is missing"
node "$TMFORGE_SCRIPTS/prepare_app_bundle.cjs" "$OUT" tms "$VER"
command -v desktop-file-validate >/dev/null && desktop-file-validate "$OUT/TMS.desktop"
tar -C "$DIST" -czf "$DIST/$NAME.tar.gz" "$NAME"

printf '\n  folder    %s  (%s)\n' "$OUT" "$(du -sh --apparent-size "$OUT" | cut -f1)"
printf '  tarball   %s  (%s)\n' "$DIST/$NAME.tar.gz" "$(du -sh "$DIST/$NAME.tar.gz" | cut -f1)"
printf '\nRun from the extracted folder with: ./run-tms.sh\n'

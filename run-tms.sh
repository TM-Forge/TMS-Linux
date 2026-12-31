#!/usr/bin/env bash
# Owner: Time And Time Studio
# Date: 2026-10-16 11:00 +0700
#
# Runs the TMS server and the TMS window together.
# Bundle layout only: this script sits next to the `tms` binary (dist/).
#
#   ./run-tms.sh                 start server + window (server first, waits
#                                for health)
#
# The window is opened by the shared TMA runtime with the required
# --app-id, --size and --open-url options.
# A duplicate launch exits successfully without changing the running app.
# Closing the main window always stops its server, including a reused server.
#
# Environment (passed through to the server):
#   TMS_PORT, TMS_LOG_LEVEL, TMS_DATA_DIR

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$ROOT/tma"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
log() { printf '==> %s\n' "$*"; }

# --- first-run bootstrap ------------------------------------------------------
# install.sh no longer exists: everything it did happens here, and only while
# the artefact is missing, so a normal launch never asks for anything.
#
# Desktop/menu shortcuts are not created here — the Linux `setup` installer
# owns them ("Create a Start Menu shortcut" / "Create a Desktop shortcut").

install_nodejs() {
  log "installing Node.js with dnf (administrator rights required)…"
  local -a elevate=()
  if [[ ${EUID} -ne 0 ]]; then
    if command -v sudo >/dev/null 2>&1 && [[ -t 0 ]]; then elevate=(sudo)
    elif command -v pkexec >/dev/null 2>&1 && [[ ! -t 0 ]]; then elevate=(pkexec)
    elif command -v sudo >/dev/null 2>&1; then elevate=(sudo)
    elif command -v pkexec >/dev/null 2>&1; then elevate=(pkexec)
    fi
  fi
  if ((${#elevate[@]})) && command -v dnf >/dev/null 2>&1; then
    "${elevate[@]}" dnf install -y nodejs || true
  fi
  command -v node >/dev/null 2>&1
}

if ! command -v node >/dev/null 2>&1; then
  install_nodejs || die "node is not installed — install Node.js 18.17 or newer first"
fi

# DRM/KMS capture needs the root broker, its polkit action and (by default) the
# passwordless rule for the signed-in session. Only prompt when they are absent
# or older than the copy shipped in this bundle.
if [[ "${TMS_SKIP_BROKER_SETUP:-0}" != 1 && -x "$ROOT/install-kms-broker.sh" ]]; then
  broker_stale=0
  cmp -s "$ROOT/tools/tms-kms-broker" /usr/local/libexec/tms/tms-kms-broker 2>/dev/null || broker_stale=1
  cmp -s "$ROOT/packaging/com.tmforge.tms.capture-screen.policy" \
        /usr/share/polkit-1/actions/com.tmforge.tms.capture-screen.policy 2>/dev/null || broker_stale=1
  if [[ "${TMS_CAPTURE_PASSWORDLESS:-1}" == 1 ]]; then
    cmp -s "$ROOT/packaging/tmforge-tms-capture.rules" \
          /etc/polkit-1/rules.d/70-tmforge-tms-capture.rules 2>/dev/null || broker_stale=1
  fi
  if command -v semodule >/dev/null 2>&1 && [[ -d /sys/fs/selinux ]]; then
    cmp -s "$ROOT/packaging/tmforge_tms_kms_broker.pp" \
          /usr/share/selinux/packages/tmforge_tms_kms_broker.pp 2>/dev/null || broker_stale=1
  fi
  if ((broker_stale)); then
    log "installing the TMS screen-capture broker (administrator rights required)…"
    "$ROOT/install-kms-broker.sh" "$ROOT" ||
      printf 'warning: screen capture needs the broker — run: sudo %s/install-kms-broker.sh %s\n' "$ROOT" "$ROOT" >&2
  fi
fi

[[ -x "$APP" ]] || die "shared TMA runtime not found (expected $ROOT/tma); run pack.sh first"
[[ -n "${WAYLAND_DISPLAY:-}" ]] || die "WAYLAND_DISPLAY is not set; the TMS window needs a Wayland session"
# The TMR bundle installer copies regular files only, so the SONAME links of
# runtime/ can be missing after an install: ffmpeg then loads the system
# libavcodec (no H.264 decoder) and libva cannot find radeonsi_drv_video.so.
# Restore them before any runtime check below.
REPAIR_LINKS="$ROOT/repair-bundled-links.cjs"
[[ -f "$REPAIR_LINKS" ]] || REPAIR_LINKS="$ROOT/scripts/repair-bundled-links.cjs"
[[ -f "$REPAIR_LINKS" ]] && node "$REPAIR_LINKS" "$ROOT" >&2 || true
if [[ -n "${XDG_RUNTIME_DIR:-}" && "$XDG_RUNTIME_DIR" == /* ]]; then
  # TMA listens here for GPU-composited DMA-BUF preview frames. The media
  # engine inherits this exact path from the server process. tma only creates
  # these bridges for a window launched with --kms-bridge below, so no other
  # TM-Forge window can bind them and leave TMS with a grey preview.
  export TMS_KMS_PREVIEW_SOCKET="$XDG_RUNTIME_DIR/tms-kms-preview-$(id -u).sock"
  # The media process also listens here for overlay DMA-BUFs from TMA.
  export TMS_KMS_OVERLAY_SOCKET="$XDG_RUNTIME_DIR/tms-kms-overlay-$(id -u).sock"
fi
GPU_ABI="$(sed -n 's/^#define TMS_KMS_GPU_COMPOSITOR_ABI_VERSION \([0-9][0-9]*\)u$/\1/p' \
  "$(dirname -- "${BASH_SOURCE[0]}")/src/media/kms-gpu-compositor.h" 2>/dev/null || true)"
[[ -x "$ROOT/check-native-bridge.sh" ]] || die "TMS native bridge checker is missing; repack TMS"
"$ROOT/check-native-bridge.sh" "$APP" || die "TMS native GPU bridge requires a matching Chromium shell build"
[[ -x "$ROOT/runtime/ffmpeg/bin/ffmpeg" && -x "$ROOT/runtime/ffmpeg/bin/ffprobe" && -x "$ROOT/runtime/ffmpeg/bin/ffplay" ]] ||
  die "bundled FFmpeg runtime is missing — repack TMS with ./pack.sh"
[[ -e "$ROOT/runtime/mesa/lib64/dri/radeonsi_drv_video.so" && -e "$ROOT/runtime/mesa/lib64/libvulkan_radeon.so" ]] ||
  die "bundled AMD Mesa runtime is missing — repack TMS with ./pack.sh"
export TMS_RUNTIME_ROOT="$ROOT/runtime"
export TMS_FFMPEG="$ROOT/runtime/ffmpeg/bin/ffmpeg"
export TMS_FFPROBE="$ROOT/runtime/ffmpeg/bin/ffprobe"
export TMS_FFPLAY="$ROOT/runtime/ffmpeg/bin/ffplay"
[[ -x "$ROOT/tools/tms-kms-client" ]] ||
  die "DRM/KMS client is missing — repack TMS with ./pack.sh"
[[ -x "$ROOT/tools/tms-kms-gpu-probe" ]] ||
  die "DRM/KMS GPU probe is missing — repack TMS with ./pack.sh"
[[ -x "$ROOT/tools/tms-kms-media" && -s "$ROOT/tools/tms-kms-media.abi" ]] ||
  die "bundled FFmpeg DRM/KMS media engine is missing — repack TMS with ./pack.sh"
"$ROOT/check-ffmpeg-runtime.sh" "$ROOT/runtime/ffmpeg/bin/ffmpeg" "$ROOT/tools/tms-kms-media" "$GPU_ABI" ||
  die "bundled FFmpeg/Mesa runtime mismatch — repack TMS with ./pack.sh"
[[ "$("$ROOT/tools/tms-kms-media" --version 2>/dev/null || true)" == "$(cat "$ROOT/tools/tms-kms-media.abi")" ]] ||
  die "bundled FFmpeg DRM/KMS media engine ABI mismatch — run ./update.sh"
[[ "$("$ROOT/tools/tms-kms-gpu-probe" --version 2>/dev/null || true)" == "TMS_KMS_GPU_PROBE_ABI=$GPU_ABI" ]] ||
  die "DRM/KMS GPU probe ABI is incompatible — run ./update.sh"
[[ -s "$ROOT/tools/libtms-kms-gpu.so" ]] ||
  die "DRM/KMS GPU compositor is missing — repack TMS with ./pack.sh"
[[ "$GPU_ABI" =~ ^[0-9]+$ && -s "$ROOT/tools/libtms-kms-gpu.so.abi" && \
   "$(cat "$ROOT/tools/libtms-kms-gpu.so.abi")" == "$GPU_ABI" ]] ||
  die "DRM/KMS GPU compositor ABI is missing or incompatible — run ./update.sh"
# Serialize startup before either a backend or window is created.
APP_ID=tms
LIFECYCLE="$ROOT/managed_app_lifecycle.sh"
[[ -f "$LIFECYCLE" ]] || LIFECYCLE="$ROOT/scripts/managed_app_lifecycle.sh"
[[ -f "$LIFECYCLE" ]] || LIFECYCLE="$ROOT/../TMA/scripts/managed_app_lifecycle.sh"
[[ -f "$LIFECYCLE" ]] || die "managed app lifecycle helper is missing"
source "$LIFECYCLE"
SYSTEMD_HELPER="$ROOT/app_server_systemd.sh"
[[ -f "$SYSTEMD_HELPER" ]] || SYSTEMD_HELPER="$ROOT/scripts/app_server_systemd.sh"
[[ -f "$SYSTEMD_HELPER" ]] || SYSTEMD_HELPER="$ROOT/../TMA/scripts/app_server_systemd.sh"
[[ -f "$SYSTEMD_HELPER" ]] || die "app server systemd helper is missing"
source "$SYSTEMD_HELPER"
tmforge_managed_begin "$APP_ID"

PORT="${TMS_PORT:-8654}"
BASE="http://127.0.0.1:$PORT"
health() { node -e 'fetch(process.argv[1],{signal:AbortSignal.timeout(1000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' "$BASE/api/health"; }
systemd_status=0
tmforge_ensure_systemd_server tms "$BASE/api/health" || systemd_status=$?
((systemd_status == 1)) && die "TMS server unit exists but did not become ready"
# --- server -------------------------------------------------------------------
NODE_PID=""
if health; then
  EXPECTED_API="$(node --input-type=module -e 'import fs from "node:fs"; import crypto from "node:crypto"; console.log(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$ROOT/src/server/routes.js")"
  RUNNING_API="$(node --input-type=module -e 'const r=await fetch(process.argv[1],{signal:AbortSignal.timeout(1000)}); if(!r.ok)process.exit(1); console.log((await r.json()).apiRevision||"")' "$BASE/api/health")"
  [[ "$RUNNING_API" == "$EXPECTED_API" ]] || die "an outdated TMS server is running on $BASE. Stop that server and start TMS again."
  printf 'TMS server already running on %s — reusing it.\n' "$BASE"
else
  printf 'Starting the TMS server on %s ...\n' "$BASE"
  node "$ROOT/src/index.js" 9>&- &
  NODE_PID=$!
  for _ in $(seq 1 150); do
    if health; then break; fi
    if ! kill -0 "$NODE_PID" 2>/dev/null; then
      die "the TMS server exited early (see its output above)"
    fi
    sleep 0.1
  done
  health || die "the TMS server did not answer on $BASE"
fi

# --- window + cleanup ---------------------------------------------------------
# --kms-bridge opts this window into the DRM/KMS preview/overlay sockets; only
# TMS renders them, so no other TMA window ever binds (or blocks) the bridge.
exec "$APP" --app-id TMS --size 1280x720 --kms-bridge --open-url "$BASE/" 9>&-
# The shared lifecycle exit hook stops the matching server and app processes.

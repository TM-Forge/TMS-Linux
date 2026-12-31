#!/usr/bin/env bash
set -euo pipefail
binary="${1:?usage: check-native-bridge.sh TMS_BINARY}"
# preview=4 / overlay=3: the shell scopes the KMS preview and overlay sockets
# to --app-id instead of sharing one path per user, so a window opened while
# another TM-Forge app is running still receives preview frames.
expected='TMS_GPU_BRIDGE=3 preview=4 overlay=3'
actual="$(env -u LD_PRELOAD -u LD_AUDIT -u LD_ORIGIN_PATH -u LD_LIBRARY_PATH \
  "$binary" --version-tms-media 2>/dev/null)" || actual=''
if [[ "$actual" != "$expected" ]]; then
  printf 'TMS native bridge is incompatible: rebuild the TMS Chromium shell with GPU bridge 3, preview release lifecycle 4 (app-scoped sockets), and FrameSink overlay support before pack/update.\n' >&2
  exit 1
fi

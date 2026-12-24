#!/usr/bin/env bash
# TMS — build the shared TMA shell once, then pack TMS + native media tools.
set -euo pipefail
ROOT="$(cd $(dirname "${BASH_SOURCE[0]}") && pwd)"
REPO_ROOT="$(cd -- "$ROOT/../.." && pwd)"
[[ -d "$REPO_ROOT/App/TMA" ]] || REPO_ROOT="$ROOT"
TMOS_SCRIPTS="$ROOT/scripts"
[[ -f "$TMOS_SCRIPTS/tma_ui.sh" ]] || TMOS_SCRIPTS="$REPO_ROOT/App/TMA/scripts"
source "$TMOS_SCRIPTS/tma_ui.sh"
source "$TMOS_SCRIPTS/tma_shared.sh"
APP_OUTPUT_DIR="$(tmos_app_output_dir "$ROOT")"
export TMOS_CLI_SUDO_POLICY=none
tma_ui_bootstrap 'TMS BUILD' "$REPO_ROOT" "$ROOT/build.log" "$0" "$@"
tma_ui_begin 'TMS BUILD'
tma_plan_singleton "action-${BASHPID}-build" 'TMS BUILD'
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
log() { tma_log "$@"; }
case "${1:-}" in
  '') [[ $# -eq 0 ]] || die 'usage: ./build.sh' ;;
  *) die 'usage: ./build.sh' ;;
esac
tma_shared_ensure "$REPO_ROOT" >/dev/null || die 'shared TMA runtime is unavailable'
log 'Packing TMS (shared TMA runtime)'
"$ROOT/pack.sh"
VER="$(cat "$ROOT/APP_VERSION")"
printf '\n==> build finished\n'
printf '  portable bundle       %s/tms-%s/\n' "$APP_OUTPUT_DIR" "$VER"
printf '  tarball               %s/tms-%s.tar.gz\n' "$APP_OUTPUT_DIR" "$VER"
printf '  run it now            %s/tms-%s/run-tms.sh\n' "$APP_OUTPUT_DIR" "$VER"

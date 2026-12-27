#!/usr/bin/env bash
# TMS — build the shared TMA shell once, then pack TMS + native media tools.
set -euo pipefail
ROOT="$(cd $(dirname "${BASH_SOURCE[0]}") && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/build-settings.sh"
REPO_ROOT="$(cd -- "$ROOT/../.." && pwd)"
[[ -d "$REPO_ROOT/App/TMA" ]] || REPO_ROOT="$ROOT"
TMFORGE_SCRIPTS="$ROOT/scripts"
[[ -f "$TMFORGE_SCRIPTS/tma_ui.sh" ]] || TMFORGE_SCRIPTS="$REPO_ROOT/App/TMA/scripts"
source "$TMFORGE_SCRIPTS/tma_ui.sh"
source "$TMFORGE_SCRIPTS/tma_shared.sh"
APP_OUTPUT_DIR="$(tmforge_app_output_dir "$ROOT")"
export TMFORGE_CLI_SUDO_POLICY=none
tma_ui_bootstrap 'TMS BUILD' "$REPO_ROOT" "$ROOT/build.log" "$0" "$@"
tma_ui_begin 'TMS BUILD'
tma_plan_singleton "action-${BASHPID}-build" 'TMS BUILD'
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
log() { tma_log "$@"; }
case "${1:-}" in
  '') [[ $# -eq 0 ]] || die 'usage: ./build.sh' ;;
  *) die 'usage: ./build.sh' ;;
esac
log 'Packing TMS (shared TMA runtime)'
"$ROOT/pack.sh"
VER="$APP_VERSION"
printf '\n==> build finished\n'
printf '  portable bundle       %s/tms-%s/\n' "$APP_OUTPUT_DIR" "$VER"
printf '  tarball               %s/tms-%s.tar.gz\n' "$APP_OUTPUT_DIR" "$VER"
printf '  run it now            %s/tms-%s/run-tms.sh\n' "$APP_OUTPUT_DIR" "$VER"

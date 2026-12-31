#!/usr/bin/env bash
# Install TMS into ~/TM-Forge/TMS, replacing any previous copy.
# Also installs the desktop entry for the current user (application menu)
# with paths pointing at the installed folder.
set -euo pipefail

APP_ID="tms"
APP_NAME="TMS"
LAUNCHER="run-tms.sh"
DESKTOP_NAME="TMS.desktop"
SRC_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ -x "$SRC_DIR/setup" && -n "${WAYLAND_DISPLAY:-}" && "${TMFORGE_CLI_INSTALL:-0}" != "1" ]]; then
  exec "$SRC_DIR/setup" "$@"
fi
ROOT="${TMFORGE_ROOT:-$HOME/TM-Forge}"
DEST="$ROOT/$APP_NAME"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
APPS_DIR="$DATA_HOME/applications"
ICON_DIR="$DATA_HOME/icons/hicolor/scalable/apps"

die() { printf 'install: %s\n' "$*" >&2; exit 1; }

TMP=""
DESKTOP_TMP=""
cleanup() {
  [[ -z "$TMP" ]] || rm -rf -- "$TMP"
  [[ -z "$DESKTOP_TMP" ]] || rm -f -- "$DESKTOP_TMP"
}
trap cleanup EXIT

[[ -d "$SRC_DIR" ]] || die "source directory not found: $SRC_DIR"
[[ "$SRC_DIR" != "/" && "$SRC_DIR" != "$HOME" ]] ||
  die "run install.sh from the extracted package folder"

mkdir -p -- "$ROOT"
TMP="$(mktemp -d "$ROOT/.${APP_NAME}.install.XXXXXX")"
cp -a -- "$SRC_DIR/." "$TMP/"
rm -rf -- "$DEST"
mv -- "$TMP" "$DEST"
TMP=""
chmod +x "$DEST/$LAUNCHER" 2>/dev/null || true

# The bundle installer may drop library symlinks; restore them so the bundled
# FFmpeg/Mesa runtime resolves its own libraries instead of the system ones.
if command -v node >/dev/null 2>&1; then
  REPAIR_LINKS="$DEST/repair-bundled-links.cjs"
  [[ -f "$REPAIR_LINKS" ]] || REPAIR_LINKS="$DEST/scripts/repair-bundled-links.cjs"
  [[ -f "$REPAIR_LINKS" ]] && node "$REPAIR_LINKS" "$DEST" || true
fi

# Install the desktop entry where the application menu looks for it and point
# Exec/Icon at this installation instead of the /opt/tmforge/apps default.
DESKTOP_SRC="$DEST/$DESKTOP_NAME"
if [[ -f "$DESKTOP_SRC" ]]; then
  mkdir -p -- "$APPS_DIR"
  ICON_VALUE="$DEST/favicon.svg"
  if [[ -f "$DEST/favicon.svg" ]]; then
    mkdir -p -- "$ICON_DIR"
    cp -f -- "$DEST/favicon.svg" "$ICON_DIR/$APP_ID.svg"
    ICON_VALUE="$APP_ID"
  fi
  VERSION=""
  if [[ -f "$DEST/APP_VERSION" ]]; then
    VERSION="$(tr -d '[:space:]' < "$DEST/APP_VERSION")"
  fi
  DESKTOP_FINAL="$APPS_DIR/$APP_ID.desktop"
  DESKTOP_TMP="$(mktemp "${DESKTOP_FINAL}.XXXXXX")"
  while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in
      Exec=*) printf 'Exec="%s"\n' "$DEST/$LAUNCHER" ;;
      Icon=*) printf 'Icon=%s\n' "$ICON_VALUE" ;;
      X-TMFORGE-Version=*)
        if [[ -n "$VERSION" ]]; then
          printf 'X-TMFORGE-Version=%s\n' "$VERSION"
        else
          printf '%s\n' "$line"
        fi
        ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < "$DESKTOP_SRC" > "$DESKTOP_TMP"
  chmod 644 -- "$DESKTOP_TMP"
  mv -f -- "$DESKTOP_TMP" "$DESKTOP_FINAL"
  DESKTOP_TMP=""
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
  fi
  printf 'ติดตั้ง desktop entry แล้วที่: %s\n' "$DESKTOP_FINAL"
fi

# Install/refresh the root DRM/KMS broker used for screen capture. This asks
# for administrator authentication (sudo in a terminal, pkexec otherwise).
if [[ "${TMS_SKIP_BROKER_SETUP:-0}" != 1 && -x "$DEST/install-kms-broker.sh" && -f "$DEST/tools/tms-kms-broker" ]]; then
  if ! "$DEST/install-kms-broker.sh" "$DEST"; then
    printf 'warning: could not install the TMS DRM/KMS broker; run manually: sudo %s/install-kms-broker.sh %s\n' "$DEST" "$DEST" >&2
  fi
fi


install_nodejs_dnf() {
  command -v dnf >/dev/null 2>&1 || {
    printf 'warning: dnf not found; install Node.js 18.17 or newer manually\n' >&2
    return 0
  }
  printf 'ติดตั้ง Node.js ล่าสุดด้วย dnf ...\n'
  local -a elev=()
  if [[ ${EUID} -ne 0 ]]; then
    if command -v sudo >/dev/null 2>&1 && [[ -t 0 ]]; then
      elev=(sudo)
    elif command -v pkexec >/dev/null 2>&1; then
      elev=(pkexec)
    elif command -v sudo >/dev/null 2>&1; then
      elev=(sudo)
    else
      printf 'warning: ต้องใช้สิทธิ์ผู้ดูแลระบบสำหรับ dnf install nodejs\n' >&2
      return 0
    fi
  fi
  if ! "${elev[@]}" dnf install -y nodejs; then
    printf 'warning: dnf install nodejs ไม่สำเร็จ; ติดตั้ง Node.js 18.17 ขึ้นไปเองแล้วรัน install.sh อีกครั้ง\n' >&2
  fi
}
if [[ "${TMFORGE_SKIP_DNF_NODE:-0}" != 1 ]]; then
  install_nodejs_dnf
fi

printf 'ติดตั้ง %s แล้วที่: %s\n' "$APP_NAME" "$DEST"
if [[ -x "$DEST/$LAUNCHER" ]]; then
  printf 'รันได้ด้วย: %s\n' "$DEST/$LAUNCHER"
fi

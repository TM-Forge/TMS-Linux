#!/usr/bin/env bash
# Install/refresh the TMS DRM/KMS broker (root systemd service + polkit action).
# Usage: install-kms-broker.sh [BUNDLE_DIR]
# Re-executes itself with sudo or pkexec when not run as root.
set -euo pipefail

SELF="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/$(basename -- "${BASH_SOURCE[0]}")"
BUNDLE="${1:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)}"
if [[ ! -f "$BUNDLE/tools/tms-kms-broker" ]]; then
  # Allow running directly from the repository scripts/ directory.
  candidate="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
  [[ -f "$candidate/tools/tms-kms-broker" ]] && BUNDLE="$candidate"
fi
BUNDLE="$(cd -- "$BUNDLE" && pwd)"

BROKER_SRC="$BUNDLE/tools/tms-kms-broker"
UNIT_SRC="$BUNDLE/packaging/tmforge-tms-kms-broker.service"
POLICY_SRC="$BUNDLE/packaging/com.tmforge.tms.capture-screen.policy"
RULE_SRC="$BUNDLE/packaging/tmforge-tms-capture.rules"
SELINUX_SRC="$BUNDLE/packaging/tmforge_tms_kms_broker.pp"
BROKER_DST="/usr/local/libexec/tms/tms-kms-broker"
SELINUX_DST="/usr/share/selinux/packages/tmforge_tms_kms_broker.pp"
UNIT_DST="/etc/systemd/system/tmforge-tms-kms-broker.service"
POLICY_DST="/usr/share/polkit-1/actions/com.tmforge.tms.capture-screen.policy"
RULE_DST="/etc/polkit-1/rules.d/70-tmforge-tms-capture.rules"
SOCKET="/run/tmforge/tms-kms-broker.sock"

die() { printf 'install-kms-broker: %s\n' "$*" >&2; exit 1; }

for file in "$BROKER_SRC" "$UNIT_SRC" "$POLICY_SRC" "$RULE_SRC"; do
  [[ -f "$file" ]] || die "missing required file: $file"
done

if [[ ${EUID} -ne 0 ]]; then
  mode="${TMFORGE_BROKER_ELEVATE:-}"
  if [[ -z "$mode" ]]; then
    if command -v pkexec >/dev/null 2>&1 && [[ ! -t 0 ]]; then
      mode=pkexec
    elif command -v sudo >/dev/null 2>&1; then
      mode=sudo
    elif command -v pkexec >/dev/null 2>&1; then
      mode=pkexec
    else
      die "root access is required (install sudo or pkexec)"
    fi
  fi
  case "$mode" in
    pkexec)
      command -v pkexec >/dev/null 2>&1 || die "pkexec is not installed"
      exec pkexec "$SELF" "$BUNDLE"
      ;;
    sudo)
      command -v sudo >/dev/null 2>&1 || die "sudo is not installed"
      exec sudo -- "$SELF" "$BUNDLE"
      ;;
    *)
      die "unsupported TMFORGE_BROKER_ELEVATE value: $mode"
      ;;
  esac
fi

command -v systemctl >/dev/null 2>&1 || die "systemd (systemctl) is required"
[[ -x "$BROKER_SRC" ]] || chmod 0755 "$BROKER_SRC" 2>/dev/null || true
[[ -x "$BROKER_SRC" ]] || die "broker binary is not executable: $BROKER_SRC"

changed=0
install -d -m 0755 /usr/local/libexec/tms
install -d -m 0755 /usr/share/polkit-1/actions
install -d -m 0755 /etc/polkit-1/rules.d

install_file() {
  local src=$1 dst=$2 mode=$3
  if ! cmp -s -- "$src" "$dst" 2>/dev/null; then
    install -m "$mode" -- "$src" "$dst"
    changed=1
  else
    chmod "$mode" -- "$dst"
  fi
}

install_file "$BROKER_SRC" "$BROKER_DST" 0755
install_file "$POLICY_SRC" "$POLICY_DST" 0644
install_file "$UNIT_SRC" "$UNIT_DST" 0644

# Screen capture without a password for the signed-in desktop session. Without
# this rule every capture needs an administrator password within 30 seconds,
# which makes the Capture screen button fail for most users. Opt out with
# TMS_CAPTURE_PASSWORDLESS=0 to keep the password prompt.
if [[ "${TMS_CAPTURE_PASSWORDLESS:-1}" == 1 ]]; then
  install_file "$RULE_SRC" "$RULE_DST" 0644
  passwordless=1
else
  passwordless=0
  if [[ -f "$RULE_DST" ]] && grep -q 'com.tmforge.tms.capture-screen' "$RULE_DST" 2>/dev/null; then
    rm -f -- "$RULE_DST"
    changed=1
  fi
fi

if command -v semodule >/dev/null 2>&1 && [[ -d /sys/fs/selinux ]]; then
  [[ -f "$SELINUX_SRC" ]] || die "missing SELinux policy module: $SELINUX_SRC"
  selinux_changed=0
  if ! cmp -s -- "$SELINUX_SRC" "$SELINUX_DST" 2>/dev/null; then
    install -d -m 0755 /usr/share/selinux/packages
    install -m 0644 -- "$SELINUX_SRC" "$SELINUX_DST"
    selinux_changed=1
  fi
  if (( selinux_changed )) || ! semodule -l 2>/dev/null | grep -q '^tmforge_tms_kms_broker'; then
    semodule -i "$SELINUX_DST" || die "could not install SELinux policy module"
    changed=1
  fi
fi

if command -v restorecon >/dev/null 2>&1; then
  restorecon -F "$BROKER_DST" "$UNIT_DST" "$POLICY_DST" >/dev/null 2>&1 || true
  [[ "${passwordless:-1}" == 1 ]] && restorecon -F "$RULE_DST" >/dev/null 2>&1 || true
fi

systemctl daemon-reload
systemctl enable tmforge-tms-kms-broker.service >/dev/null 2>&1 || true

if (( changed )) || ! systemctl is-active --quiet tmforge-tms-kms-broker.service; then
  systemctl restart tmforge-tms-kms-broker.service
fi

for _ in $(seq 1 50); do
  [[ -S "$SOCKET" ]] && break
  sleep 0.1
done
[[ -S "$SOCKET" ]] || {
  systemctl status tmforge-tms-kms-broker.service --no-pager >&2 || true
  die "KMS broker socket did not appear at $SOCKET"
}
printf 'ติดตั้ง TMS DRM/KMS broker แล้ว: %s\n' "$BROKER_DST"
if [[ "${passwordless:-1}" == 1 ]]; then
  printf 'จับภาพหน้าจอโดยไม่ถามรหัสผ่านสำหรับ session ที่ login อยู่: %s\n' "$RULE_DST"
else
  printf 'ยังคงถามรหัสผ่านผู้ดูแลทุกครั้งที่จับภาพ (TMS_CAPTURE_PASSWORDLESS=0)\n'
fi

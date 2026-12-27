#!/usr/bin/env bash
# Fetch the pinned TMR Linux setup runtime for application bundles.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/build-settings.sh"
if [[ -z "${1:-}" && -z "${TMR_VERSION:-}" && -f "$ROOT/TMR_VERSION" ]]; then
  TMR_VERSION="$(tr -d '[:space:]' < "$ROOT/TMR_VERSION")"
fi
VERSION="${1:-${TMR_VERSION:-}}"
[[ -n "$VERSION" ]] || { echo 'error: TMR_VERSION is empty in build-settings.conf' >&2; exit 1; }
DEST="$ROOT/.tmforge-cache/tmr/$VERSION"
OUT="$DEST/tmr-linux-setup"
if [[ -x "$OUT" && -s "$OUT.sha256" ]]; then
  want="$(awk '{print $1}' "$OUT.sha256")"
  got="$(sha256sum "$OUT" | awk '{print $1}')"
  if [[ -n "$want" && "$want" == "$got" ]]; then printf '%s\n' "$OUT"; exit 0; fi
fi
mkdir -p "$DEST"
BASE="${TMR_RELEASE_BASE:-https://github.com/TM-Forge/TMG-Runtime/releases/download/v$VERSION}"
tmp="$OUT.tmp.$$"
trap 'rm -f "$tmp" "$tmp.sha"' EXIT
curl -fsSL --retry 2 --max-time 180 -o "$tmp" "$BASE/tmr-linux-setup"
curl -fsSL --retry 2 --max-time 60 -o "$tmp.sha" "$BASE/tmr-linux-setup.sha256"
want="$(awk '{print $1}' "$tmp.sha")"
got="$(sha256sum "$tmp" | awk '{print $1}')"
[[ -n "$want" && "$want" == "$got" ]] || { echo "error: checksum mismatch for tmr-linux-setup $VERSION" >&2; exit 1; }
chmod 755 "$tmp"
mv -f "$tmp" "$OUT"
printf '%s  tmr-linux-setup\n' "$got" > "$OUT.sha256"
rm -f "$tmp.sha"
trap - EXIT
printf '%s\n' "$OUT"

#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd -- "$ROOT/../.." && pwd)"
OUT="${1:?usage: build-kms-media.sh OUTPUT_PATH}"
die() { printf 'build-kms-media: %s\n' "$*" >&2; exit 1; }

choose_data_root() {
  local candidate
  local candidates=()
  [[ -n ${TMFORGE_DATA_ROOT:-} ]] && candidates+=("$TMFORGE_DATA_ROOT")
  if [[ -n ${TMFORGE_CACHE_ROOT:-} ]]; then
    candidates+=("$(cd -- "${TMFORGE_CACHE_ROOT%/}/.." 2>/dev/null && pwd || true)")
  fi
  candidates+=("$REPO_ROOT/../tmforge-data" "$REPO_ROOT/../../tmforge-data")
  for candidate in "${candidates[@]}"; do
    [[ -n $candidate && -d $candidate ]] || continue
    [[ -d "$candidate/sdk" ]] || continue
    printf '%s\n' "$candidate"
    return 0
  done
  return 1
}

find_sdk() {
  local tag rel candidate
  local tags=()
  [[ -n ${TMFORGE_FFMPEG_TAG:-} ]] && tags+=("$TMFORGE_FFMPEG_TAG")
  tags+=(n9.1 n9.0 n8.1.3)
  if [[ -n ${TMFORGE_FFMPEG_SDK_ROOT:-} ]]; then
    [[ -s "$TMFORGE_FFMPEG_SDK_ROOT/VERSION" ]] || return 1
    printf '%s\n' "$TMFORGE_FFMPEG_SDK_ROOT"
    return 0
  fi
  local data
  data="$(choose_data_root || true)"
  [[ -n $data ]] || return 1
  for rel in ${TMFORGE_FEDORA_RELEASE:-44} 44 45 46; do
    for tag in "${tags[@]}"; do
      candidate="$data/sdk/fedora-$rel/ffmpeg/$tag"
      if [[ -s "$candidate/VERSION" && -e "$candidate/usr/lib64/libavcodec.so" ]]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    done
  done
  for candidate in "$data"/sdk/fedora-*/ffmpeg/n* "$data"/sdk/amd-media/ffmpeg; do
    [[ -s "$candidate/VERSION" && -e "$candidate/usr/lib64/libavcodec.so" ]] || continue
    printf '%s\n' "$candidate"
    return 0
  done
  return 1
}

SDK="$(find_sdk)" || die 'TMFORGE FFmpeg SDK is missing; build the AMD media stack first'
FFMPEG_TAG="$(sed -nE 's/^FFmpeg tag: (n[0-9]+[.][0-9]+([.][0-9]+)?)$/\1/p' "$SDK/VERSION" | head -n1)"
FFMPEG_COMMIT="$(sed -nE 's/^FFmpeg commit: ([0-9a-f]{40})$/\1/p' "$SDK/VERSION" | head -n1)"
[[ $FFMPEG_TAG =~ ^n[0-9]+\.[0-9]+([.][0-9]+)?$ && $FFMPEG_COMMIT =~ ^[0-9a-f]{40}$ ]] ||
  die 'TMFORGE FFmpeg SDK does not identify a stable release tag and exact source commit'
FFMPEG_LIBS="$SDK/usr/lib64"
FFMPEG_INCLUDES="$SDK/usr/include"
[[ -d "$FFMPEG_INCLUDES/libavutil" && -e "$FFMPEG_LIBS/libavcodec.so" && \
   -e "$FFMPEG_LIBS/libavfilter.so" && -e "$FFMPEG_LIBS/libavformat.so" ]] ||
  die 'TMFORGE FFmpeg SDK is incomplete; rebuild the AMD media stack'
command -v cc >/dev/null || die 'cc is required'
command -v pkg-config >/dev/null || die 'pkg-config is required'

# Prefer the matching libva SDK (same build round) when it is available.
LIBVA_PC=""
LIBVA_LIBS=""
DATA_ROOT="$(choose_data_root || true)"
for candidate in \
  ${TMFORGE_LIBVA_SDK_ROOT:+"${TMFORGE_LIBVA_SDK_ROOT%/}/usr/lib64/pkgconfig"} \
  ${DATA_ROOT:+"$DATA_ROOT/sdk/fedora-${TMFORGE_FEDORA_RELEASE:-44}/libva/2.24.1/usr/lib64/pkgconfig"} \
  ${DATA_ROOT:+"$DATA_ROOT/sdk/fedora-44/libva/2.24.1/usr/lib64/pkgconfig"} \
  ${DATA_ROOT:+"$DATA_ROOT/sdk/fedora-44/libva/2.23.0/usr/lib64/pkgconfig"} \
  ${DATA_ROOT:+"$DATA_ROOT/sdk/libva/2.24.1/usr/lib64/pkgconfig"} \
  ${DATA_ROOT:+"$DATA_ROOT/sdk/libva/2.23.0/usr/lib64/pkgconfig"}; do
  [[ -n $candidate && -s "$candidate/libva.pc" && -s "$candidate/libva-drm.pc" ]] || continue
  LIBVA_PC="$candidate"
  LIBVA_LIBS="$(cd -- "$candidate/.." && pwd)"
  break
done
PKG_CONFIG_PATH="$FFMPEG_LIBS/pkgconfig${LIBVA_PC:+:$LIBVA_PC}${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
export PKG_CONFIG_PATH
pkg-config --exists egl glesv2 libdrm vulkan gbm libva libavcodec libavfilter libavformat libavutil libswscale ||
  die 'EGL, GLES2, libdrm, Vulkan, GBM, VA-API and selected TMFORGE FFmpeg SDK development files are required'
codec_major=$(pkg-config --modversion libavcodec | cut -d. -f1)
filter_major=$(pkg-config --modversion libavfilter | cut -d. -f1)
format_major=$(pkg-config --modversion libavformat | cut -d. -f1)
[[ $codec_major =~ ^[0-9]+$ && $filter_major =~ ^[0-9]+$ && $format_major =~ ^[0-9]+$ ]] ||
  die 'could not resolve selected FFmpeg library ABI versions'

tmp="$(mktemp "${TMPDIR:-/tmp}/tms-kms-media.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
cc -std=c17 -O2 -Wall -Wextra -Werror \
  -I"$FFMPEG_INCLUDES" \
  $(pkg-config --cflags egl glesv2 libdrm vulkan gbm libva) \
  "$ROOT/src/kms/client.c" \
  "$ROOT/src/media/kms-gpu-compositor.c" "$ROOT/src/media/kms-vulkan-copy.c" \
  "$ROOT/src/media/overlay-frame-socket.c" \
  "$ROOT/src/media/preview-frame-socket.c" \
  "$ROOT/src/media/ffmpeg-drm-frame.c" \
  "$ROOT/src/media/ffmpeg-vaapi-decoder.c" \
  "$ROOT/src/media/scrcpy-protocol.c" \
  "$ROOT/src/media/tms-kms-media.c" \
  "-DTMS_FFMPEG_BUILD_TAG=\"$FFMPEG_TAG\"" \
  "-DTMS_FFMPEG_BUILD_COMMIT=\"$FFMPEG_COMMIT\"" \
  -L"$FFMPEG_LIBS" ${LIBVA_LIBS:+-L"$LIBVA_LIBS"} -Wl,-rpath-link,"$FFMPEG_LIBS" -Wl,-z,defs \
  '-Wl,--disable-new-dtags,-rpath,$ORIGIN/../runtime/ffmpeg/lib:$ORIGIN/../runtime/mesa/lib64' \
  $(pkg-config --libs libavfilter libavformat libavcodec libavutil libswscale libswresample) \
  $(pkg-config --libs egl glesv2 libdrm vulkan gbm libva) \
  -o "$tmp"
GPU_ABI="$(sed -n 's/^#define TMS_KMS_GPU_COMPOSITOR_ABI_VERSION \([0-9][0-9]*\)u$/\1/p' "$ROOT/src/media/kms-gpu-compositor.h")"
[[ "$GPU_ABI" =~ ^[0-9]+$ ]] || die 'could not determine compositor ABI'
LD_LIBRARY_PATH="$FFMPEG_LIBS${LIBVA_LIBS:+:$LIBVA_LIBS}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$tmp" --version | \
  grep -Eq "^TMS_KMS_MEDIA_PROTOCOL=4 preview=2 ffmpeg_tag=${FFMPEG_TAG} ffmpeg_commit=${FFMPEG_COMMIT} libavcodec=${codec_major} libavfilter=${filter_major} libavformat=${format_major} gpu_abi=${GPU_ABI}$" ||
  die 'built media engine has an unexpected FFmpeg ABI'
install -D -m 0755 "$tmp" "$OUT"
printf 'Built DRM/KMS media engine against bundled FFmpeg SDK: %s\n' "$OUT"

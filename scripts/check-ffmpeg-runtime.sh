#!/usr/bin/env bash
# Verify the FFmpeg + AMD Mesa runtime embedded in the TMS bundle.
set -euo pipefail

FFMPEG_BIN="${1:-}"
MEDIA_ENGINE="${2:-}"
EXPECTED_GPU_ABI="${3:-}"
LDD="${TMS_LDD:-ldd}"

die() { printf 'TMS FFmpeg runtime check: %s\n' "$*" >&2; exit 1; }

[[ -n $FFMPEG_BIN ]] || die 'usage: check-ffmpeg-runtime.sh FFMPEG_BIN MEDIA_ENGINE [GPU_ABI]'
[[ -x "$FFMPEG_BIN" ]] || die "bundled FFmpeg executable is missing: $FFMPEG_BIN"
[[ -x "$MEDIA_ENGINE" ]] || die "DRM/KMS media engine is missing: $MEDIA_ENGINE"

if [[ -n ${TMS_RUNTIME_ROOT:-} ]]; then
  RUNTIME_ROOT="${TMS_RUNTIME_ROOT%/}"
else
  case "$FFMPEG_BIN" in
    */ffmpeg/bin/*) RUNTIME_ROOT="$(cd -- "$(dirname -- "$FFMPEG_BIN")/../.." && pwd)" ;;
    *) RUNTIME_ROOT="$(cd -- "$(dirname -- "$FFMPEG_BIN")/.." && pwd)" ;;
  esac
fi
FFMPEG_LIB_DIR="$RUNTIME_ROOT/ffmpeg/lib"
MESA_ROOT="$RUNTIME_ROOT/mesa"
MESA_LIB_DIR="$MESA_ROOT/lib64"
FFMPEG_MANIFEST="${TMS_FFMPEG_MANIFEST:-$RUNTIME_ROOT/ffmpeg/media-stack-versions.txt}"

[[ -d "$FFMPEG_LIB_DIR" ]] || die "bundled FFmpeg library directory is missing: $FFMPEG_LIB_DIR"
[[ -d "$MESA_LIB_DIR" ]] || die "bundled AMD Mesa directory is missing: $MESA_LIB_DIR"
[[ -r "$FFMPEG_MANIFEST" ]] || die "bundled FFmpeg build manifest is missing: $FFMPEG_MANIFEST"

run_bundled_runtime() {
  env -u LD_PRELOAD -u LD_AUDIT -u LD_ORIGIN_PATH \
    LD_LIBRARY_PATH="$FFMPEG_LIB_DIR:$MESA_LIB_DIR:/usr/lib64:/usr/lib" \
    LIBVA_DRIVER_NAME=radeonsi \
    LIBVA_DRIVERS_PATH="$MESA_LIB_DIR/dri" \
    LIBGL_DRIVERS_PATH="$MESA_LIB_DIR/dri" \
    GBM_BACKENDS_PATH="$MESA_LIB_DIR/gbm" \
    __EGL_VENDOR_LIBRARY_FILENAMES="$MESA_ROOT/share/glvnd/egl_vendor.d/50_mesa.json" \
    VK_DRIVER_FILES="$MESA_ROOT/share/vulkan/icd.d/radeon_icd.x86_64.json" \
    VK_ICD_FILENAMES="$MESA_ROOT/share/vulkan/icd.d/radeon_icd.x86_64.json" \
    "$@"
}

expected_tag="$(sed -nE 's/^FFmpeg: FFmpeg\/FFmpeg (n?[0-9]+(\.[0-9]+){1,2}) \(([0-9a-f]{40})\)$/\1/p' "$FFMPEG_MANIFEST" | head -n1)"
expected_commit="$(sed -nE 's/^FFmpeg: FFmpeg\/FFmpeg (n?[0-9]+(\.[0-9]+){1,2}) \(([0-9a-f]{40})\)$/\3/p' "$FFMPEG_MANIFEST" | head -n1)"
[[ $expected_tag =~ ^n?[0-9]+(\.[0-9]+){1,2}$ && $expected_commit =~ ^[0-9a-f]{40}$ ]] ||
  die "bundled FFmpeg manifest does not identify a verified FFmpeg release: $FFMPEG_MANIFEST"
expected_version="${expected_tag#n}"

ffmpeg_version_line="$(run_bundled_runtime "$FFMPEG_BIN" -hide_banner -version 2>/dev/null | head -n1 || true)"
raw_ffmpeg_version="$(sed -nE 's/^ffmpeg version (n?[0-9]+(\.[0-9]+){1,2}).*/\1/p' <<<"$ffmpeg_version_line")"
ffmpeg_version="${raw_ffmpeg_version#n}"
[[ "$ffmpeg_version" == "$expected_version" ]] ||
  die "bundled ffmpeg is version '${raw_ffmpeg_version:-unknown}', expected $expected_tag"

engine_output="$(run_bundled_runtime "$MEDIA_ENGINE" --version 2>&1)" ||
  die "cannot query the DRM/KMS media engine build identity: $engine_output"
engine_version="$engine_output"
[[ "$engine_version" == *'TMS_KMS_MEDIA_PROTOCOL=4 preview=2 '* ]] ||
  die 'media engine preview protocol is incompatible; rebuild the native media tools'
if [[ -n $EXPECTED_GPU_ABI ]]; then
  [[ "$EXPECTED_GPU_ABI" =~ ^[0-9]+$ && " $engine_version " == *" gpu_abi=$EXPECTED_GPU_ABI "* ]] ||
    die "media engine compositor ABI is incompatible (expected $EXPECTED_GPU_ABI); rebuild the native media tools"
fi
engine_tag="$(sed -nE 's/.* ffmpeg_tag=([^ ]+) .*/\1/p' <<<"$engine_version")"
engine_commit="$(sed -nE 's/.* ffmpeg_commit=([0-9a-f]{40}) .*/\1/p' <<<"$engine_version")"
[[ -n $engine_tag ]] || die 'media engine does not embed a verified FFmpeg tag'
[[ "$engine_tag" == "$expected_tag" ]] ||
  die "bundled ffmpeg is version '$expected_tag', but the media engine was built for $engine_tag"
[[ "$engine_commit" == "$expected_commit" ]] ||
  die "bundled FFmpeg build identity does not match media engine ($expected_tag, $expected_commit)"

for component in libavcodec libavfilter libavformat libavutil libswresample libswscale; do
  compgen -G "$FFMPEG_LIB_DIR/$component.so*" >/dev/null ||
    die "bundled FFmpeg runtime is missing $component"
done
[[ -e "$FFMPEG_LIB_DIR/libva.so.2" && -e "$FFMPEG_LIB_DIR/libva-drm.so.2" ]] ||
  die 'bundled FFmpeg runtime is missing the libva DRM runtime'
[[ -e "$MESA_LIB_DIR/dri/radeonsi_drv_video.so" && -e "$MESA_LIB_DIR/dri/radeonsi_dri.so" ]] ||
  die 'bundled AMD Mesa runtime is missing the radeonsi VA-API/DRI drivers'
[[ -e "$MESA_LIB_DIR/libvulkan_radeon.so" ]] ||
  die 'bundled AMD Mesa runtime is missing libvulkan_radeon.so'
compgen -G "$MESA_LIB_DIR/libgallium-*.so" >/dev/null ||
  die 'bundled AMD Mesa runtime is missing libgallium'
[[ -e "$MESA_ROOT/share/vulkan/icd.d/radeon_icd.x86_64.json" ]] ||
  die 'bundled AMD Vulkan ICD JSON is missing'
if find "$MESA_ROOT" \( -type f -o -type l \) -print | grep -Eq '/(i915|i965|iris|swrast|kms_swrast|virtio_gpu|vmwgfx)[^/]*\.so$'; then
  die 'bundled Mesa runtime contains a non-AMD/software driver'
fi

inspect_ffmpeg="$FFMPEG_BIN"
if [[ -x "$RUNTIME_ROOT/ffmpeg/libexec/ffmpeg" ]]; then
  inspect_ffmpeg="$RUNTIME_ROOT/ffmpeg/libexec/ffmpeg"
fi
for binary in "$inspect_ffmpeg" "$MEDIA_ENGINE"; do
  ldd_output="$(run_bundled_runtime "$LDD" "$binary" 2>&1)" ||
    die "cannot inspect bundled dependencies for $binary: $ldd_output"
  grep -Fq 'not found' <<<"$ldd_output" && die "$binary has unresolved shared libraries"
  while read -r soname library_path; do
    [[ -n $soname ]] || continue
    resolved_parent="$(cd -- "$(dirname -- "$library_path")" 2>/dev/null && pwd -P || true)"
    resolved_path="${resolved_parent:+$resolved_parent/$(basename -- "$library_path")}"
    canonical_ffmpeg_lib="$(cd -- "$FFMPEG_LIB_DIR" && pwd -P)"
    [[ -n $resolved_path && "$resolved_path" == "$canonical_ffmpeg_lib/"* && -e "$resolved_path" ]] ||
      die "$soname is loaded from '$library_path', expected the bundled runtime $FFMPEG_LIB_DIR"
  done < <(awk '$1 ~ /^(libav|libsw|libpostproc)[a-z0-9_]*[.]so([.][0-9]+)*$/ && $2 == "=>" { print $1, $3 }' <<<"$ldd_output")
done
grep -Eq '^[[:space:]]*libavcodec[.]so' <<<"$(run_bundled_runtime "$LDD" "$inspect_ffmpeg" 2>&1)" ||
  die "could not verify bundled libavcodec dependency for $inspect_ffmpeg"

printf 'Verified bundled FFmpeg %s (%s), libva DRM and AMD-only Mesa runtime.\n' \
  "$expected_tag" "$expected_commit"

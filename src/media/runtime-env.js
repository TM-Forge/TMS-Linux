import path from 'node:path';
import { tmforgeFfmpegEnv } from '../stream/ffmpeg.js';

// The shared TMA shell binds the KMS preview/overlay sockets per user, so any
// TMA window used to own them for the whole session and starve the app that
// actually renders a preview. tma only creates the bridge when it is launched
// with --kms-bridge (run-tms.sh), which keeps these per-user paths exclusive
// to TMS. Never inherit arbitrary socket overrides from a launcher.
export function mediaRuntimeEnv({ env = process.env, runtimeDir = env.XDG_RUNTIME_DIR,
  uid = process.getuid?.() } = {}) {
  const result = { ...tmforgeFfmpegEnv(env), TMS_MEDIA_STATUS_FD: '3' };
  delete result.TMS_KMS_PREVIEW_SOCKET;
  delete result.TMS_KMS_OVERLAY_SOCKET;
  delete result.TMS_KMS_OVERLAY_SOCKET_TAKEOVER;
  delete result.TMS_ANDROID_INPUT_SOCKET;
  delete result.TMS_SOURCE_MODE;
  if (typeof runtimeDir !== 'string' || !path.isAbsolute(runtimeDir) ||
      runtimeDir.includes('\0') || !Number.isSafeInteger(uid) || uid < 0) return result;
  const preview = path.join(runtimeDir, `tms-kms-preview-${uid}.sock`);
  const overlay = path.join(runtimeDir, `tms-kms-overlay-${uid}.sock`);
  if (Buffer.byteLength(preview) >= 108 || Buffer.byteLength(overlay) >= 108) return result;
  result.TMS_KMS_PREVIEW_SOCKET = preview;
  result.TMS_KMS_OVERLAY_SOCKET = overlay;
  return result;
}

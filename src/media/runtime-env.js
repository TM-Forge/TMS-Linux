import path from 'node:path';
import { tmforgeFfmpegEnv } from '../stream/ffmpeg.js';

// The shared TMA shell binds the KMS preview/overlay sockets per user, so the
// first TM-Forge window to open owned them for the whole session and a second
// window (TMS opened while TML runs) received no preview at all. tma now
// scopes both sockets to the --app-id it was launched with; keep this side
// identical — run-tms.sh launches the window with --app-id TMS.
const BRIDGE_APP_ID = 'TMS';

// Preview and overlay must share the same per-user namespace for both screen
// and Android. Never inherit arbitrary socket overrides from a launcher.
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
  const preview = path.join(runtimeDir, `tms-kms-preview-${uid}-${BRIDGE_APP_ID}.sock`);
  const overlay = path.join(runtimeDir, `tms-kms-overlay-${uid}-${BRIDGE_APP_ID}.sock`);
  if (Buffer.byteLength(preview) >= 108 || Buffer.byteLength(overlay) >= 108) return result;
  result.TMS_KMS_PREVIEW_SOCKET = preview;
  result.TMS_KMS_OVERLAY_SOCKET = overlay;
  return result;
}

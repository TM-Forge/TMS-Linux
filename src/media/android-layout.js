// Owner: Time And Time Studio
// Live Android scene rectangle shared with tms-kms-media.

import fs from 'node:fs';
import path from 'node:path';

export const ANDROID_LAYOUT_FILE = 'tms-android-layout';

export function androidLayoutPath({ env = process.env, runtimeDir = env.XDG_RUNTIME_DIR } = {}) {
  if (typeof runtimeDir !== 'string' || !path.isAbsolute(runtimeDir) || runtimeDir.includes('\0'))
    return null;
  return path.join(runtimeDir, ANDROID_LAYOUT_FILE);
}

export function applyAndroidLayout(layout, options = {}) {
  if (!layout || !['x', 'y', 'width', 'height'].every((key) => Number.isInteger(layout[key])))
    return false;
  const file = androidLayoutPath(options);
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${layout.x} ${layout.y} ${layout.width} ${layout.height}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// Owner: Time And Time Studio
// Live screen-capture cursor visibility marker shared with tms-kms-media.

import fs from 'node:fs';
import path from 'node:path';

export const CURSOR_HIDE_FILE = 'tms-hide-cursor';

export function cursorVisibilityPath({ env = process.env, runtimeDir = env.XDG_RUNTIME_DIR } = {}) {
  if (typeof runtimeDir !== 'string' || !path.isAbsolute(runtimeDir) || runtimeDir.includes('\0'))
    return null;
  return path.join(runtimeDir, CURSOR_HIDE_FILE);
}

export function applyCursorVisibility(showCursor = true, options = {}) {
  const file = cursorVisibilityPath(options);
  if (!file) return false;
  try {
    if (showCursor) {
      fs.rmSync(file, { force: true });
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'hidden\n', { mode: 0o600 });
    }
    return true;
  } catch {
    return false;
  }
}

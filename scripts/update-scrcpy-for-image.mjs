import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installScrcpyVersion } from '../src/scenes/updater.js';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
const workRoot = process.env.TMOS_APP_WORK_ROOT || path.join(repositoryRoot, '.tmos-cache');
const root = process.env.TMS_SCRCPY_ROOT || path.join(workRoot, 'TMS', 'scrcpy');
const version = process.env.TMS_SCRCPY_VERSION || '5.0.1';
const required = ['adb', 'scrcpy', 'scrcpy-server'];

async function completeAndMatching() {
  try {
    const saved = JSON.parse(await fs.readFile(path.join(root, 'version.json'), 'utf8'));
    if (saved?.version !== version) return false;
    for (const name of required) {
      if (!(await fs.stat(path.join(root, name))).isFile()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

if (await completeAndMatching()) {
  process.stdout.write(`scrcpy ${version} is already staged at ${root}\n`);
} else {
  await fs.rm(root, { recursive: true, force: true });
  const result = await installScrcpyVersion({ root, version });
  process.stdout.write(`Installed scrcpy ${result.version} at ${root}\n`);
}

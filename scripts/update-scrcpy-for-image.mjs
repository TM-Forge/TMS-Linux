import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installScrcpyVersion } from '../src/scenes/updater.js';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
const workRoot = process.env.TMFORGE_APP_WORK_ROOT || path.join(repositoryRoot, '.tmforge-cache');
const root = process.env.TMS_SCRCPY_ROOT || path.join(workRoot, 'TMS', 'scrcpy');
function configuredVersion() {
  if (process.env.TMS_SCRCPY_VERSION) return process.env.TMS_SCRCPY_VERSION;
  try {
    const text = fsSync.readFileSync(path.join(repositoryRoot, 'build-settings.conf'), 'utf8');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const index = line.indexOf('=');
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).split('#')[0].trim();
      if (key === 'SCRCPY_VERSION' && value) return value;
    }
  } catch {}
  return '5.2';
}
const version = configuredVersion();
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

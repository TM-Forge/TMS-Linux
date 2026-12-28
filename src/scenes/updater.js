import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);

const RELEASE_API = 'https://api.github.com/repos/Genymobile/scrcpy/releases';
const DOWNLOAD_BASE = 'https://github.com/Genymobile/scrcpy/releases/download';
const REQUIRED_FILES = ['adb', 'scrcpy', 'scrcpy-server'];

function githubApiHeaders(userAgent) {
  const headers = { 'User-Agent': userAgent, Accept: 'application/vnd.github+json' };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta !== 0) return Math.sign(delta);
  }
  return 0;
}

function validateVersionTag(version) {
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(String(version))) {
    throw new Error('Invalid stable scrcpy release');
  }
}

function validateAsset(release, version) {
  const name = `scrcpy-linux-x86_64-v${version}.tar.gz`;
  const asset = release.assets?.find((item) => item.name === name);
  const digest = asset?.digest?.match(/^sha256:([a-f0-9]{64})$/i)?.[1];
  const url = `${DOWNLOAD_BASE}/v${version}/${name}`;
  if (!asset || asset.browser_download_url !== url || !digest) {
    throw new Error('Official scrcpy archive or SHA-256 digest is unavailable');
  }
  return { name, digest, url };
}

async function installArchive({ root, version, digest, url, fetchFn = fetch, runner = execute }) {
  const parent = path.dirname(root.replace(/\/$/, ''));
  await fs.mkdir(parent, { recursive: true });
  const temp = await fs.mkdtemp(path.join(parent, '.scrcpy-update-'));
  let backup = null;
  try {
    const download = await fetchFn(url, { signal: AbortSignal.timeout(180000) });
    if (!download.ok) throw new Error(`Cannot download scrcpy (${download.status})`);
    let size = 0;
    const parts = [];
    for await (const chunk of download.body) {
      size += chunk.length;
      if (size > 128 * 1024 * 1024) throw new Error('scrcpy archive exceeds 128 MB');
      parts.push(chunk);
    }
    const bytes = Buffer.concat(parts);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== digest.toLowerCase()) {
      throw new Error('scrcpy SHA-256 verification failed');
    }
    const archive = path.join(temp, 'release.tar.gz');
    await fs.writeFile(archive, bytes);
    const { stdout } = await runner('tar', ['-tzf', archive], { timeout: 30000, maxBuffer: 1024 * 1024 });
    const prefix = `scrcpy-linux-x86_64-v${version}/`;
    if (!stdout.trim().split('\n').every((line) => line.startsWith(prefix) && !line.split('/').includes('..'))) {
      throw new Error('Unexpected scrcpy archive layout');
    }
    await runner('tar', ['-xzf', archive, '--no-same-owner', '--no-same-permissions', '-C', temp], { timeout: 30000 });
    const unpacked = path.join(temp, prefix);
    for (const name of REQUIRED_FILES) {
      if (!(await fs.lstat(path.join(unpacked, name))).isFile()) throw new Error(`Missing scrcpy file: ${name}`);
    }
    await fs.chmod(path.join(unpacked, 'adb'), 0o755);
    await fs.chmod(path.join(unpacked, 'scrcpy'), 0o755);
    await fs.writeFile(path.join(unpacked, 'version.json'), JSON.stringify({ version, sha256: digest, source: url }, null, 2));
    const rootExists = await fs.stat(root).then(() => true, () => false);
    if (rootExists) {
      backup = path.join(temp, 'previous');
      await fs.rename(root, backup);
    }
    try {
      await fs.rename(unpacked, root);
    } catch (error) {
      if (backup) await fs.rename(backup, root);
      backup = null;
      throw error;
    }
    return { version, updated: true };
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

export async function updateScrcpy({ root, currentVersion, fetchFn = fetch, runner = execute, supportedProtocolSeries = '5' }) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('The TMFORGE scrcpy updater requires Linux x86_64');
  validateVersionTag(currentVersion);
  const response = await fetchFn(`${RELEASE_API}/latest`, {
    headers: githubApiHeaders('TMS-scrcpy-updater'),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Cannot check scrcpy release (${response.status})`);
  const release = await response.json();
  const version = String(release.tag_name ?? '').replace(/^v/, '');
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version) || release.prerelease || release.draft) throw new Error('Invalid stable scrcpy release');
  if (compareVersions(version, currentVersion) <= 0) return { version: currentVersion, updated: false };
  if (version.split('.')[0] !== supportedProtocolSeries) {
    throw new Error(`scrcpy ${version} uses an unsupported video protocol series; the TMS packet parser currently supports ${supportedProtocolSeries}.x`);
  }
  const { digest, url } = validateAsset(release, version);
  return installArchive({ root, version, digest, url, fetchFn, runner });
}

// Download an exact stable scrcpy release for the app bundle. Used by build
// scripts because /releases/latest may point at a newer protocol series.
export async function installScrcpyVersion({ root, version, fetchFn = fetch, runner = execute }) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('The TMFORGE scrcpy installer requires Linux x86_64');
  validateVersionTag(version);
  const response = await fetchFn(`${RELEASE_API}/tags/v${version}`, {
    headers: githubApiHeaders('TMS-scrcpy-installer'),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Cannot find scrcpy v${version} release (${response.status})`);
  const release = await response.json();
  if (String(release.tag_name ?? '').replace(/^v/, '') !== version || release.prerelease || release.draft) {
    throw new Error('Invalid stable scrcpy release');
  }
  const { digest, url } = validateAsset(release, version);
  return installArchive({ root, version, digest, url, fetchFn, runner });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const checker = path.resolve('App/TMS/scripts/check-ffmpeg-runtime.sh');
const tag = 'n8.1.3';
const commit = '1041abdc962f4cc4f394aa8de9dc5236c0c3b9e7';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-ffmpeg-runtime-'));
  const runtime = path.join(root, 'runtime');
  const binDir = path.join(runtime, 'ffmpeg', 'bin');
  const libDir = path.join(runtime, 'ffmpeg', 'lib');
  const mesaLib = path.join(runtime, 'mesa', 'lib64');
  const mesaDri = path.join(mesaLib, 'dri');
  const mesaShare = path.join(runtime, 'mesa', 'share');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(libDir, { recursive: true });
  fs.mkdirSync(mesaDri, { recursive: true });
  fs.mkdirSync(path.join(mesaShare, 'vulkan', 'icd.d'), { recursive: true });
  const ffmpeg = path.join(binDir, 'ffmpeg');
  const media = path.join(root, 'tms-kms-media');
  const manifest = path.join(runtime, 'ffmpeg', 'media-stack-versions.txt');
  const expectedLoader = `${libDir}:${mesaLib}:/usr/lib64:/usr/lib`;
  const cleanEnvGuard = `[[ "\${LD_LIBRARY_PATH:-}" == "${expectedLoader}" && ! -v LD_PRELOAD && ! -v LD_AUDIT && ! -v LD_ORIGIN_PATH ]] || exit 91`;
  fs.writeFileSync(ffmpeg, `#!/usr/bin/env bash
${cleanEnvGuard}
printf 'ffmpeg version %s\\n' "\${TMS_FIXTURE_FFMPEG_VERSION:-${tag}}"
`);
  fs.chmodSync(ffmpeg, 0o755);
  fs.writeFileSync(media, `#!/usr/bin/env bash
${cleanEnvGuard}
printf '%s\\n' "TMS_KMS_MEDIA_PROTOCOL=4 preview=\${TMS_FIXTURE_PREVIEW_PROTOCOL:-2} ffmpeg_tag=\${TMS_FIXTURE_MEDIA_TAG:-${tag}} ffmpeg_commit=\${TMS_FIXTURE_MEDIA_COMMIT:-${commit}} libavcodec=62 libavfilter=11 libavformat=62 gpu_abi=\${TMS_FIXTURE_GPU_ABI:-3}"
`);
  fs.chmodSync(media, 0o755);
  fs.writeFileSync(manifest, `FFmpeg: FFmpeg/FFmpeg ${tag} (${commit})\n`);
  for (const component of ['libavcodec.so.63', 'libavfilter.so.11', 'libavformat.so.62',
    'libavutil.so.60', 'libswresample.so.6', 'libswscale.so.9']) {
    fs.writeFileSync(path.join(libDir, component), 'fixture');
  }
  for (const file of ['libva.so.2', 'libva-drm.so.2']) {
    fs.writeFileSync(path.join(libDir, file), 'fixture');
  }
  for (const file of ['dri/radeonsi_drv_video.so', 'dri/radeonsi_dri.so',
    'libvulkan_radeon.so', 'libgallium-26.3.2.so']) {
    fs.writeFileSync(path.join(mesaLib, file), 'fixture');
  }
  fs.writeFileSync(path.join(mesaShare, 'vulkan', 'icd.d', 'radeon_icd.x86_64.json'), '{}\n');
  const ldd = path.join(root, 'ldd');
  const library = name => path.join(libDir, name);
  fs.writeFileSync(ldd, `#!/usr/bin/env bash
${cleanEnvGuard}
filter="\${TMS_FIXTURE_BAD_LIBRARY:-${library('libavfilter.so.11')}}"
swscale="\${TMS_FIXTURE_BAD_TRANSITIVE:-${library('libswscale.so.9')}}"
printf '%s\\n' \
  'libavcodec.so.63 => ${library('libavcodec.so.63')} (0x0001)' \
  "libavfilter.so.11 => $filter (0x0002)" \
  'libavformat.so.63 => ${library('libavformat.so.62')} (0x0003)' \
  'libavutil.so.60 => ${library('libavutil.so.60')} (0x0004)' \
  'libswresample.so.6 => ${library('libswresample.so.6')} (0x0005)' \
  "libswscale.so.10 => $swscale (0x0006)"
`);
  fs.chmodSync(ldd, 0o755);
  const remove = () => fs.rmSync(root, { recursive: true, force: true });
  const run = (extra = {}, gpuAbi = null) => spawnSync(checker, [ffmpeg, media, ...(gpuAbi === null ? [] : [gpuAbi])], {
    encoding: 'utf8', env: {
      ...process.env,
      TMS_RUNTIME_ROOT: runtime,
      TMS_LDD: ldd,
      TMS_FFMPEG_MANIFEST: manifest,
      ...extra,
    },
  });
  return { root, runtime, ldd, remove, run };
}

test('runtime guard accepts the embedded FFmpeg, libva and AMD-only Mesa layout with sanitized loader paths', () => {
  const f = fixture();
  try {
    const result = f.run({ LD_LIBRARY_PATH: '/untrusted/ffmpeg', LD_PRELOAD: '/unused/preload.so', LD_AUDIT: '/unused/audit.so', LD_ORIGIN_PATH: '/untrusted/origin' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /n8\.1\.3/);
    assert.match(result.stdout, new RegExp(commit));
    assert.match(result.stdout, /AMD-only Mesa/);
  } finally { f.remove(); }
});

test('runtime guard rejects a bundled FFmpeg with another version', () => {
  const f = fixture();
  try {
    const result = f.run({ TMS_FIXTURE_FFMPEG_VERSION: 'n8.1.2' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /bundled ffmpeg is version 'n8\.1\.2', expected n8\.1\.3/);
  } finally { f.remove(); }
});

test('runtime guard rejects a media engine built against another FFmpeg tag', () => {
  const f = fixture();
  try {
    const result = f.run({ TMS_FIXTURE_MEDIA_TAG: 'n8.1.2' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /but the media engine was built for n8\.1\.2/);
  } finally { f.remove(); }
});

test('runtime guard rejects an FFmpeg manifest from another source commit', () => {
  const f = fixture();
  try {
    const result = f.run({ TMS_FIXTURE_MEDIA_COMMIT: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /bundled FFmpeg build identity does not match media engine/);
  } finally { f.remove(); }
});

test('runtime guard rejects a libav library loaded from outside the bundle', () => {
  const f = fixture();
  try {
    const bad = path.join(f.root, 'libavfilter.so.11');
    fs.writeFileSync(bad, 'fixture');
    const result = f.run({ TMS_FIXTURE_BAD_LIBRARY: bad });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /libavfilter\.so\.11.*expected the bundled runtime/);
  } finally { f.remove(); }
});

test('runtime guard rejects a transitive libav library loaded from outside the bundle', () => {
  const f = fixture();
  try {
    const bad = path.join(f.root, 'libswscale.so.9');
    fs.writeFileSync(bad, 'fixture');
    const result = f.run({ TMS_FIXTURE_BAD_TRANSITIVE: bad });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /libswscale\.so\.10.*expected the bundled runtime/);
  } finally { f.remove(); }
});

test('runtime guard rejects stale compositor code even when the FFmpeg identity matches', () => {
  const f = fixture();
  try {
    assert.equal(f.run({}, '3').status, 0);
    const stale = f.run({ TMS_FIXTURE_GPU_ABI: '2' }, '3');
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /compositor ABI is incompatible/);
  } finally { f.remove(); }
});

test('runtime guard rejects an old preview wire protocol with a matching GPU ABI', () => {
  const f = fixture();
  try {
    const stale = f.run({ TMS_FIXTURE_PREVIEW_PROTOCOL: '1' }, '3');
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /preview protocol is incompatible/);
  } finally { f.remove(); }
});

test('runtime guard rejects Intel or software Mesa drivers embedded in the AMD-only runtime', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.runtime, 'mesa', 'lib64', 'dri', 'i915_drv_video.so'), 'fixture');
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /non-AMD\/software driver/);
  } finally { f.remove(); }
});

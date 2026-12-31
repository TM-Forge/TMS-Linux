import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { elfSoname, ensureLink, repairFromManifest, repairFromSoname } =
  require('../../scripts/repair-bundled-links.cjs');

function tempRuntime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tms-links-'));
  const runtime = path.join(root, 'runtime');
  fs.mkdirSync(path.join(runtime, 'ffmpeg', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(runtime, 'mesa', 'lib64', 'dri'), { recursive: true });
  return { root, runtime };
}

// A real ELF64 shared object is needed for the SONAME pass; the system libz is
// present on every target of this project.
const systemLibz = ['/lib64/libz.so.1', '/usr/lib64/libz.so.1', '/lib/x86_64-linux-gnu/libz.so.1']
  .map((file) => ({ file, real: fs.existsSync(file) ? fs.realpathSync(file) : null }))
  .find((entry) => entry.real)?.real ?? null;

test('manifest recreates missing runtime links and stays idempotent', () => {
  const { root, runtime } = tempRuntime();
  try {
    const lib = path.join(runtime, 'ffmpeg', 'lib', 'libavcodec.so.63.24.100');
    fs.writeFileSync(lib, 'not really an elf');
    fs.writeFileSync(
      path.join(runtime, 'bundled-links.manifest'),
      ['./ffmpeg/lib/libavcodec.so.63\tlibavcodec.so.63.24.100\n', '# a comment\n'].join(''),
    );

    assert.equal(repairFromManifest(runtime), 1);
    const link = path.join(runtime, 'ffmpeg', 'lib', 'libavcodec.so.63');
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(link), 'libavcodec.so.63.24.100');
    assert.equal(fs.existsSync(link), true);

    // Second run must not recreate or touch anything.
    assert.equal(repairFromManifest(runtime), 0);
    assert.equal(fs.readlinkSync(link), 'libavcodec.so.63.24.100');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a dangling link is replaced while a real file is never clobbered', () => {
  const { root, runtime } = tempRuntime();
  try {
    const dir = path.join(runtime, 'mesa', 'lib64');
    fs.writeFileSync(path.join(dir, 'libgbm.so.1.0.0'), 'elf');
    fs.symlinkSync('gone.so', path.join(dir, 'libgbm.so.1'));
    fs.writeFileSync(path.join(dir, 'libkeep.so.1'), 'a real file');

    assert.equal(ensureLink(path.join(dir, 'libgbm.so.1'), 'libgbm.so.1.0.0'), true);
    assert.equal(fs.readlinkSync(path.join(dir, 'libgbm.so.1')), 'libgbm.so.1.0.0');
    assert.equal(ensureLink(path.join(dir, 'libkeep.so.1'), 'libgbm.so.1.0.0'), false);
    assert.equal(fs.readFileSync(path.join(dir, 'libkeep.so.1'), 'utf8'), 'a real file');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('manifest targets outside the runtime directory are refused', () => {
  const { root, runtime } = tempRuntime();
  try {
    fs.writeFileSync(path.join(runtime, 'bundled-links.manifest'), '../../etc/passwd\t/etc/passwd\n');
    assert.equal(repairFromManifest(runtime), 0);
    assert.equal(fs.existsSync(path.join(root, '..', 'etc')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('SONAME pass restores the loader links of a bundled library', { skip: systemLibz ? false : 'no system libz' }, () => {
  const { root, runtime } = tempRuntime();
  try {
    const dir = path.join(runtime, 'ffmpeg', 'lib');
    const target = `libz.so.test.${process.pid}`;
    fs.copyFileSync(systemLibz, path.join(dir, target));

    const soname = elfSoname(path.join(dir, target));
    assert.ok(soname, 'the fixture library must expose a DT_SONAME');
    assert.notEqual(soname, target);

    assert.equal(repairFromSoname(runtime), 1);
    const link = path.join(dir, soname);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(link), target);
    assert.equal(repairFromSoname(runtime), 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('elfSoname ignores files that are not ELF64 objects', () => {
  const { root, runtime } = tempRuntime();
  try {
    const file = path.join(runtime, 'ffmpeg', 'lib', 'libavcodec.so.63.24.100');
    fs.writeFileSync(file, 'plain text');
    assert.equal(elfSoname(file), '');
    assert.equal(elfSoname(path.join(runtime, 'missing.so')), '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

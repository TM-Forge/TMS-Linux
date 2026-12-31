#!/usr/bin/env node
// Owner: Time And Time Studio
//
// Recreate the library symlinks of the bundled FFmpeg/Mesa runtime.
//
// The shared TMR bundle installer copies regular files only, so every
// `libfoo.so.N` link of `runtime/` can disappear on install. The dynamic
// loader then falls back to the system libraries: `ffmpeg` loses its H.264
// decoder, `tms-kms-media` links a different libva/libavcodec ABI, and libva
// cannot find `radeonsi_drv_video.so` — the server refuses to start and
// capture/RTMP fail with "Failed to initialise VAAPI connection".
//
// Two passes, both idempotent and non-fatal:
//   1. `runtime/bundled-links.manifest` written by pack.sh — the exact link
//      set of the package (needed for links whose name is not derivable,
//      e.g. `radeonsi_drv_video.so` -> `../libgallium-26.3.2.so`).
//   2. the ELF DT_SONAME of every shared object, for bundles packaged
//      before the manifest existed.
//
// Usage: node scripts/repair-bundled-links.cjs [BUNDLE_ROOT]
// Exits 0 even when nothing could be repaired; the launcher only warns.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DT_SONAME = 14;
const DT_STRTAB = 5;
const DT_STRSZ = 10;
const PT_LOAD = 1;
const PT_DYNAMIC = 2;

function readU16(buffer, offset) { return buffer.readUInt16LE(offset); }
function readU32(buffer, offset) { return buffer.readUInt32LE(offset); }
function readU64(buffer, offset) { return Number(buffer.readBigUInt64LE(offset)); }

// Returns the DT_SONAME string of an ELF64 little-endian shared object, or ''
// when the file is not a dynamic library we can inspect.
function elfSoname(file) {
  let buffer;
  try { buffer = fs.readFileSync(file); } catch { return ''; }
  if (buffer.length < 64 || buffer.readUInt32BE(0) !== 0x7f454c46) return '';
  if (buffer[4] !== 2 || buffer[5] !== 1) return ''; // ELF64, little endian
  const phoff = readU64(buffer, 32);
  const phentsize = readU16(buffer, 54);
  const phnum = readU16(buffer, 56);
  if (phentsize < 56 || phnum < 1 || phoff + phnum * phentsize > buffer.length) return '';

  const loads = [];
  let dynamic = null;
  for (let index = 0; index < phnum; index += 1) {
    const at = phoff + index * phentsize;
    if (at + 56 > buffer.length) break;
    const type = readU32(buffer, at);
    const offset = readU64(buffer, at + 8);
    const vaddr = readU64(buffer, at + 16);
    const filesz = readU64(buffer, at + 32);
    if (type === PT_LOAD) loads.push({ vaddr, offset, filesz });
    else if (type === PT_DYNAMIC) dynamic = { offset, filesz };
  }
  if (!dynamic || dynamic.offset + dynamic.filesz > buffer.length) return '';

  const fileOffsetOf = (vaddr) => {
    for (const load of loads) {
      if (vaddr >= load.vaddr && vaddr < load.vaddr + load.filesz) {
        return load.offset + (vaddr - load.vaddr);
      }
    }
    return -1;
  };

  let strtabVaddr = 0;
  let strtabSize = 0;
  let sonameOffset = -1;
  const end = Math.min(dynamic.offset + dynamic.filesz, buffer.length);
  for (let at = dynamic.offset; at + 16 <= end; at += 16) {
    const tag = readU64(buffer, at);
    const value = readU64(buffer, at + 8);
    if (tag === 0) break;
    if (tag === DT_STRTAB) strtabVaddr = value;
    else if (tag === DT_STRSZ) strtabSize = value;
    else if (tag === DT_SONAME) sonameOffset = value;
  }
  if (sonameOffset < 0 || !strtabVaddr) return '';
  const strtab = fileOffsetOf(strtabVaddr);
  if (strtab < 0) return '';
  const start = strtab + sonameOffset;
  const limit = Math.min(strtab + (strtabSize || buffer.length), buffer.length);
  if (start < 0 || start >= limit) return '';
  const stop = buffer.indexOf(0, start);
  if (stop < 0 || stop >= limit) return '';
  const name = buffer.toString('utf8', start, stop);
  return /^[A-Za-z0-9._+-]+$/.test(name) ? name : '';
}

function ensureLink(linkPath, target) {
  let stat = null;
  try { stat = fs.lstatSync(linkPath); } catch { stat = null; }
  if (stat) {
    if (stat.isSymbolicLink()) {
      let resolved = null;
      try { resolved = fs.readlinkSync(linkPath); } catch { /* retry below */ }
      if (resolved === target && fs.existsSync(linkPath)) return false;
    }
    // A regular file or a dangling link is in the way: only replace it when it
    // is a dangling symlink, never a real library.
    if (stat.isFile()) return false;
    try { fs.unlinkSync(linkPath); } catch { return false; }
  }
  try {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(target, linkPath);
    return true;
  } catch {
    return false;
  }
}

function repairFromManifest(runtimeRoot) {
  const manifest = path.join(runtimeRoot, 'bundled-links.manifest');
  let text;
  try { text = fs.readFileSync(manifest, 'utf8'); } catch { return 0; }
  let created = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.includes('\t') ? line.split('\t') : line.split(/\s+->\s+/);
    if (parts.length < 2) continue;
    const link = parts[0].trim();
    const target = parts.slice(1).join(' ').trim();
    if (!link || !target) continue;
    const linkPath = path.resolve(runtimeRoot, link);
    if (!linkPath.startsWith(path.resolve(runtimeRoot) + path.sep)) continue;
    if (ensureLink(linkPath, target)) created += 1;
  }
  return created;
}

function repairFromSoname(runtimeRoot) {
  const dirs = [
    path.join(runtimeRoot, 'ffmpeg', 'lib'),
    path.join(runtimeRoot, 'mesa', 'lib64'),
    path.join(runtimeRoot, 'mesa', 'lib64', 'dri'),
    path.join(runtimeRoot, 'mesa', 'lib64', 'gbm'),
  ];
  let created = 0;
  for (const dir of dirs) {
    let entries = null;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.includes('.so')) continue;
      const soname = elfSoname(path.join(dir, entry.name));
      if (!soname || soname === entry.name) continue;
      if (ensureLink(path.join(dir, soname), entry.name)) created += 1;
    }
  }
  return created;
}

function main(argv) {
  const root = path.resolve(argv[2] || path.join(__dirname, '..'));
  const runtimeRoot = path.join(root, 'runtime');
  let created = 0;
  try {
    created += repairFromManifest(runtimeRoot);
    created += repairFromSoname(runtimeRoot);
  } catch (error) {
    process.stderr.write(`repair-bundled-links: ${error.message}\n`);
    return 0;
  }
  if (created > 0) {
    process.stdout.write(`repair-bundled-links: restored ${created} bundled library link(s)\n`);
  }
  return 0;
}

module.exports = { elfSoname, ensureLink, repairFromManifest, repairFromSoname };

if (require.main === module) process.exitCode = main(process.argv);

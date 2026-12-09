#!/usr/bin/env node
/**
 * Cross-platform zero-dependency release packager for CoverFlip QR.
 *
 * Stages clean static runtime artifacts into a temporary `coverflip-qr-v<version>/`
 * directory and emits:
 *   - dist/coverflip-qr-v<version>.tar.gz
 *   - dist/coverflip-qr-v<version>.tar.gz.sha256
 *   - dist/coverflip-qr-v<version>.zip          (POSIX `/` entry separators)
 *   - dist/coverflip-qr-v<version>.zip.sha256
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const PACKAGE_PREFIX = 'coverflip-qr';
const ROOT_FILES = ['.nojekyll', 'index.html', 'LICENSE', 'README.md', 'CHANGELOG.md'];
const CONTENT_DIRS = ['a', 'b', 'assets/css', 'assets/js'];
const REQUIRED_PATHS = [
  ...ROOT_FILES,
  'a/index.html',
  'b/index.html',
  'assets/css',
  'assets/js',
];

const IGNORED_NAMES = new Set([
  '.git',
  '.DS_Store',
  'Thumbs.db',
  '__pycache__',
  '.pytest_cache',
  'node_modules',
]);
const IGNORED_SUFFIXES = ['.pyc', '.pyo', '.tmp', '.log'];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Compute standard IEEE 802.3 CRC-32 checksum for a Buffer/Uint8Array.
 * Implemented in pure JS to support all Node >= 20.0.0 runtimes.
 */
export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = date.getUTCSeconds();
  const dosTime =
    ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function shouldIgnore(name) {
  if (IGNORED_NAMES.has(name)) return true;
  return IGNORED_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

function copyDirFiltered(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (shouldIgnore(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);

    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function collectZipEntries(rootDir, posixPrefix) {
  const entries = [];

  function walk(absDir, relPosix) {
    const stat = fs.statSync(absDir);
    entries.push({
      name: `${relPosix}/`,
      isDir: true,
      mtime: stat.mtime,
      data: Buffer.alloc(0),
    });

    const dirents = fs.readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const dirent of dirents) {
      const childAbs = path.join(absDir, dirent.name);
      const childPosix = `${relPosix}/${dirent.name}`;
      if (dirent.isDirectory()) {
        walk(childAbs, childPosix);
      } else if (dirent.isFile()) {
        const fileStat = fs.statSync(childAbs);
        entries.push({
          name: childPosix,
          isDir: false,
          mtime: fileStat.mtime,
          data: fs.readFileSync(childAbs),
        });
      }
    }
  }

  walk(rootDir, posixPrefix);
  return entries;
}

/**
 * Build a standard ZIP archive buffer with guaranteed POSIX `/` entry paths,
 * UTF-8 filename flags, Deflate compression, and Unix permission attributes.
 */
export function createZipBuffer(entries) {
  if (entries.length > 0xffff) {
    throw new Error(`Too many ZIP entries (${entries.length}) for standard ZIP format.`);
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    if (entry.name.includes('\\')) {
      throw new Error(`Refusing to write non-POSIX ZIP entry path: ${entry.name}`);
    }

    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.isDir ? Buffer.alloc(0) : Buffer.from(entry.data);
    const checksum = entry.isDir ? 0 : crc32(uncompressed);

    let method = 0;
    let payload = uncompressed;
    if (!entry.isDir && uncompressed.length > 0) {
      const deflated = deflateRawSync(uncompressed, { level: 9 });
      if (deflated.length < uncompressed.length) {
        method = 8;
        payload = deflated;
      }
    }

    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? new Date());
    const externalAttrs = entry.isDir
      ? (((0o040755 << 16) | 0x10) >>> 0)
      : ((0o100644 << 16) >>> 0);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(externalAttrs, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
    if (offset > 0xffffffff) {
      throw new Error('ZIP archive exceeds 4 GiB standard ZIP limit.');
    }
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function createTarGz(stagingParentDir, folderName, outputPath) {
  const tmpTarName = `${folderName}.tar.gz`;
  const tmpTarPath = path.join(stagingParentDir, tmpTarName);
  const result = spawnSync('tar', ['-czf', tmpTarName, folderName], {
    cwd: stagingParentDir,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    encoding: 'utf8',
  });

  if (result.error) {
    throw new Error(`Failed to execute system tar: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`tar exited with code ${result.status}${detail ? `: ${detail}` : ''}`);
  }

  fs.copyFileSync(tmpTarPath, outputPath);
}

function writeSha256File(filePath) {
  const bytes = fs.readFileSync(filePath);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const fileName = path.basename(filePath);
  const shaPath = `${filePath}.sha256`;
  fs.writeFileSync(shaPath, `${digest}  ${fileName}\n`, 'utf8');
  return { digest, shaPath, size: bytes.length };
}

function readVersion() {
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = String(pkg.version ?? '').trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid package.json version: "${version}"`);
  }
  return version;
}

function assertRequiredSources() {
  const missing = REQUIRED_PATHS.filter((relPath) => !fs.existsSync(path.join(ROOT_DIR, relPath)));
  if (missing.length > 0) {
    throw new Error(`Missing required release source paths: ${missing.join(', ')}`);
  }
}

export function packRelease() {
  const version = readVersion();
  assertRequiredSources();

  const releaseName = `${PACKAGE_PREFIX}-v${version}`;
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), `${PACKAGE_PREFIX}-pack-`));
  const stageDir = path.join(tmpBase, releaseName);

  try {
    fs.mkdirSync(stageDir, { recursive: true });

    for (const relFile of ROOT_FILES) {
      fs.copyFileSync(path.join(ROOT_DIR, relFile), path.join(stageDir, relFile));
    }

    for (const relDir of CONTENT_DIRS) {
      copyDirFiltered(path.join(ROOT_DIR, relDir), path.join(stageDir, relDir));
    }

    fs.mkdirSync(DIST_DIR, { recursive: true });

    const tarPath = path.join(DIST_DIR, `${releaseName}.tar.gz`);
    const zipPath = path.join(DIST_DIR, `${releaseName}.zip`);

    fs.rmSync(tarPath, { force: true });
    fs.rmSync(`${tarPath}.sha256`, { force: true });
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(`${zipPath}.sha256`, { force: true });

    createTarGz(tmpBase, releaseName, tarPath);
    const tarMeta = writeSha256File(tarPath);

    const zipEntries = collectZipEntries(stageDir, releaseName);
    const zipBuffer = createZipBuffer(zipEntries);
    fs.writeFileSync(zipPath, zipBuffer);
    const zipMeta = writeSha256File(zipPath);

    console.log(`Packed ${releaseName} (${zipEntries.length} ZIP entries):`);
    console.log(`  - ${path.relative(ROOT_DIR, tarPath)} (${tarMeta.size} B) sha256=${tarMeta.digest}`);
    console.log(`  - ${path.relative(ROOT_DIR, tarMeta.shaPath)}`);
    console.log(`  - ${path.relative(ROOT_DIR, zipPath)} (${zipMeta.size} B) sha256=${zipMeta.digest}`);
    console.log(`  - ${path.relative(ROOT_DIR, zipMeta.shaPath)}`);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const current = fs.realpathSync(__filename);
    return process.platform === 'win32'
      ? entry.toLowerCase() === current.toLowerCase()
      : entry === current;
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  packRelease();
}

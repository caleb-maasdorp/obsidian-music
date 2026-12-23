#!/usr/bin/env node
/*
 * Pre-seeds the electron-builder "winCodeSign" cache on Windows.
 *
 * electron-builder (via app-builder) downloads winCodeSign-2.6.0.7z and extracts
 * it with 7za. That archive contains two macOS-only symlinks
 * (darwin\10.12\lib\libcrypto.dylib and libssl.dylib). Without Windows Developer
 * Mode / admin privileges 7za cannot create symlinks, so the extraction fails
 * and `electron-builder --win` aborts before creating the installer.
 *
 * app-builder first checks whether <cache>/winCodeSign/winCodeSign-2.6.0
 * exists and uses it as-is (no re-download/re-extraction). This script
 * downloads and extracts the archive itself, excluding the two symlink entries
 * that Windows never needs. On non-Windows platforms it is a no-op.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const VERSION = '2.6.0';
const ARTIFACT_ID = `winCodeSign-${VERSION}`;
// SHA-512 of winCodeSign-2.6.0.7z, as pinned in app-builder's tool.go.
const SHA512_BASE64 =
  '6LQI2d9BPC3Xs0ZoTQe1o3tPiA28c7+PY69Q9i/pD8lY45psMtHuLwv3vRckiVr3Zx1cbNyLlBR8STwCdcHwtA==';
// macOS-only symlink entries that cannot be created on Windows without privilege.
const SYMLINK_EXCLUDES = [
  'darwin\\10.12\\lib\\libcrypto.dylib',
  'darwin\\10.12\\lib\\libssl.dylib',
];

if (process.platform !== 'win32') {
  console.log('[winCodeSign] not Windows, skipping cache preparation');
  process.exit(0);
}

function cacheRoot() {
  if (process.env.ELECTRON_BUILDER_CACHE) {
    return path.resolve(process.env.ELECTRON_BUILDER_CACHE);
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'electron-builder', 'Cache');
}

function archiveUrl() {
  const baseUrl =
    process.env.NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR ||
    process.env.npm_config_electron_builder_binaries_mirror ||
    process.env.npm_package_config_electron_builder_binaries_mirror ||
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
    'https://github.com/electron-userland/electron-builder-binaries/releases/download/';
  const releaseDir =
    process.env.NPM_CONFIG_ELECTRON_BUILDER_BINARIES_CUSTOM_DIR ||
    process.env.npm_config_electron_builder_binaries_custom_dir ||
    process.env.npm_package_config_electron_builder_binaries_custom_dir ||
    process.env.ELECTRON_BUILDER_BINARIES_CUSTOM_DIR ||
    ARTIFACT_ID;
  return `${baseUrl}${releaseDir}/${ARTIFACT_ID}.7z`;
}

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? require('https') : require('http');
    const req = lib.get(
      url,
      { headers: { 'User-Agent': 'obsidian-music-build' } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 10) {
            reject(new Error('Too many redirects while downloading ' + url));
            return;
          }
          resolve(download(new URL(res.headers.location, url).toString(), dest, redirects + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} while downloading ${url}`));
          return;
        }
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve()));
        out.on('error', reject);
        res.on('error', reject);
      },
    );
    req.on('error', reject);
  });
}

async function main() {
  const artifactDir = path.join(cacheRoot(), 'winCodeSign');
  const finalDir = path.join(artifactDir, ARTIFACT_ID);

  if (fs.existsSync(finalDir) && fs.statSync(finalDir).isDirectory()) {
    console.log(`[winCodeSign] cache ready: ${finalDir}`);
    return;
  }

  fs.mkdirSync(artifactDir, { recursive: true });

  const url = archiveUrl();
  const archive = path.join(os.tmpdir(), `${ARTIFACT_ID}-${process.pid}.7z`);
  const tmpDir = `${finalDir}.tmp-${process.pid}`;

  try {
    console.log(`[winCodeSign] downloading ${url}`);
    await download(url, archive);

    const digest = crypto.createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
    if (digest !== SHA512_BASE64) {
      throw new Error(`winCodeSign archive checksum mismatch (got ${digest})`);
    }

    const sevenZip = require('7zip-bin').path7za;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    // Exclude the symlink entries so 7za exits 0 without needing symlink privileges.
    const args = ['x', '-bd', '-y', `-o${tmpDir}`];
    for (const entry of SYMLINK_EXCLUDES) args.push(`-x!${entry}`);
    args.push(archive);
    require('child_process').execFileSync(sevenZip, args, { stdio: 'inherit' });

    if (!fs.existsSync(path.join(tmpDir, 'rcedit-x64.exe'))) {
      throw new Error('winCodeSign extraction did not produce rcedit-x64.exe');
    }

    try {
      fs.renameSync(tmpDir, finalDir);
    } catch (e) {
      // Another process may have populated the cache concurrently.
      if (!fs.existsSync(finalDir)) throw e;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    console.log(`[winCodeSign] cache ready: ${finalDir}`);
  } finally {
    fs.rmSync(archive, { force: true });
  }
}

main().catch((err) => {
  console.error(`[winCodeSign] failed to prepare cache: ${err.message}`);
  process.exit(1);
});
